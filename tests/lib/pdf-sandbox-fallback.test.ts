import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Production PDFs failed after the image moved to a non-root user: a sandboxed
// Chromium could start and then fail when opening the page, which the old
// launch-only retry never caught (2026-12-19).

const launches: Array<{ chromiumSandbox?: boolean; channel?: string }> = [];
let failSandboxedAt: "launch" | "page" | "hang" | null = "page";
let imagesHang = false;

function fakeBrowser(sandboxed: boolean) {
  const page = {
    setContent: vi.fn(async () => {}),
    // First call: the image wait; second: the count of images not loaded.
    evaluate: vi.fn()
      .mockImplementationOnce(async () => (imagesHang ? new Promise(() => {}) : undefined))
      .mockImplementation(async () => (imagesHang ? 2 : 0)),
    waitForLoadState: vi.fn(async () => {}),
    pdf: vi.fn(async () => Buffer.from("%PDF-1.7 test")),
    close: vi.fn(async () => {}),
  };
  const context = {
    route: vi.fn(async () => {}),
    newPage: vi.fn(async () => {
      if (sandboxed && failSandboxedAt === "page") throw new Error("Target page, context or browser has been closed");
      if (sandboxed && failSandboxedAt === "hang") return new Promise(() => {});
      return page;
    }),
    close: vi.fn(async () => {}),
  };
  return { newContext: vi.fn(async () => context), close: vi.fn(async () => {}) };
}

vi.mock("playwright", () => ({
  chromium: {
    launch: vi.fn(async (options: { chromiumSandbox?: boolean; channel?: string }) => {
      launches.push(options);
      if (options.channel) throw new Error("no such channel");
      if (options.chromiumSandbox && failSandboxedAt === "launch") throw new Error("No usable sandbox!");
      return fakeBrowser(Boolean(options.chromiumSandbox));
    }),
  },
}));
vi.mock("sharp", () => { throw new Error("not installed"); });
vi.mock("@/lib/s3", () => ({ s3: {} }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

beforeEach(() => {
  vi.resetModules();
  launches.length = 0;
  vi.spyOn(process, "getuid").mockReturnValue(1000);
  delete process.env.PDF_CHROMIUM_SANDBOX;
});
afterEach(() => { vi.restoreAllMocks(); imagesHang = false; delete process.env.PDF_CHROMIUM_SANDBOX; delete process.env.PDF_ATTEMPT_TIMEOUT_MS; delete process.env.PDF_IMAGE_WAIT_TIMEOUT_MS; });

describe("PDF rendering without a usable sandbox", () => {
  it("retries the whole render without the sandbox when the page fails after start", async () => {
    failSandboxedAt = "page";
    const { renderPdfFromHtml } = await import("@/lib/reports/pdf");
    const pdf = await renderPdfFromHtml("<p>quote</p>", "test");
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    const bundled = launches.filter((options) => !options.channel);
    expect(bundled.map((options) => options.chromiumSandbox)).toEqual([true, false]);
  });

  it("gives up on a sandboxed attempt that hangs and renders without the sandbox", async () => {
    failSandboxedAt = "hang";
    process.env.PDF_ATTEMPT_TIMEOUT_MS = "50";
    const { renderPdfFromHtml } = await import("@/lib/reports/pdf");
    const pdf = await renderPdfFromHtml("<p>invoice</p>", "test");
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(launches.filter((options) => !options.channel).map((options) => options.chromiumSandbox)).toEqual([true, false]);
  });

  it("remembers the failure so later PDFs skip the sandboxed attempt", async () => {
    failSandboxedAt = "launch";
    const { renderPdfFromHtml } = await import("@/lib/reports/pdf");
    await renderPdfFromHtml("<p>one</p>", "test");
    launches.length = 0;
    await renderPdfFromHtml("<p>two</p>", "test");
    expect(launches).toEqual([expect.objectContaining({ chromiumSandbox: false })]);
  });

  it("does not fall back when the sandbox is required by name", async () => {
    failSandboxedAt = "page";
    process.env.PDF_CHROMIUM_SANDBOX = "on";
    const { renderPdfFromHtml } = await import("@/lib/reports/pdf");
    await expect(renderPdfFromHtml("<p>quote</p>", "test")).rejects.toThrow(/closed/);
    expect(launches.filter((options) => !options.channel && options.chromiumSandbox === false)).toHaveLength(0);
  });
});

describe("Chromium sandbox default", () => {
  it("is off inside a container, where it cannot run", async () => {
    const { useChromiumSandbox, runningInContainer } = await import("@/lib/reports/pdf-request-policy");
    expect(useChromiumSandbox({} as NodeJS.ProcessEnv, 1000, true)).toBe(false);
    expect(useChromiumSandbox({} as NodeJS.ProcessEnv, 1000, false)).toBe(true);
    expect(useChromiumSandbox({ PDF_CHROMIUM_SANDBOX: "on" } as unknown as NodeJS.ProcessEnv, 1000, true)).toBe(true);
    expect(runningInContainer((path) => path === "/.dockerenv")).toBe(true);
    expect(runningInContainer(() => false)).toBe(false);
  });
});

describe("PDF route failures", () => {
  it("answer with an explicit error, never the document HTML", async () => {
    const { pdfUnavailableResponse } = await import("@/lib/reports/pdf-response");
    const response = pdfUnavailableResponse(new Error("browserType.launch: boom\nlong stack"), "quote");
    expect(response.status).toBe(503);
    expect(response.headers.get("content-type")).toContain("application/json");
    const body = await response.json();
    expect(body).toMatchObject({ code: "PDF_UNAVAILABLE", reason: "browserType.launch: boom" });
    expect(body.error).toContain("browserType.launch: boom");
  });
});

describe("PDF render diagnostics", () => {
  it("record each step, and where a failed render was stuck", async () => {
    failSandboxedAt = null;
    const { renderPdfFromHtml, lastPdfRenderDiagnostics } = await import("@/lib/reports/pdf");
    await renderPdfFromHtml("<p>ok</p>", "quote PDF");
    const ok = lastPdfRenderDiagnostics()!;
    expect(ok).toMatchObject({ context: "quote PDF", ok: true, stuckAt: null, reason: null });
    expect(ok.steps.map((entry) => entry.step)).toEqual(["launch", "context", "open page", "load content", "wait for images", "print"]);

    failSandboxedAt = "page";
    process.env.PDF_CHROMIUM_SANDBOX = "on";
    await expect(renderPdfFromHtml("<p>x</p>", "invoice PDF")).rejects.toThrow();
    expect(lastPdfRenderDiagnostics()).toMatchObject({ context: "invoice PDF", ok: false, stuckAt: "open page (sandbox)" });
  });
});

describe("PDF image address check", () => {
  it("refuses an address whose check does not answer, instead of holding the render", async () => {
    vi.useFakeTimers();
    try {
      const { decidePdfRequest, PDF_ADDRESS_CHECK_TIMEOUT_MS } = await import("@/lib/reports/pdf-request-policy");
      const decision = decidePdfRequest("https://cdn.example.com/logo.png", "image", { ownHosts: new Set(), checkPublic: () => new Promise(() => {}) });
      await vi.advanceTimersByTimeAsync(PDF_ADDRESS_CHECK_TIMEOUT_MS + 10);
      await expect(decision).resolves.toEqual({ allow: false, reason: "address check timed out" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("prints after a bounded wait when images never finish loading, and counts them", async () => {
    failSandboxedAt = null;
    imagesHang = true;
    process.env.PDF_IMAGE_WAIT_TIMEOUT_MS = "20";
    const { renderPdfFromHtml, lastPdfRenderDiagnostics } = await import("@/lib/reports/pdf");
    const started = Date.now();
    const pdf = await renderPdfFromHtml("<img src='https://example.com/slow.jpg'>", "test");
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(Date.now() - started).toBeLessThan(10_000);
    const diagnostics = lastPdfRenderDiagnostics()!;
    expect(diagnostics.imagesNotLoaded).toBe(2);
    expect(diagnostics.steps.map((step) => step.step)).toEqual(["launch", "context", "open page", "load content", "wait for images", "print"]);
  });
});


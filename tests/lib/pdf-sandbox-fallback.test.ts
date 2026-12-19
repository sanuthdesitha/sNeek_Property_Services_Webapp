import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Production PDFs failed after the image moved to a non-root user: a sandboxed
// Chromium could start and then fail when opening the page, which the old
// launch-only retry never caught (2026-12-19).

const launches: Array<{ chromiumSandbox?: boolean; channel?: string }> = [];
let failSandboxedAt: "launch" | "page" | null = "page";

function fakeBrowser(sandboxed: boolean) {
  const page = {
    setContent: vi.fn(async () => {}),
    evaluate: vi.fn(async () => {}),
    waitForLoadState: vi.fn(async () => {}),
    pdf: vi.fn(async () => Buffer.from("%PDF-1.7 test")),
    close: vi.fn(async () => {}),
  };
  const context = {
    route: vi.fn(async () => {}),
    newPage: vi.fn(async () => {
      if (sandboxed && failSandboxedAt === "page") throw new Error("Target page, context or browser has been closed");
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
afterEach(() => { vi.restoreAllMocks(); delete process.env.PDF_CHROMIUM_SANDBOX; });

describe("PDF rendering without a usable sandbox", () => {
  it("retries the whole render without the sandbox when the page fails after start", async () => {
    failSandboxedAt = "page";
    const { renderPdfFromHtml } = await import("@/lib/reports/pdf");
    const pdf = await renderPdfFromHtml("<p>quote</p>", "test");
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    const bundled = launches.filter((options) => !options.channel);
    expect(bundled.map((options) => options.chromiumSandbox)).toEqual([true, false]);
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

describe("PDF route failures", () => {
  it("answer with an explicit error, never the document HTML", async () => {
    const { pdfUnavailableResponse } = await import("@/lib/reports/pdf-response");
    const response = pdfUnavailableResponse(new Error("browserType.launch: boom\nlong stack"), "quote");
    expect(response.status).toBe(503);
    expect(response.headers.get("content-type")).toContain("application/json");
    const body = await response.json();
    expect(body).toMatchObject({ code: "PDF_UNAVAILABLE", reason: "browserType.launch: boom" });
  });
});

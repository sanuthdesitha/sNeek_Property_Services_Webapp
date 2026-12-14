// @vitest-environment node
/**
 * Security review 2026-12-14: report HTML is served under a sandboxing CSP,
 * payslip HTML escapes every value, and the PDF browser keeps its sandbox when
 * not root and may only load images, fonts and styles from public addresses or
 * this deployment's own asset hosts.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/settings", () => ({ getAppSettings: vi.fn() }));

import { REPORT_HTML_CSP, reportHtmlHeaders } from "@/lib/security/report-html-headers";
import { buildPayslipHtml } from "@/lib/finance/payroll";
import { chromiumSandboxRequired, decidePdfRequest, pdfOwnAssetHosts, useChromiumSandbox } from "@/lib/reports/pdf-request-policy";

describe("report HTML headers", () => {
  it("sandbox the page with no scripts and nothing but images, styles and fonts", () => {
    const directives = REPORT_HTML_CSP.split(";").map((part) => part.trim());
    expect(directives).toContain("sandbox");
    expect(directives).toContain("default-src 'none'");
    expect(REPORT_HTML_CSP).not.toMatch(/allow-scripts|script-src|unsafe-eval/);
    const headers = reportHtmlHeaders({ "Content-Disposition": "inline" });
    expect(headers["Content-Security-Policy"]).toBe(REPORT_HTML_CSP);
    expect(headers["X-Content-Type-Options"]).toBe("nosniff");
    expect(headers["Content-Type"]).toBe("text/html; charset=utf-8");
    expect(headers["Content-Disposition"]).toBe("inline");
  });
});

describe("payslip HTML", () => {
  const hostile = "<img src=x onerror=alert(1)>";
  const html = buildPayslipHtml({
    companyName: `Acme ${hostile}`,
    logoUrl: "javascript:alert(1)",
    cleaner: { name: `Jane ${hostile}`, email: "jane\"@example.invalid", hourlyRate: 30 },
    rows: [{ jobNumber: `J-1 ${hostile}`, propertyName: `Loft ${hostile}`, jobType: "DEEP_CLEAN", scheduledDate: new Date("2026-12-01T00:00:00Z"), hours: 2, rate: 30, gross: 60 }],
    adjustments: [{ label: `Bonus ${hostile}`, amount: 10, reviewedAt: null }],
    totals: { paidHours: 2, jobGross: 60, adjustments: 10, grossPay: 70 },
    startDate: "2026-12-01",
    endDate: "2026-12-07",
  });

  it("escapes every value people typed", () => {
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain("jane&quot;@example.invalid");
    expect(html).toContain("DEEP CLEAN");
    expect(html).toContain("$70.00");
  });

  it("drops a logo address that is not http(s) or an inline image", () => {
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("<img");
  });
});

describe("PDF request policy", () => {
  const own = new Set(["minio:9000", "app.example.invalid"]);
  const publicOk = vi.fn(async () => undefined);
  const publicRefused = vi.fn(async () => { throw new Error("URL not allowed."); });

  it("always allows inline data and blob images", async () => {
    await expect(decidePdfRequest("data:image/png;base64,AAAA", "image", { ownHosts: own })).resolves.toEqual({ allow: true });
    await expect(decidePdfRequest("blob:null/abc", "image", { ownHosts: own })).resolves.toEqual({ allow: true });
  });

  it("blocks files, navigations, scripts and fetches", async () => {
    expect((await decidePdfRequest("file:///etc/passwd", "image", { ownHosts: own, checkPublic: publicOk })).allow).toBe(false);
    expect((await decidePdfRequest("https://example.com/", "document", { ownHosts: own, checkPublic: publicOk })).allow).toBe(false);
    expect((await decidePdfRequest("https://example.com/frame", "image", { isNavigation: true, ownHosts: own, checkPublic: publicOk })).allow).toBe(false);
    expect((await decidePdfRequest("https://cdn.example.com/a.js", "script", { ownHosts: own, checkPublic: publicOk })).allow).toBe(false);
    expect((await decidePdfRequest("https://api.example.com/x", "fetch", { ownHosts: own, checkPublic: publicOk })).allow).toBe(false);
  });

  it("allows images from public addresses and from this deployment's asset hosts only", async () => {
    expect((await decidePdfRequest("https://bucket.example.com/photo.jpg", "image", { ownHosts: own, checkPublic: publicOk })).allow).toBe(true);
    expect((await decidePdfRequest("http://169.254.169.254/latest/meta-data/", "image", { ownHosts: own, checkPublic: publicRefused })).allow).toBe(false);
    expect((await decidePdfRequest("http://minio:9000/bucket/photo.jpg", "image", { ownHosts: own, checkPublic: publicRefused })).allow).toBe(true);
  });

  it("reads own asset hosts from the deployment settings", () => {
    const hosts = pdfOwnAssetHosts({ APP_URL: "https://app.example.invalid", S3_ENDPOINT: "http://minio:9000", S3_PUBLIC_BASE_URL: "not a url" } as unknown as NodeJS.ProcessEnv);
    expect(Array.from(hosts).sort()).toEqual(["app.example.invalid", "minio:9000"]);
  });

  it("keeps Chromium's sandbox on unless running as root or switched off", () => {
    expect(useChromiumSandbox({} as unknown as NodeJS.ProcessEnv, 1000)).toBe(true);
    expect(useChromiumSandbox({} as unknown as NodeJS.ProcessEnv, 0)).toBe(false);
    expect(useChromiumSandbox({ PDF_CHROMIUM_SANDBOX: "off" } as unknown as NodeJS.ProcessEnv, 1000)).toBe(false);
    expect(useChromiumSandbox({ PDF_CHROMIUM_SANDBOX: "on" } as unknown as NodeJS.ProcessEnv, 0)).toBe(true);
  });

  it("treats only an explicit 'on' as a sandbox that must start (otherwise a container without it falls back)", () => {
    expect(chromiumSandboxRequired({} as unknown as NodeJS.ProcessEnv)).toBe(false);
    expect(chromiumSandboxRequired({ PDF_CHROMIUM_SANDBOX: "off" } as unknown as NodeJS.ProcessEnv)).toBe(false);
    expect(chromiumSandboxRequired({ PDF_CHROMIUM_SANDBOX: "on" } as unknown as NodeJS.ProcessEnv)).toBe(true);
  });
});

// @vitest-environment node
/**
 * Security review 2026-12-14: email payloads (with temporary passwords, reset
 * links and codes) were logged, and the sign-up code was in the subject line.
 * Log lines now carry recipient count, kind and subject only; the logger
 * redacts common secret keys as a safety net; codes never reach a subject.
 */
import { Writable } from "stream";
import pino from "pino";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ send: vi.fn(), settings: vi.fn(), appSetting: vi.fn(), suppression: vi.fn(), guard: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("resend", () => ({ Resend: class { emails = { send: m.send }; } }));
vi.mock("@/lib/logger", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/logger")>();
  return { ...actual, logger: { info: m.info, warn: m.warn, error: m.error } };
});
vi.mock("@/lib/settings", () => ({ getAppSettings: m.settings }));
vi.mock("@/lib/db", () => ({ db: { appSetting: { findUnique: m.appSetting }, user: { findFirst: vi.fn(async () => null) }, emailSuppression: { findUnique: m.suppression } } }));
vi.mock("@/lib/notifications/safeguards/gate", () => ({
  guardOutbound: m.guard,
  recordOutboundOutcome: vi.fn(async () => undefined),
  refuseOversizedSend: vi.fn(async () => null),
}));

import { emailLogSummary, sendEmailDetailed } from "@/lib/notifications/email";
import { getDefaultEmailTemplates, renderEmailTemplate } from "@/lib/email-templates";
import { LOG_REDACT_PATHS } from "@/lib/logger";

const SETTINGS = { companyName: "sNeek Property Services", accountsEmail: "office@example.invalid", logoUrl: "", invoicing: { abn: "41 623 904 118", companyAddress: "Suite 4" }, emailTemplates: getDefaultEmailTemplates(), notificationAudienceControls: {}, emailAutomation: {} };

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("RESEND_API_KEY", "fixture-key");
  vi.stubEnv("APP_URL", "https://app.example.invalid");
  m.settings.mockResolvedValue(SETTINGS);
  m.appSetting.mockResolvedValue(null);
  m.suppression.mockResolvedValue(null);
  m.guard.mockResolvedValue({ allowed: true, eventId: "evt-1" });
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("email log lines", () => {
  it("summarise as recipient count, kind and subject", () => {
    expect(emailLogSummary({ to: ["a@example.invalid", "b@example.invalid"], subject: "Hello", kind: undefined })).toEqual({ recipients: 2, kind: null, subject: "Hello" });
    expect(emailLogSummary({ to: "a@example.invalid", subject: "Hi" })).toEqual({ recipients: 1, kind: null, subject: "Hi" });
  });

  it("a provider failure logs neither the body, the link nor the address", async () => {
    m.send.mockRejectedValue(new Error("provider down"));
    const html = "<p>Temporary password: Tmp-Secret-991 <a href=\"https://app.example.invalid/reset?token=reset-token-xyz\">Reset</a></p>";
    const result = await sendEmailDetailed({ to: "person@example.invalid", subject: "Your temporary password", html, text: "Tmp-Secret-991", critical: true });
    expect(result.ok).toBe(false);
    const logged = JSON.stringify([...m.error.mock.calls, ...m.warn.mock.calls, ...m.info.mock.calls]);
    expect(logged).not.toContain("Tmp-Secret-991");
    expect(logged).not.toContain("reset-token-xyz");
    expect(logged).not.toContain("person@example.invalid");
    expect(m.error).toHaveBeenCalledWith(expect.objectContaining({ recipients: 1, subject: "Your temporary password" }), "Failed to send email");
  });

  it("the logger redacts common secret keys at the top level and one level down", () => {
    const lines: string[] = [];
    const sink = new Writable({ write(chunk, _encoding, done) { lines.push(String(chunk)); done(); } });
    const log = pino({ redact: { paths: LOG_REDACT_PATHS, censor: "[redacted]" } }, sink);
    log.info({ password: "p1", token: "t1", payload: { html: "<b>body</b>", text: "body", link: "https://x/reset?t=1", tempPassword: "Tmp-1" }, authorization: "Bearer a", subject: "kept" }, "msg");
    const out = lines.join("");
    for (const secret of ["p1", "t1", "<b>body</b>", "https://x/reset", "Tmp-1", "Bearer a"]) expect(out).not.toContain(secret);
    expect(out).toContain("kept");
  });
});

describe("codes stay out of subjects", () => {
  it("the default sign-up template subject has no code", () => {
    expect(getDefaultEmailTemplates().signupOtp.subject).not.toContain("{code}");
    const rendered = renderEmailTemplate(SETTINGS, "signupOtp", { code: "482913", expiryMinutes: 10, email: "a@example.invalid" });
    expect(rendered.subject).not.toContain("482913");
    expect(rendered.html).toMatch(/482\s?913/);
  });

  it("an older saved subject that names the code or a temporary password does not put it in the subject", () => {
    const templates = { ...getDefaultEmailTemplates() };
    templates.signupOtp = { ...templates.signupOtp, subject: "Verify your {companyName} account — {code}" };
    templates.welcomeAccount = { ...templates.welcomeAccount, subject: "Welcome — your password is {tempPassword}", html: "<p>Password: {tempPassword}</p>" };
    const settings = { ...SETTINGS, emailTemplates: templates };
    const otp = renderEmailTemplate(settings, "signupOtp", { code: "482913", expiryMinutes: 10, email: "a@example.invalid" });
    expect(otp.subject).not.toContain("482913");
    const welcome = renderEmailTemplate(settings, "welcomeAccount", { userName: "Jane", role: "Cleaner", email: "a@example.invalid", tempPassword: "Tmp-Secret-991", welcomeNote: "" });
    expect(welcome.subject).not.toContain("Tmp-Secret-991");
  });
});

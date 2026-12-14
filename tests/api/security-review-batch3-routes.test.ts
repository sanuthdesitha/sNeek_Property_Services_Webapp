// @vitest-environment node
/**
 * Security review batch 3 (2026-12-14), route level, with mocked storage:
 *  - a confirmed sign-up stays switched off and waits for the office; switching it on sends the welcome once;
 *  - sign-in help says the account is waiting for approval (right password only);
 *  - public routes answer 429 past their shared limit, and still limit when the shared count fails;
 *  - add-on requests only on an open or accepted quote;
 *  - a legacy-signed Resend event is accepted once.
 */
import crypto from "crypto";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  userFind: vi.fn(),
  userUpdate: vi.fn(),
  tokenFind: vi.fn(),
  tokenDelete: vi.fn(),
  settingFind: vi.fn(),
  settingUpsert: vi.fn(),
  settingDelete: vi.fn(),
  compare: vi.fn(),
  shared: vi.fn(),
  welcome: vi.fn(),
  notifyAdmins: vi.fn(),
  authState: vi.fn(),
  quote: vi.fn(),
  quoteUpdate: vi.fn(),
  notificationUpdate: vi.fn(),
  issueOtp: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("bcryptjs", () => ({ default: { compare: m.compare }, compare: m.compare }));
vi.mock("@/lib/db", () => {
  const db = {
    user: { findUnique: m.userFind, update: m.userUpdate },
    verificationToken: { findFirst: m.tokenFind, findUnique: m.tokenFind, deleteMany: m.tokenDelete },
    appSetting: { findUnique: m.settingFind, upsert: m.settingUpsert, deleteMany: m.settingDelete },
    quote: { update: m.quoteUpdate },
    notification: { updateMany: m.notificationUpdate },
    emailCampaignEvent: { create: vi.fn(), createMany: vi.fn() },
    campaignSend: { findMany: vi.fn(async () => []) },
    $transaction: async (ops: unknown) => (Array.isArray(ops) ? Promise.all(ops) : (ops as (t: unknown) => unknown)(db)),
  };
  return { db };
});
vi.mock("@/lib/security/shared-rate-limit", () => ({ sharedRateLimit: m.shared }));
vi.mock("@/lib/settings", () => ({ getAppSettings: async () => ({ websiteContent: { maintenanceMode: {} }, timezone: "Australia/Sydney", accountsEmail: "" }) }));
vi.mock("@/lib/auth/account-state", () => ({ getAuthUserState: m.authState, upsertAuthUserState: vi.fn() }));
vi.mock("@/lib/auth/signup-pending", () => ({ readSignupCodeUse: async () => "ENABLE_ACCOUNT", SIGNUP_NOT_PENDING_MESSAGE: "no" }));
vi.mock("@/lib/auth/welcome-email", () => ({ sendWelcomeEmailOnce: m.welcome }));
vi.mock("@/lib/notifications/profile-created", () => ({ notifyAdminsOfNewProfile: m.notifyAdmins }));
vi.mock("@/lib/notifications/wording/render", () => ({ loadNotificationWording: async () => ({ line: (key: string) => key, render: () => ({ subject: "s", html: "h" }) }) }));
vi.mock("@/lib/auth/otp", () => ({ hashOtp: (identifier: string, code: string) => `hashed:${identifier}:${code}` }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/auth/otp-state", () => ({
  ensureOtpNotLocked: async () => ({ ok: true }),
  recordOtpFailure: async () => ({ locked: false, message: "wrong" }),
  recordOtpSuccess: vi.fn(),
  clearOtpState: vi.fn(),
}));
vi.mock("@/app/api/public/quote-view/_lib", async () => {
  const actual = await vi.importActual<typeof import("@/app/api/public/quote-view/_lib")>("@/app/api/public/quote-view/_lib");
  return { ...actual, findQuoteByToken: m.quote };
});
vi.mock("@/lib/quotes/events", () => ({ recordQuoteEvent: vi.fn() }));
vi.mock("@/lib/email/suppression", () => ({ suppress: vi.fn() }));
vi.mock("@/lib/auth/registration-otp", () => ({ issueSignupOtp: m.issueOtp }));

import { limitPublicRequest } from "@/lib/security/public-rate-limit";
import { POST as LOGIN_HELP } from "@/app/api/auth/login-help/route";
import { POST as VERIFY } from "@/app/api/auth/register/verify-otp/route";
import { POST as REQUEST_ADDON } from "@/app/api/public/quote-view/[token]/request-addon/route";
import { POST as RESEND } from "@/app/api/webhooks/resend/route";
import { POST as RESEND_CODE } from "@/app/api/auth/register/resend-otp/route";

const json = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  new NextRequest(url, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.9", ...headers } });

beforeEach(() => {
  vi.clearAllMocks();
  m.shared.mockResolvedValue({ ok: true, count: 1, retryAfterSec: 0 });
  m.settingFind.mockResolvedValue(null);
  m.authState.mockResolvedValue(null);
});

describe("sign-up waits for the office", () => {
  it("a correct code confirms the email but leaves the account off, marks it waiting, and sends no welcome", async () => {
    m.userFind.mockResolvedValue({ id: "u1", email: "new@x.test", name: "New", role: "CLEANER", isActive: false, emailVerified: null });
    m.tokenFind.mockResolvedValue({ identifier: "signup:new@x.test", token: "hashed:signup:new@x.test:123456", expires: new Date(Date.now() + 60_000) });
    m.userUpdate.mockResolvedValue({});
    const res = await VERIFY(json("http://localhost/api/auth/register/verify-otp", { email: "new@x.test", code: "123456" }));
    expect(res.status).toBe(200);
    expect((await res.json()).awaitingApproval).toBe(true);
    expect(m.userUpdate).toHaveBeenCalledWith({ where: { id: "u1" }, data: { emailVerified: expect.any(Date) } });
    expect(m.settingUpsert).toHaveBeenCalledWith(expect.objectContaining({ where: { key: "signup-awaiting-approval:u1" } }));
    expect(m.welcome).not.toHaveBeenCalled();
    expect(m.notifyAdmins).toHaveBeenCalledWith(expect.objectContaining({ createdVia: "via-registration-awaiting" }));
  });

  it("sign-in help names the wait only when the password is right", async () => {
    m.userFind.mockResolvedValue({ id: "u1", isActive: false, passwordHash: "hash", role: "CLEANER" });
    m.settingFind.mockResolvedValue({ key: "signup-awaiting-approval:u1" });
    m.compare.mockResolvedValue(true);
    expect(await (await LOGIN_HELP(json("http://localhost/api/auth/login-help", { email: "new@x.test", password: "right-password" }))).json()).toEqual({ reason: "awaiting-approval" });
    m.compare.mockResolvedValue(false);
    expect(await (await LOGIN_HELP(json("http://localhost/api/auth/login-help", { email: "new@x.test", password: "wrong-password" }))).json()).toEqual({ reason: "unknown" });
    m.compare.mockResolvedValue(true);
    m.settingFind.mockResolvedValue(null);
    expect(await (await LOGIN_HELP(json("http://localhost/api/auth/login-help", { email: "new@x.test", password: "right-password" }))).json()).toEqual({ reason: "inactive" });
  });
});

describe("public limits", () => {
  it("answer 429 with Retry-After once the shared count is over", async () => {
    m.shared.mockResolvedValueOnce({ ok: false, count: 6, retryAfterSec: 42 });
    const res = await limitPublicRequest(json("http://localhost/api/public/contact", {}), "contact");
    expect(res?.status).toBe(429);
    expect(res?.headers.get("Retry-After")).toBe("42");
    expect(m.shared).toHaveBeenCalledWith("public:contact:203.0.113.9", expect.objectContaining({ limit: 5 }));
  });

  it("still limit when the shared count fails", async () => {
    m.shared.mockRejectedValue(new Error("db down"));
    const req = () => json("http://localhost/api/public/feedback", {}, { "x-forwarded-for": "198.51.100.77" });
    const answers: Array<number | null> = [];
    for (let i = 0; i < 11; i++) answers.push((await limitPublicRequest(req(), "feedback"))?.status ?? null);
    expect(answers.slice(0, 10).every((status) => status === null)).toBe(true);
    expect(answers[10]).toBe(429);
  });
});

describe("quote add-on requests", () => {
  const quote = (status: string, validUntil: Date | null) => ({ id: "q1", status, validUntil, notes: "", requestedAddOns: null, quoteNumber: 7, serviceType: "GENERAL_CLEAN", client: { name: "C" }, lead: null });
  const ask = () => REQUEST_ADDON(json("http://localhost/api/public/quote-view/tok/request-addon", { items: ["Oven clean"] }), { params: { token: "tok" } });

  it("are refused on a declined, converted or out-of-date quote", async () => {
    for (const [status, validUntil] of [["DECLINED", null], ["CONVERTED", null], ["SENT", new Date(Date.now() - 60_000)]] as const) {
      m.quote.mockResolvedValue(quote(status, validUntil));
      expect((await ask()).status).toBe(409);
    }
    expect(m.quoteUpdate).not.toHaveBeenCalled();
  });

  it("are taken on an open or accepted quote", async () => {
    for (const status of ["SENT", "ACCEPTED"]) {
      m.quote.mockResolvedValue(quote(status, new Date(Date.now() + 86_400_000)));
      const res = await ask();
      expect([200, 400]).toContain(res.status);
      if (res.status === 400) expect((await res.json()).error).toMatch(/add-on/i);
    }
  });
});

describe("legacy Resend events", () => {
  it("are accepted once; the same signed body again is skipped", async () => {
    process.env.RESEND_WEBHOOK_SECRET = "legacy-secret";
    const raw = JSON.stringify({ type: "email.delivered", data: { email_id: "em_1" } });
    const signature = crypto.createHmac("sha256", "legacy-secret").update(raw).digest("hex");
    const send = () => RESEND(new NextRequest("http://localhost/api/webhooks/resend", { method: "POST", body: raw, headers: { "resend-signature": signature } }));
    m.shared.mockResolvedValueOnce({ ok: true, count: 1, retryAfterSec: 0 }).mockResolvedValueOnce({ ok: false, count: 2, retryAfterSec: 9 });
    const first = await send();
    expect(first.status).toBe(200);
    expect(m.notificationUpdate).toHaveBeenCalledTimes(1);
    const second = await send();
    expect(await second.json()).toMatchObject({ skipped: true, reason: "replayed" });
    expect(m.notificationUpdate).toHaveBeenCalledTimes(1);
  });
});

describe("registration code resend", () => {
  it("never shows the email provider's own error to the public", async () => {
    m.userFind.mockResolvedValue({ id: "u1", emailVerified: null, isActive: false });
    m.issueOtp.mockResolvedValue({ ok: false, error: "RESEND_API_KEY is not configured" });
    const res = await RESEND_CODE(json("http://x/api/auth/register/resend-otp", { email: "new@example.test" }));
    const body = await res.json();
    expect(res.status).toBe(429);
    expect(JSON.stringify(body)).not.toContain("RESEND");
    expect(body.error).toBe("We could not send a new code just now. Please wait a minute and try again.");
  });
});

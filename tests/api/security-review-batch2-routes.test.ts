// @vitest-environment node
/**
 * Security review batch 2 (2026-12-14), route level, with mocked storage:
 *  - login help, registration and code resend answer the same whether or not an account exists;
 *  - sign-out from another site needs a click; from this site it signs out at once;
 *  - a new sign-in email needs the password and a code sent to the new address;
 *  - a person told to change their password can only reach the password and sign-in APIs.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  userFind: vi.fn(),
  userFindOrThrow: vi.fn(),
  userUpdate: vi.fn(),
  compare: vi.fn(),
  issueOtp: vi.fn(),
  settingFind: vi.fn(),
  settingUpsert: vi.fn(),
  settingUpdate: vi.fn(),
  settingDelete: vi.fn(),
  audit: vi.fn(),
  send: vi.fn(),
  session: vi.fn(),
  getSession: vi.fn(),
  policy: vi.fn(),
  authState: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("bcryptjs", () => ({ default: { compare: m.compare, hash: vi.fn(async () => "hash") }, compare: m.compare }));
vi.mock("@/lib/db", () => {
  const tx = {
    user: { update: m.userUpdate },
    appSetting: { deleteMany: m.settingDelete },
    auditLog: { create: m.audit },
  };
  return {
    db: {
      user: { findUnique: m.userFind, findUniqueOrThrow: m.userFindOrThrow, update: m.userUpdate, create: vi.fn(), delete: vi.fn() },
      client: { findFirst: vi.fn(), create: vi.fn() },
      appSetting: { findUnique: m.settingFind, upsert: m.settingUpsert, update: m.settingUpdate, deleteMany: m.settingDelete },
      auditLog: { create: m.audit },
      $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx),
    },
  };
});
vi.mock("@/lib/security/shared-rate-limit", () => ({ sharedRateLimit: async () => ({ ok: true, count: 1, retryAfterSec: 0 }) }));
vi.mock("@/lib/settings", () => ({
  getAppSettings: async () => ({ websiteContent: { maintenanceMode: {} }, timezone: "Australia/Sydney" }),
  getProfilePolicyForUser: m.policy,
}));
vi.mock("@/lib/auth/registration-otp", () => ({ issueSignupOtp: m.issueOtp }));
vi.mock("@/lib/auth/account-state", () => ({ upsertAuthUserState: vi.fn(), getAuthUserState: m.authState }));
vi.mock("@/lib/auth/signup-pending", () => ({ readSignupCodeUse: async () => "ENABLE_ACCOUNT" }));
vi.mock("@/lib/notifications/email", () => ({ sendEmailDetailed: m.send, sendEmail: m.send }));
vi.mock("@/lib/email-design/build-email", () => ({ buildDesignedEmail: (_settings: unknown, key: string, values: Record<string, string>) => ({ subject: key, html: JSON.stringify(values) }) }));
vi.mock("@/lib/auth/session", () => ({ requireSession: m.session, getSession: m.getSession }));
vi.mock("@/lib/notifications/preferences", () => ({ getUserNotificationPreferences: vi.fn() }));

import * as loginHelp from "@/app/api/auth/login-help/route";
import * as register from "@/app/api/auth/register/route";
import * as resend from "@/app/api/auth/register/resend-otp/route";
import * as signOut from "@/app/api/auth/local-signout/route";
import * as profile from "@/app/api/me/profile/route";
import * as emailChange from "@/app/api/me/email-change/route";

function post(url: string, body: unknown, headers: Record<string, string> = {}) {
  return new NextRequest(`http://localhost${url}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", ...headers } });
}

const me = { user: { id: "u1", role: "ADMIN", heldRoles: ["ADMIN"], email: "old@example.invalid" } };

beforeEach(() => {
  vi.resetAllMocks();
  m.session.mockResolvedValue(me);
  m.send.mockResolvedValue({ ok: true });
  m.issueOtp.mockResolvedValue({ ok: true });
  m.policy.mockResolvedValue({ canEditName: true, canEditPhone: true, canEditEmail: true });
});

describe("no answer tells a stranger which emails have accounts", () => {
  it("login help says nothing without the right password", async () => {
    m.userFind.mockResolvedValue({ isActive: false, passwordHash: "hash", role: "CLEANER" });
    m.compare.mockResolvedValue(false);
    const wrong = await (await loginHelp.POST(post("/api/auth/login-help", { email: "a@example.invalid", password: "guess" }))).json();
    m.userFind.mockResolvedValue(null);
    const missing = await (await loginHelp.POST(post("/api/auth/login-help", { email: "b@example.invalid", password: "guess" }))).json();
    const noPassword = await (await loginHelp.POST(post("/api/auth/login-help", { email: "a@example.invalid" }))).json();
    expect([wrong, missing, noPassword]).toEqual([{ reason: "unknown" }, { reason: "unknown" }, { reason: "unknown" }]);
  });

  it("login help explains an inactive account to its owner", async () => {
    m.userFind.mockResolvedValue({ isActive: false, passwordHash: "hash", role: "CLEANER" });
    m.compare.mockResolvedValue(true);
    expect(await (await loginHelp.POST(post("/api/auth/login-help", { email: "a@example.invalid", password: "right" }))).json()).toEqual({ reason: "inactive" });
  });

  it("registration answers the same for a new and an existing address", async () => {
    const payload = { name: "Pat Example", email: "pat@example.invalid", password: "long-enough", role: "CLEANER" };
    m.userFind.mockResolvedValue({ id: "existing", emailVerified: new Date() });
    const existing = await register.POST(post("/api/auth/register", payload, { "x-forwarded-for": "203.0.113.1" }));
    expect(existing.status).toBe(201);
    expect(m.issueOtp).not.toHaveBeenCalled();
    const body = await existing.json();
    expect(body).toEqual({ ok: true, requiresVerification: true, email: "pat@example.invalid", message: "Check your email for the 6-digit code." });
  });

  it("code resend answers ok for an unknown address and sends nothing", async () => {
    m.userFind.mockResolvedValue(null);
    const response = await resend.POST(post("/api/auth/register/resend-otp", { email: "nobody@example.invalid" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(m.issueOtp).not.toHaveBeenCalled();
  });
});

describe("sign-out", () => {
  const get = (headers: Record<string, string>) => new NextRequest("http://localhost/api/auth/local-signout", { headers: { host: "localhost", ...headers } });

  it("a page on another site gets a confirm page while the session is live", async () => {
    m.getSession.mockResolvedValue({ user: { id: "u1" } });
    const response = await signOut.GET(get({ "sec-fetch-site": "cross-site" }));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    expect(response.headers.get("set-cookie") ?? "").not.toContain("session-token=;");
    expect(await response.text()).toContain('method="post"');
  });

  it("this site signs out at once", async () => {
    m.getSession.mockResolvedValue({ user: { id: "u1" } });
    const response = await signOut.GET(get({ "sec-fetch-site": "same-origin" }));
    expect(response.status).toBe(307);
    expect(response.headers.get("set-cookie")).toContain("next-auth.session-token=;");
  });

  it("an already invalid session is cleared whoever asks, so middleware cannot loop", async () => {
    m.getSession.mockResolvedValue(null);
    const response = await signOut.GET(get({ "sec-fetch-site": "cross-site" }));
    expect(response.status).toBe(307);
  });
});

describe("changing your own sign-in email", () => {
  const current = { id: "u1", role: "ADMIN", email: "old@example.invalid", name: "Me", phone: null, image: null, profileEditingEnabled: true, passwordHash: "hash" };

  it("needs the password and leaves the address unchanged", async () => {
    m.userFind.mockResolvedValue(current);
    const response = await profile.PATCH(new NextRequest("http://localhost/api/me/profile", { method: "PATCH", body: JSON.stringify({ email: "new@example.invalid" }) }));
    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe("PASSWORD_REQUIRED");
    expect(m.userUpdate).not.toHaveBeenCalled();
  });

  it("with the password, holds the new address and sends a code to it", async () => {
    m.userFind.mockImplementation(async ({ where }: { where: { id?: string; email?: string } }) => (where.id ? current : null));
    m.compare.mockResolvedValue(true);
    m.userFindOrThrow.mockResolvedValue(current);
    const response = await profile.PATCH(new NextRequest("http://localhost/api/me/profile", { method: "PATCH", body: JSON.stringify({ email: "new@example.invalid", currentPassword: "right" }) }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.email).toBe("old@example.invalid");
    expect(body.emailChange).toEqual({ pendingEmail: "new@example.invalid", sent: true });
    expect(m.userUpdate).not.toHaveBeenCalled();
    expect(m.send.mock.calls[0][0].to).toBe("new@example.invalid");
    const stored = m.settingUpsert.mock.calls[0][0].create.value;
    expect(JSON.stringify(stored)).not.toMatch(/"\d{6}"/);
  });

  it("a right code moves the account and tells the old address; a wrong code does not", async () => {
    const { hashOtp } = await import("@/lib/auth/otp");
    vi.stubEnv("NEXTAUTH_SECRET", "test-secret-0123456789-abcdefghij");
    const pending = { email: "new@example.invalid", codeHash: hashOtp("email-change:u1:new@example.invalid", "123456"), expiresAt: new Date(Date.now() + 60_000).toISOString(), wrong: 0 };
    m.settingFind.mockResolvedValue({ value: pending });
    const wrong = await emailChange.POST(post("/api/me/email-change", { code: "654321" }));
    expect(wrong.status).toBe(400);
    expect(m.userUpdate).not.toHaveBeenCalled();

    m.userFind.mockImplementation(async ({ where }: { where: { id?: string; email?: string } }) => (where.id ? { email: "old@example.invalid", name: "Me" } : null));
    const right = await emailChange.POST(post("/api/me/email-change", { code: "123456" }));
    expect(right.status).toBe(200);
    expect(m.userUpdate.mock.calls[0][0].data).toMatchObject({ email: "new@example.invalid", emailVerified: expect.any(Date) });
    expect(m.audit.mock.calls.map((call) => call[0].data.action)).toContain("OWN_EMAIL_CHANGED");
    expect(m.send.mock.calls.at(-1)[0].to).toBe("old@example.invalid");
    vi.unstubAllEnvs();
  });

  it("is refused while testing as someone else", async () => {
    m.session.mockResolvedValue({ ...me, impersonation: { actorId: "admin" } });
    expect((await emailChange.POST(post("/api/me/email-change", { code: "123456" }))).status).toBe(403);
  });
});

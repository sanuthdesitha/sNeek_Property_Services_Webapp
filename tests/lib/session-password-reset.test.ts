// @vitest-environment node
/** A person told to change their password reaches only the password and sign-in APIs (security review 2026-12-14). */
import { beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ session: vi.fn(), user: vi.fn(), path: vi.fn(), state: vi.fn() }));
vi.mock("next-auth", () => ({ getServerSession: m.session }));
vi.mock("next/headers", () => ({ headers: () => ({ get: m.path }) }));
vi.mock("@/lib/auth/auth-options", () => ({ authOptions: {} }));
vi.mock("@/lib/db", () => ({ db: { user: { findUnique: m.user, updateMany: vi.fn(async () => ({ count: 1 })) } } }));
vi.mock("@/lib/auth/active-role", () => ({ readActiveRoleCookie: () => null }));
vi.mock("@/lib/auth/impersonation-server", () => ({ resolveImpersonation: async () => null }));
vi.mock("@/lib/rbac/ops-access", () => ({ enforceOpsRequest: vi.fn() }));
vi.mock("@/lib/auth/account-state", () => ({ getAuthUserState: m.state }));
import { requireSession } from "@/lib/auth/session";

beforeEach(() => {
  vi.clearAllMocks();
  m.session.mockResolvedValue({ user: { id: "cleaner-1", role: "CLEANER" } });
  m.user.mockResolvedValue({ id: "cleaner-1", isActive: true, role: "CLEANER", extraRoles: [], twoFactorEnabled: false, twoStepRequiredSince: null });
  m.state.mockResolvedValue({ requiresPasswordReset: true });
});

it("refuses other APIs until the password is changed", async () => {
  m.path.mockReturnValue("/api/cleaner/jobs");
  await expect(requireSession()).rejects.toThrow("FORBIDDEN");
});

it("allows the password change and sign-in APIs", async () => {
  for (const path of ["/api/me/password", "/api/auth/2fa/settings", "/api/auth/local-signout?callbackUrl=x"]) {
    m.path.mockReturnValue(path);
    await expect(requireSession()).resolves.toMatchObject({ user: { id: "cleaner-1" } });
  }
});

it("does not block a near-miss path or affect people who need no change", async () => {
  m.path.mockReturnValue("/api/me/password-history");
  await expect(requireSession()).rejects.toThrow("FORBIDDEN");
  m.state.mockResolvedValue({ requiresPasswordReset: false });
  m.path.mockReturnValue("/api/cleaner/jobs");
  await expect(requireSession()).resolves.toBeTruthy();
});

it("leaves page renders to middleware", async () => {
  m.path.mockReturnValue("/cleaner/jobs");
  await expect(requireSession()).resolves.toBeTruthy();
  expect(m.state).not.toHaveBeenCalled();
});

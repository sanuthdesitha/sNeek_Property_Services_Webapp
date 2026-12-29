// @vitest-environment node
/**
 * Bank details safeguards (2026-12-20). The three routes that save bank
 * numbers refuse a changed number that was not typed twice, write the pay
 * record and the profile record together when it was, and never copy one
 * record over the other on a save that left the numbers alone.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

type ExtendedBank = { accountName: string; bankName: string; bsb: string; accountNumber: string };
type UserRow = {
  id: string;
  role: string;
  email: string;
  name: string;
  phone: string | null;
  image: null;
  isActive: boolean;
  clientId: null;
  profileEditingEnabled: boolean;
  passwordHash: null;
  bankBsb: string | null;
  bankAccountNumber: string | null;
  bankAccountName: string | null;
};

const m = vi.hoisted(() => ({
  session: vi.fn(),
  role: vi.fn(),
  userUpdate: vi.fn(),
  audit: vi.fn(),
  upsertExtended: vi.fn(),
  store: { user: null as unknown, bank: null as unknown },
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({ requireSession: m.session, requireRole: m.role }));
vi.mock("@/lib/settings", () => ({
  getProfilePolicyForUser: async () => ({ canEditName: true, canEditPhone: true, canEditEmail: true }),
}));
vi.mock("@/lib/notifications/preferences", () => ({ getUserNotificationPreferences: async () => ({}) }));
vi.mock("@/lib/accounts/own-email-change", () => ({ startOwnEmailChange: async () => null }));
vi.mock("@/lib/auth/account-state", () => ({
  getAuthUserState: async () => ({ requiresOnboarding: false, tutorialSeen: true, profileCreationNotified: true }),
  getMissingRequiredProfileFields: () => [],
  upsertAuthUserState: async () => ({ requiresOnboarding: false, tutorialSeen: true }),
}));
vi.mock("@/lib/notifications/profile-created", () => ({ notifyAdminsOfNewProfile: async () => undefined }));
vi.mock("@/lib/notifications/wording/render", () => ({ loadNotificationWording: async () => ({ line: () => "" }) }));
vi.mock("@/lib/security/admin-verification", () => ({ verifySensitiveAction: async () => ({ ok: true }), isSensitiveRefusal: () => false }));
vi.mock("@/lib/clients/contact-sync", () => ({ normalizeClientEmail: (value: string) => value.toLowerCase(), syncClientContactFromPrimaryUser: async () => undefined }));
vi.mock("@/lib/workforce/service", () => ({ autoAssignCleanerLearning: async () => undefined, ensureDefaultLearningPaths: async () => undefined }));
vi.mock("@/lib/accounts/account-status", () => ({ assertAnotherActiveAdmin: async () => undefined, leavesAdminSet: () => false }));
vi.mock("@/lib/accounts/person-profile", () => ({ loadPersonProfile: async () => null }));
vi.mock("@/lib/accounts/viewer", () => ({ personCapabilities: () => ({}), resolveAccountsViewer: async () => ({}) }));
vi.mock("@/lib/auth/approval-follow-up", () => ({ completeAccountApproval: async () => ({ approved: false }) }));
vi.mock("@/lib/accounts/user-details", () => ({
  getUserExtendedProfile: async () => (m.store.bank ? { bankDetails: m.store.bank } : null),
  getUserExtendedProfiles: async () => new Map(),
  upsertUserExtendedProfile: m.upsertExtended,
}));
vi.mock("@/lib/db", () => {
  const user = {
    findUnique: async () => m.store.user,
    findUniqueOrThrow: async () => m.store.user,
    update: m.userUpdate,
  };
  const client = { user, auditLog: { create: m.audit }, session: { deleteMany: async () => ({ count: 0 }) } };
  return { db: { ...client, $transaction: async (run: (tx: typeof client) => unknown) => run(client) } };
});

import * as profileRoute from "@/app/api/me/profile/route";
import * as onboardingRoute from "@/app/api/me/onboarding/route";
import * as adminRoute from "@/app/api/admin/users/[id]/route";

const PAY = { bsb: "000225", accountNumber: "12345678" };
const PROFILE: ExtendedBank = { accountName: "J Citizen", bankName: "Commonwealth Bank", bsb: "000245", accountNumber: "12345678" };

function cleaner(bank: { bsb: string; accountNumber: string } | null): UserRow {
  return {
    id: "cleaner-1",
    role: "CLEANER",
    email: "cleaner@example.test",
    name: "J Citizen",
    phone: null,
    image: null,
    isActive: true,
    clientId: null,
    profileEditingEnabled: true,
    passwordHash: null,
    bankBsb: bank?.bsb ?? null,
    bankAccountNumber: bank?.accountNumber ?? null,
    bankAccountName: bank ? "J Citizen" : null,
  };
}

function patch(body: unknown) {
  return new NextRequest("http://localhost/x", { method: "PATCH", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
}

/** The bank fields of every User update, and every profile bank write, made by one request. */
function writes() {
  const payWrites = m.userUpdate.mock.calls
    .map(([args]) => (args as { data: Record<string, unknown> }).data)
    .filter((data) => "bankBsb" in data || "bankAccountNumber" in data);
  const profileWrites = m.upsertExtended.mock.calls
    .map(([, input]) => (input as { bankDetails?: ExtendedBank | null }).bankDetails)
    .filter((bank): bank is ExtendedBank => Boolean(bank));
  return { payWrites, profileWrites };
}

beforeEach(() => {
  vi.clearAllMocks();
  m.store.user = cleaner(PAY);
  m.store.bank = PROFILE;
  m.session.mockResolvedValue({ user: { id: "cleaner-1", role: "CLEANER" } });
  m.role.mockResolvedValue({ user: { id: "admin-1", role: "ADMIN" } });
  m.userUpdate.mockImplementation(async () => m.store.user);
  m.upsertExtended.mockImplementation(async (_id: string, input: { bankDetails?: ExtendedBank | null }) => ({ bankDetails: input.bankDetails ?? m.store.bank }));
});

describe("PATCH /api/me/profile", () => {
  it("refuses a changed BSB that was typed once, and writes nothing", async () => {
    const res = await profileRoute.PATCH(patch({ bankBsb: "000245" }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "BANK_CONFIRM_REQUIRED", field: "bsb" });
    expect(m.userUpdate).not.toHaveBeenCalled();
    expect(m.upsertExtended).not.toHaveBeenCalled();
  });

  it("refuses when the second entry is a digit off", async () => {
    const res = await profileRoute.PATCH(
      patch({ bankBsb: "000245", bankBsbConfirm: "000225", bankAccountNumber: "12345678", bankAccountNumberConfirm: "12345678" }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "BANK_CONFIRM_MISMATCH", field: "bsb" });
    expect(writes()).toEqual({ payWrites: [], profileWrites: [] });
  });

  it("writes the pay record and the profile record together when both entries agree", async () => {
    const res = await profileRoute.PATCH(
      patch({ bankBsb: "000-245", bankBsbConfirm: "000245", bankAccountNumber: "12345678", bankAccountNumberConfirm: "12345678" }),
    );
    expect(res.status).toBe(200);
    const { payWrites, profileWrites } = writes();
    expect(payWrites).toEqual([{ bankBsb: "000245", bankAccountNumber: "12345678", bankAccountName: "J Citizen" }]);
    expect(profileWrites).toEqual([{ accountName: "J Citizen", bankName: "Commonwealth Bank", bsb: "000245", accountNumber: "12345678" }]);
    const audit = m.audit.mock.calls.map(([args]) => (args as { data: { action: string; after: unknown } }).data);
    expect(audit).toHaveLength(1);
    expect(audit[0].action).toBe("UPDATE_BANK_DETAILS");
    expect(JSON.stringify(audit[0])).not.toContain("000245");
  });

  it("does not touch either bank record when another field is saved with the numbers unchanged", async () => {
    const res = await profileRoute.PATCH(patch({ suburb: "Parramatta", bankBsb: "000225", bankAccountNumber: "12345678" }));
    expect(res.status).toBe(200);
    expect(writes()).toEqual({ payWrites: [], profileWrites: [] });
    expect(m.userUpdate).toHaveBeenCalledTimes(1);
  });
});

describe("PATCH /api/me/onboarding", () => {
  const bank = { accountName: "J Citizen", bankName: "Commonwealth Bank" };

  it("refuses new numbers typed once", async () => {
    m.store.user = cleaner(null);
    m.store.bank = null;
    const res = await onboardingRoute.PATCH(patch({ bankDetails: { ...bank, bsb: "000245", accountNumber: "12345678" } }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "BANK_CONFIRM_REQUIRED" });
    expect(m.upsertExtended).not.toHaveBeenCalled();
  });

  it("writes both records for new numbers typed twice", async () => {
    m.store.user = cleaner(null);
    m.store.bank = null;
    const res = await onboardingRoute.PATCH(
      patch({ bankDetails: { ...bank, bsb: "000245", accountNumber: "12345678", bsbConfirm: "000245", accountNumberConfirm: "12345678" } }),
    );
    expect(res.status).toBe(200);
    const { payWrites, profileWrites } = writes();
    expect(payWrites).toEqual([{ bankBsb: "000245", bankAccountNumber: "12345678", bankAccountName: "J Citizen" }]);
    expect(profileWrites.at(-1)).toEqual({ ...bank, bsb: "000245", accountNumber: "12345678" });
  });

  it("leaves two records that disagree as they are when the numbers were not touched", async () => {
    const res = await onboardingRoute.PATCH(patch({ bankDetails: { ...bank, bsb: PROFILE.bsb, accountNumber: PROFILE.accountNumber } }));
    expect(res.status).toBe(200);
    const { payWrites, profileWrites } = writes();
    expect(payWrites).toEqual([]);
    expect(profileWrites.every((written) => written.bsb === PROFILE.bsb)).toBe(true);
    expect(m.audit).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/admin/users/[id]", () => {
  const params = { params: { id: "cleaner-1" } };
  const names = { accountName: "J Citizen", bankName: "Commonwealth Bank" };

  it("holds the office to the same rule: a changed number typed once is refused", async () => {
    const res = await adminRoute.PATCH(patch({ bankDetails: { ...names, bsb: "000225", accountNumber: "12345678" } }), params);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "BANK_CONFIRM_REQUIRED", field: "bsb" });
    expect(writes()).toEqual({ payWrites: [], profileWrites: [] });
  });

  it("writes the pay record too when the office types the numbers twice", async () => {
    const res = await adminRoute.PATCH(
      patch({ bankDetails: { ...names, bsb: "000245", accountNumber: "12345678", bsbConfirm: "000245", accountNumberConfirm: "12345678" } }),
      params,
    );
    expect(res.status).toBe(200);
    const { payWrites } = writes();
    expect(payWrites).toEqual([{ bankBsb: "000245", bankAccountNumber: "12345678", bankAccountName: "J Citizen" }]);
  });

  it("saving another field with the numbers untouched never changes the pay record", async () => {
    const res = await adminRoute.PATCH(patch({ jobTitle: "Lead cleaner", bankDetails: { ...names, bsb: "000245", accountNumber: "12345678" } }), params);
    expect(res.status).toBe(200);
    expect(writes().payWrites).toEqual([]);
  });

  it("a blank form over a person with only a pay record does not clear it", async () => {
    m.store.bank = null;
    const res = await adminRoute.PATCH(patch({ bankDetails: { accountName: "", bankName: "", bsb: "", accountNumber: "" } }), params);
    expect(res.status).toBe(200);
    expect(writes().payWrites).toEqual([]);
  });
});

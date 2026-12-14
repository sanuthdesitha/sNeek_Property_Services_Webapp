// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const m = vi.hoisted(() => {
  const tx = {
    payout: { findFirst: vi.fn(), updateMany: vi.fn() },
    payrollRun: { findUnique: vi.fn(), updateMany: vi.fn() },
    priceBook: { findUnique: vi.fn(), update: vi.fn() },
    auditLog: { create: vi.fn(), deleteMany: vi.fn() },
    user: { findUnique: vi.fn(), delete: vi.fn() },
    notification: { deleteMany: vi.fn() },
  };
  return {
    tx,
    requireRole: vi.fn(),
    refusal: vi.fn(),
    verify: vi.fn(),
    getRun: vi.fn(),
    phase4Get: vi.fn(),
    phase4Status: vi.fn(),
  };
});

vi.mock("@/lib/auth/session", () => ({ requireRole: m.requireRole }));
vi.mock("@/lib/db", () => ({ db: { ...m.tx, $transaction: async (fn: (tx: unknown) => unknown) => fn(m.tx) } }));
vi.mock("@/lib/security/route-verification", async (original) => ({
  ...(await original<typeof import("@/lib/security/route-verification")>()),
  routeSecurityRefusal: m.refusal,
}));
vi.mock("@/lib/security/admin-verification", async (original) => ({
  ...(await original<typeof import("@/lib/security/admin-verification")>()),
  verifySensitiveAction: m.verify,
}));
vi.mock("@/lib/payroll/engine", () => ({ getPayrollRun: m.getRun }));
vi.mock("@/lib/phase4/payruns", () => ({
  getPayRunById: m.phase4Get,
  updatePayRunStatus: m.phase4Status,
  refreshPayRun: vi.fn(),
  deletePayRun: vi.fn(),
}));
vi.mock("@/lib/settings", () => ({ getAppSettings: vi.fn() }));

import { PATCH as PAYROLL_PATCH } from "@/app/api/admin/payroll/runs/[id]/route";
import { PATCH as PHASE4_PATCH } from "@/app/api/admin/phase4/payruns/[id]/route";
import { PATCH as RATE_PATCH } from "@/app/api/admin/pricing/rate-card/route";
import { DELETE as USER_DELETE } from "@/app/api/admin/users/[id]/route";

const admin = { user: { id: "admin-1", role: "ADMIN", heldRoles: ["ADMIN"] } };
const manager = { user: { id: "ops-1", role: "OPS_MANAGER", heldRoles: ["OPS_MANAGER"] } };
const json = (url: string, method: string, body: unknown) => new NextRequest(url, { method, body: JSON.stringify(body) });

beforeEach(() => {
  vi.clearAllMocks();
  m.refusal.mockResolvedValue(null);
  m.verify.mockResolvedValue(true);
  m.getRun.mockResolvedValue({ id: "run-1" });
});

describe("payout status by hand needs the own PIN", () => {
  beforeEach(() => {
    m.requireRole.mockResolvedValue(manager);
    m.tx.payout.findFirst.mockResolvedValue({ id: "p1", status: "PENDING" });
    m.tx.payout.updateMany.mockResolvedValue({ count: 1 });
  });

  it("changes nothing when the PIN is refused", async () => {
    m.refusal.mockResolvedValue(NextResponse.json({ error: "PIN_OR_PASSWORD_REQUIRED" }, { status: 423 }));
    const res = await PAYROLL_PATCH(json("http://x/api/admin/payroll/runs/run-1", "PATCH", { payoutId: "p1", payoutStatus: "PAID" }), { params: { id: "run-1" } });
    expect(res.status).toBe(423);
    expect(m.tx.payout.updateMany).not.toHaveBeenCalled();
  });

  it("verifies the PIN sent with the request, then changes and audits", async () => {
    const res = await PAYROLL_PATCH(json("http://x/api/admin/payroll/runs/run-1", "PATCH", { payoutId: "p1", payoutStatus: "PAID", security: { pin: "2468" } }), { params: { id: "run-1" } });
    expect(res.status).toBe(200);
    expect(m.refusal).toHaveBeenCalledWith(manager, { pin: "2468" });
    expect(m.tx.payout.updateMany).toHaveBeenCalled();
    expect(m.tx.auditLog.create).toHaveBeenCalled();
  });
});

describe("older pay-run route status changes", () => {
  it("refuses an operations manager", async () => {
    m.requireRole.mockResolvedValue(manager);
    const res = await PHASE4_PATCH(json("http://x/api/admin/phase4/payruns/r1", "PATCH", { status: "PAID" }), { params: { id: "r1" } });
    expect(res.status).toBe(403);
    expect(m.phase4Status).not.toHaveBeenCalled();
  });

  it("needs the administrator's PIN and writes an audit entry", async () => {
    m.requireRole.mockResolvedValue(admin);
    m.phase4Get.mockResolvedValue({ id: "r1", status: "DRAFT" });
    m.refusal.mockResolvedValueOnce(NextResponse.json({ error: "PIN_OR_PASSWORD_REQUIRED" }, { status: 423 }));
    expect((await PHASE4_PATCH(json("http://x/api/admin/phase4/payruns/r1", "PATCH", { status: "LOCKED" }), { params: { id: "r1" } })).status).toBe(423);
    expect(m.phase4Status).not.toHaveBeenCalled();

    m.phase4Status.mockResolvedValue({ id: "r1", status: "LOCKED", notes: null });
    const res = await PHASE4_PATCH(json("http://x/api/admin/phase4/payruns/r1", "PATCH", { status: "LOCKED", security: { pin: "1357" } }), { params: { id: "r1" } });
    expect(res.status).toBe(200);
    expect(m.refusal).toHaveBeenLastCalledWith(admin, { pin: "1357" }, "payroll.run_status");
    expect(m.tx.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ action: "PAYROLL_STATUS_MANUAL_UPDATE", before: { status: "DRAFT" } }) }));
  });
});

describe("rate card single price", () => {
  it("is refused for an operations manager", async () => {
    m.requireRole.mockRejectedValue(new Error("FORBIDDEN"));
    const res = await RATE_PATCH(json("http://x/api/admin/pricing/rate-card", "PATCH", { id: "pb1", baseRate: 10 }));
    expect(res.status).toBe(403);
    expect(m.requireRole).toHaveBeenCalledWith(["ADMIN"]);
  });

  it("records the old and new rate", async () => {
    m.requireRole.mockResolvedValue(admin);
    m.tx.priceBook.findUnique.mockResolvedValue({ id: "pb1", baseRate: 150 });
    m.tx.priceBook.update.mockResolvedValue({ id: "pb1", baseRate: 165 });
    const res = await RATE_PATCH(json("http://x/api/admin/pricing/rate-card", "PATCH", { id: "pb1", baseRate: 165 }));
    expect(res.status).toBe(200);
    expect(m.tx.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: "UPDATE_RATE_CARD_PRICE", before: { baseRate: 150 }, after: { baseRate: 165 } }) });
  });
});

describe("deleting an account keeps its history", () => {
  it("refuses an account that has audit rows and deletes none", async () => {
    m.requireRole.mockResolvedValue(admin);
    m.tx.user.findUnique.mockResolvedValue({ id: "u2", _count: { jobAssignments: 0, timeLogs: 0, formSubmissions: 0, payAdjustmentRequests: 0, payAdjustmentReviews: 0, auditLogs: 3 } });
    const res = await USER_DELETE(json("http://x/api/admin/users/u2", "DELETE", { security: { pin: "1" } }), { params: { id: "u2" } });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("ACCOUNT_HAS_HISTORY");
    expect(m.tx.auditLog.deleteMany).not.toHaveBeenCalled();
    expect(m.tx.user.delete).not.toHaveBeenCalled();
  });
});

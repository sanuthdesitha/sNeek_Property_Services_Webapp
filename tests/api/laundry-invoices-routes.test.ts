import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const h = vi.hoisted(() => ({
  session: null as null | { user: { id: string; role: string; name?: string; email?: string }; impersonation?: object },
  moduleOn: true,
  send: vi.fn(),
  draft: vi.fn(),
  decide: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({
  requireRole: vi.fn(async (roles: string[]) => {
    if (!h.session) throw new Error("UNAUTHORIZED");
    if (!roles.includes(h.session.user.role)) throw new Error("FORBIDDEN");
    return h.session;
  }),
}));
vi.mock("@/lib/settings", () => ({ getAppSettings: vi.fn(async () => ({})) }));
vi.mock("@/lib/portal-access", () => ({ isLaundryModuleEnabled: () => h.moduleOn }));
vi.mock("@/lib/laundry/laundry-invoices", () => ({
  sendLaundryInvoice: h.send,
  getLaundryInvoiceDraft: h.draft,
  decideLaundryInvoice: h.decide,
  getLaundryInvoiceForOffice: vi.fn(),
  listLaundryInvoicesForOffice: vi.fn(),
  OFFICE_LAUNDRY_FILTERS: ["SUBMITTED", "APPROVED", "RETURNED", "PAID", "ALL"],
}));

import { POST } from "@/app/api/laundry/invoices/route";
import { PATCH } from "@/app/api/admin/laundry-invoices/[id]/route";

const body = { startDay: "2026-12-01", endDay: "2026-12-14", taskIds: ["t1"], expectedTotal: 10, requestKey: "request-key-1" };
const post = () => new NextRequest("http://local/api/laundry/invoices", { method: "POST", body: JSON.stringify(body) });

beforeEach(() => {
  h.session = null;
  h.moduleOn = true;
  h.send.mockReset().mockResolvedValue({ ok: true, invoice: { id: "i1" }, replay: false });
  h.decide.mockReset().mockResolvedValue({ ok: true, status: "RETURNED" });
});

describe("laundry invoice send route", () => {
  it("sends as the signed-in laundry user", async () => {
    h.session = { user: { id: "l1", role: "LAUNDRY", name: "Fresh Fold" } };
    const response = await POST(post());
    expect(response.status).toBe(201);
    expect(h.send).toHaveBeenCalledWith(expect.objectContaining({ sender: { id: "l1", name: "Fresh Fold" }, requestKey: "request-key-1" }));
  });

  it("refuses office staff, an administrator testing as laundry, and a switched-off module", async () => {
    h.session = { user: { id: "a1", role: "ADMIN" } };
    expect((await POST(post())).status).toBe(403);
    h.session = { user: { id: "l1", role: "LAUNDRY" }, impersonation: { actorId: "a1", mode: "FULL" } };
    expect((await POST(post())).status).toBe(403);
    h.session = { user: { id: "l1", role: "LAUNDRY" } };
    h.moduleOn = false;
    expect((await POST(post())).status).toBe(403);
    expect(h.send).not.toHaveBeenCalled();
  });
});

describe("office laundry invoice decision route", () => {
  const patch = (payload: object) =>
    PATCH(new NextRequest("http://local/api/admin/laundry-invoices/i1", { method: "PATCH", body: JSON.stringify(payload) }), { params: { id: "i1" } });

  it("passes whether the actor is an administrator, so the service can refuse approval to managers", async () => {
    h.session = { user: { id: "o1", role: "OPS_MANAGER" } };
    await patch({ action: "return", expectedStatus: "SUBMITTED", note: "Check Kirra" });
    expect(h.decide).toHaveBeenCalledWith(expect.objectContaining({ actor: { id: "o1", isAdmin: false } }));
    h.session = { user: { id: "a1", role: "ADMIN" } };
    await patch({ action: "approve", expectedStatus: "SUBMITTED" });
    expect(h.decide).toHaveBeenLastCalledWith(expect.objectContaining({ actor: { id: "a1", isAdmin: true } }));
  });

  it("refuses laundry users and malformed decisions", async () => {
    h.session = { user: { id: "l1", role: "LAUNDRY" } };
    expect((await patch({ action: "approve", expectedStatus: "SUBMITTED" })).status).toBe(403);
    h.session = { user: { id: "a1", role: "ADMIN" } };
    expect((await patch({ action: "delete", expectedStatus: "SUBMITTED" })).status).toBe(400);
    expect(h.decide).not.toHaveBeenCalled();
  });
});

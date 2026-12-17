/**
 * Extra payments reach the client invoice and can be tracked (owner request
 * 2026-12-17):
 *  - an extra the office adds and approves follows the bill-to-client default
 *    (or the office's explicit choice) and is reconciled onto a draft in the
 *    same transaction; a deduction or a pending row is never billed;
 *  - the list says where each extra's client billing stands and narrows to a job;
 *  - undoing or deleting a decision takes the extra off a draft client invoice
 *    and refuses once it is on an issued one.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  role: vi.fn(),
  settings: vi.fn(),
  reconcile: vi.fn(),
  lineFacts: vi.fn(),
  consent: vi.fn(),
  userFind: vi.fn(),
  jobFindFirst: vi.fn(),
  jobFindUnique: vi.fn(),
  propertyFind: vi.fn(),
  payCreate: vi.fn(),
  payFindMany: vi.fn(),
  payFindUnique: vi.fn(),
  payUpdate: vi.fn(),
  payDelete: vi.fn(),
  audit: vi.fn(),
  auditFind: vi.fn(),
  record: vi.fn(),
  verify: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({ requireRole: m.role }));
vi.mock("@/lib/settings", () => ({ getAppSettings: m.settings }));
vi.mock("@/lib/commercial/client-approvals", () => ({
  listClientApprovals: async () => [],
  deleteClientApprovalById: vi.fn(),
  getClientApprovalById: vi.fn(),
  updateClientApprovalById: vi.fn(),
}));
vi.mock("@/lib/billing/pay-request-client-billing", () => ({
  latestApprovalByPayRequest: () => new Map(),
  reconcilePayRequestClientBilling: m.reconcile,
  clientLineFacts: m.lineFacts,
  consentForPayRequest: m.consent,
}));
vi.mock("@/lib/s3", () => ({ publicUrl: (key: string) => `https://files/${key}` }));
vi.mock("@/lib/security/admin-verification", () => ({ verifySensitiveAction: m.verify }));
vi.mock("@/lib/admin/approval-history-write", () => ({ recordApprovalDecision: m.record }));
vi.mock("@/lib/notifications/pay-adjustments", () => ({ notifyPayAdjustmentOutcome: vi.fn(async () => undefined) }));
vi.mock("@/lib/db", () => {
  const db: Record<string, unknown> = {
    user: { findFirst: m.userFind },
    job: { findFirst: m.jobFindFirst, findUnique: m.jobFindUnique },
    property: { findUnique: m.propertyFind },
    cleanerPayAdjustment: {
      create: m.payCreate,
      findMany: m.payFindMany,
      findUnique: m.payFindUnique,
      update: m.payUpdate,
      delete: m.payDelete,
    },
    auditLog: { create: m.audit, findUnique: m.auditFind },
  };
  db.$transaction = async (fn: (tx: unknown) => unknown) => fn(db);
  return { db };
});

import { GET, POST } from "@/app/api/admin/pay-adjustments/route";
import { POST as historyAction } from "@/app/api/admin/approvals/history/[id]/route";

const ADMIN = { user: { id: "admin-1", role: "ADMIN", heldRoles: [] } };

const create = (body: Record<string, unknown>) =>
  POST(new NextRequest("http://localhost/api/admin/pay-adjustments", { method: "POST", body: JSON.stringify(body) }));

const history = (body: Record<string, unknown>) =>
  historyAction(
    new NextRequest("http://localhost/api/admin/approvals/history/h1", { method: "POST", body: JSON.stringify(body) }),
    { params: { id: "h1" } },
  );

beforeEach(() => {
  vi.clearAllMocks();
  m.role.mockResolvedValue(ADMIN);
  m.settings.mockResolvedValue({ invoicing: { payRequestsBillClientByDefault: true } });
  m.userFind.mockResolvedValue({ id: "cleaner-1" });
  m.jobFindFirst.mockResolvedValue({ id: "job-1", propertyId: "prop-1" });
  m.jobFindUnique.mockResolvedValue({ property: { clientId: "client-1" } });
  m.payCreate.mockResolvedValue({ id: "adj-1" });
  m.reconcile.mockResolvedValue({ state: "ON_DRAFT", invoiceId: "inv-1", invoiceNumber: "INV-0009", mode: "FOLDED" });
  m.audit.mockResolvedValue({});
});

describe("POST /api/admin/pay-adjustments — client billing", () => {
  it("bills an approved job extra by default and puts it on the draft in the same transaction", async () => {
    const response = await create({ cleanerId: "cleaner-1", amount: 35, title: "Oven clean", jobNumber: "JOB-1" });
    expect(response.status).toBe(201);
    const data = m.payCreate.mock.calls[0][0].data;
    expect(data.billToClient).toBe(true);
    expect(data.clientAmount).toBe(35);
    expect(data.clientBillingDecidedAt).toBeUndefined();
    expect(m.reconcile).toHaveBeenCalledWith(expect.anything(), "adj-1", "NOT_ASKED");
    const body = await response.json();
    expect(body.clientBilling).toMatchObject({ state: "ON_DRAFT", invoiceNumber: "INV-0009" });
    expect(m.audit.mock.calls[0][0].data.after).toMatchObject({ billToClient: true, clientAmount: 35 });
  });

  it("records the office's explicit choice not to bill the client", async () => {
    await create({ cleanerId: "cleaner-1", amount: 35, title: "Oven clean", jobNumber: "JOB-1", billToClient: false });
    const data = m.payCreate.mock.calls[0][0].data;
    expect(data.billToClient).toBe(false);
    expect(data.clientAmount).toBeNull();
    expect(data.clientBillingDecidedAt).toBeInstanceOf(Date);
    expect(m.reconcile).not.toHaveBeenCalled();
  });

  it("charges a different client amount when the office gives one", async () => {
    await create({ cleanerId: "cleaner-1", amount: 35, title: "Oven clean", jobNumber: "JOB-1", billToClient: true, clientAmount: 49.999 });
    expect(m.payCreate.mock.calls[0][0].data.clientAmount).toBe(50);
  });

  it("never bills a property without a client, even when asked", async () => {
    m.jobFindUnique.mockResolvedValue({ property: { clientId: null } });
    await create({ cleanerId: "cleaner-1", amount: 35, title: "Oven clean", jobNumber: "JOB-1", billToClient: true });
    expect(m.payCreate.mock.calls[0][0].data.billToClient).toBe(false);
    expect(m.reconcile).not.toHaveBeenCalled();
  });

  it("does not bill by default when the organisation setting is off", async () => {
    m.settings.mockResolvedValue({ invoicing: { payRequestsBillClientByDefault: false } });
    await create({ cleanerId: "cleaner-1", amount: 35, title: "Oven clean", jobNumber: "JOB-1" });
    expect(m.payCreate.mock.calls[0][0].data.billToClient).toBe(false);
  });

  it("never bills a deduction or a pending row, and writes a pending row as before", async () => {
    await create({ cleanerId: "cleaner-1", amount: 10, title: "Breakage", jobNumber: "JOB-1", direction: "DEDUCTION", billToClient: true });
    const deduction = m.payCreate.mock.calls[0][0].data;
    expect(deduction).not.toHaveProperty("billToClient");
    expect(deduction).not.toHaveProperty("clientAmount");
    await create({ cleanerId: "cleaner-1", amount: 10, title: "Extra", jobNumber: "JOB-1", autoApprove: false });
    const pending = m.payCreate.mock.calls[1][0].data;
    expect(pending.status).toBe("PENDING");
    expect(pending).not.toHaveProperty("billToClient");
    expect(m.reconcile).not.toHaveBeenCalled();
  });
});

describe("GET /api/admin/pay-adjustments — tracking", () => {
  const row = {
    id: "adj-1",
    status: "APPROVED",
    jobId: "job-1",
    billToClient: false,
    clientAmount: null,
    clientBillingDecidedAt: null,
    category: "SERVICE",
    requestedAmount: 30,
    approvedAmount: 30,
    attachmentKeys: ["pay-adjustments/cleaner-1/a.jpg"],
    job: { id: "job-1", jobNumber: "JOB-1", property: { id: "p", name: "P", suburb: "S", clientId: "client-1" } },
    property: null,
    clientInvoiceLine: null,
  };

  it("narrows to one job and says where the client billing stands", async () => {
    m.payFindMany.mockResolvedValue([row]);
    const response = await GET(new NextRequest("http://localhost/api/admin/pay-adjustments?jobId=job-1"));
    expect(response.status).toBe(200);
    expect(m.payFindMany.mock.calls[0][0].where).toEqual({ jobId: "job-1" });
    const [first] = await response.json();
    expect(first.job.jobNumber).toBe("JOB-1");
    expect(first.clientBilling).toMatchObject({ key: "NOT_CHARGED", canCharge: true });
    expect(first.clientBillingDefault).toBe(true);
    expect(first.attachmentUrls).toEqual([{ key: "pay-adjustments/cleaner-1/a.jpg", url: "https://files/pay-adjustments/cleaner-1/a.jpg" }]);
  });

  it("shows the invoice an extra is on", async () => {
    m.payFindMany.mockResolvedValue([
      {
        ...row,
        billToClient: true,
        clientAmount: 30,
        clientInvoiceLine: {
          id: "line-1",
          jobId: "job-1",
          invoiceId: "inv-1",
          invoice: { invoiceNumber: "INV-0009", status: "DRAFT", kind: "STANDARD", metadata: null, xeroInvoiceId: null, paidAt: null, paidAmount: 0 },
        },
      },
    ]);
    const [first] = await (await GET(new NextRequest("http://localhost/api/admin/pay-adjustments"))).json();
    expect(first.clientBilling).toMatchObject({ key: "ON_DRAFT", invoiceId: "inv-1", invoiceNumber: "INV-0009" });
  });

  it("refuses a caller without an office role", async () => {
    m.role.mockRejectedValue(new Error("FORBIDDEN"));
    expect((await GET(new NextRequest("http://localhost/api/admin/pay-adjustments"))).status).toBe(403);
  });
});

describe("approval history undo and delete — the client side follows", () => {
  const decided = {
    id: "adj-1",
    status: "APPROVED",
    cleanerId: "cleaner-1",
    cleaner: { id: "cleaner-1", name: "C", email: "c@x" },
    jobId: "job-1",
    title: "Oven clean",
    requestedAmount: 35,
    approvedAmount: 35,
    includedInPayrollRunId: null,
    includedInCleanerInvoiceId: null,
    paidOutsideAt: null,
    billToClient: true,
    clientInvoiceLineId: "line-1",
    source: null,
    adminNote: null,
  };

  beforeEach(() => {
    m.auditFind.mockResolvedValue({ id: "h1", entityId: "adj-1", after: { approvalQueue: "payAdjustments", decision: "APPROVED" } });
    m.payFindUnique.mockResolvedValue(decided);
    m.payUpdate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ ...decided, ...data }));
    m.consent.mockResolvedValue("NOT_ASKED");
    m.verify.mockResolvedValue(true);
  });

  it("refuses to undo an extra that is on an issued client invoice", async () => {
    m.lineFacts.mockResolvedValue({ invoiceNumber: "INV-0010", invoiceStatus: "SENT", contentEditable: false });
    const response = await history({ action: "undo", note: "Approved by mistake" });
    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("CLIENT_BILLING_LOCKED");
    expect(m.payUpdate).not.toHaveBeenCalled();
  });

  it("takes an undone extra off a draft client invoice in the same transaction", async () => {
    m.lineFacts.mockResolvedValue({ invoiceNumber: "INV-0009", invoiceStatus: "DRAFT", contentEditable: true });
    const response = await history({ action: "undo", note: "Approved by mistake" });
    expect(response.status).toBe(200);
    expect(m.payUpdate.mock.calls[0][0].data.status).toBe("PENDING");
    expect(m.reconcile).toHaveBeenCalledWith(expect.anything(), "adj-1", "NOT_ASKED");
  });

  it("stops billing a deleted extra before deleting it", async () => {
    // Only a pending or declined record may be deleted; one left on a draft line
    // is taken off it first.
    m.payFindUnique.mockResolvedValue({ ...decided, status: "REJECTED", approvedAmount: null });
    m.lineFacts.mockResolvedValue({ invoiceNumber: "INV-0009", invoiceStatus: "DRAFT", contentEditable: true });
    const response = await history({ action: "delete", note: "Duplicate record", security: { pin: "1234" } });
    expect(response.status).toBe(200);
    expect(m.payUpdate).toHaveBeenCalledWith({ where: { id: "adj-1" }, data: { billToClient: false } });
    expect(m.reconcile).toHaveBeenCalledWith(expect.anything(), "adj-1", "NOT_ASKED");
    expect(m.payUpdate.mock.invocationCallOrder[0]).toBeLessThan(m.payDelete.mock.invocationCallOrder[0]);
  });

  it("does not touch client billing for an extra that was never billed", async () => {
    m.payFindUnique.mockResolvedValue({ ...decided, billToClient: false, clientInvoiceLineId: null });
    const response = await history({ action: "undo", note: "Approved by mistake" });
    expect(response.status).toBe(200);
    expect(m.reconcile).not.toHaveBeenCalled();
    expect(m.consent).not.toHaveBeenCalled();
  });
});

import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * The admin payday forecast must cover EVERY payee who invoices.
 *
 * getExpectedInvoicesForPeriod predicts what each self-invoicing payee is about
 * to bill, so the admin can prepare the money. It used to select
 * `role: CLEANER` only. QA inspectors invoice on the same rail and hold no
 * cleaner assignments, so their upcoming inspection pay was invisible here even
 * though the invoice endpoint would happily bill it — real money the forecast
 * silently omitted. These tests pin the widened payee set and the
 * inspections-only inclusion rule.
 */

const userFindMany = vi.fn(async (_args?: any) => [] as any[]);
const submissionFindMany = vi.fn(async () => [] as any[]);
const getCleanerInvoiceData = vi.fn(async (_opts: any) => emptyInvoice());

vi.mock("@/lib/db", () => ({
  db: {
    user: { findMany: (a: any) => userFindMany(a) },
    cleanerInvoiceSubmission: { findMany: () => submissionFindMany() },
  },
}));
vi.mock("@/lib/cleaner/invoice", () => ({
  getCleanerInvoiceData: (o: any) => getCleanerInvoiceData(o),
}));

import { getExpectedInvoicesForPeriod } from "@/lib/cleaner/expected-invoice";

function emptyInvoice(overrides: Record<string, any> = {}) {
  return {
    cleanerName: "Payee",
    start: new Date("2026-07-01T00:00:00.000Z"),
    end: new Date("2026-07-31T00:00:00.000Z"),
    hours: 0,
    estimatedPay: 0,
    rows: [],
    expenseRows: [],
    expenseTotal: 0,
    shoppingTimeRows: [],
    shoppingTimeTotal: 0,
    extraLineRows: [],
    extraLineTotal: 0,
    qaInspectionRows: [],
    qaInspectionTotal: 0,
    includedQaAssignmentIds: [],
    includedAdjustmentIds: [],
    pendingAdjustmentCount: 0,
    pendingAdjustmentAmount: 0,
    ...overrides,
  } as any;
}

beforeEach(() => {
  userFindMany.mockReset();
  userFindMany.mockImplementation(async () => []);
  getCleanerInvoiceData.mockReset();
  getCleanerInvoiceData.mockImplementation(async () => emptyInvoice());
  submissionFindMany.mockReset();
  submissionFindMany.mockImplementation(async () => []);
});

describe("expected invoices — payee set", () => {
  it("selects BOTH cleaners and QA inspectors, not cleaners alone", async () => {
    await getExpectedInvoicesForPeriod({ startDate: "2026-07-01", endDate: "2026-07-31" });
    const where = userFindMany.mock.calls[0][0].where;
    expect(where.role).toEqual({ in: expect.arrayContaining(["CLEANER", "QA_INSPECTOR"]) });
    expect([...where.role.in].sort()).toEqual(["CLEANER", "QA_INSPECTOR"]);
    expect(where.isActive).toBe(true);
  });

  it("reads each payee's role so the admin view can tell them apart", async () => {
    await getExpectedInvoicesForPeriod({});
    expect(userFindMany.mock.calls[0][0].select.role).toBe(true);
  });

  it("includes an inspections-only inspector — no cleans is not 'nothing to pay'", async () => {
    userFindMany.mockImplementation(async () => [
      { id: "qa1", name: "Jane Inspector", email: "jane@x.com", employmentType: null, role: "QA_INSPECTOR" },
    ]);
    getCleanerInvoiceData.mockImplementation(async () =>
      emptyInvoice({
        estimatedPay: 180,
        qaInspectionRows: [
          { assignmentId: "a1", date: "2026-07-04", property: "Unit 1", amount: 90 },
          { assignmentId: "a2", date: "2026-07-05", property: "Unit 2", amount: 90 },
        ],
        qaInspectionTotal: 180,
      })
    );

    const result = await getExpectedInvoicesForPeriod({});
    expect(result.cleaners).toHaveLength(1);
    const payee = result.cleaners[0];
    expect(payee.role).toBe("QA_INSPECTOR");
    expect(payee.jobCount).toBe(0);
    expect(payee.qaInspectionCount).toBe(2);
    expect(payee.qaInspectionTotal).toBe(180);
    expect(payee.expectedTotal).toBe(180);
    // The money to prepare on payday includes the inspector's inspections.
    expect(result.grandExpectedTotal).toBe(180);
  });

  it("still drops a payee with genuinely nothing in the period", async () => {
    userFindMany.mockImplementation(async () => [
      { id: "c1", name: "Bob", email: "bob@x.com", employmentType: "CONTRACTOR", role: "CLEANER" },
    ]);
    const result = await getExpectedInvoicesForPeriod({});
    expect(result.cleaners).toEqual([]);
    expect(result.grandExpectedTotal).toBe(0);
  });

  it("forecasts each payee from their OWN id — never a shared or leaked one", async () => {
    userFindMany.mockImplementation(async () => [
      { id: "c1", name: "Bob", email: "bob@x.com", employmentType: "CONTRACTOR", role: "CLEANER" },
      { id: "qa1", name: "Jane", email: "jane@x.com", employmentType: null, role: "QA_INSPECTOR" },
    ]);
    await getExpectedInvoicesForPeriod({});
    expect(getCleanerInvoiceData.mock.calls.map((c) => c[0].userId)).toEqual(["c1", "qa1"]);
    // Only what's still owed is forecast (nothing already on a pay run).
    for (const call of getCleanerInvoiceData.mock.calls) {
      expect(call[0].excludePaidJobs).toBe(true);
    }
  });
});

it("matches stable job IDs across all live submissions and never claims a live forecast is a snapshot match", async () => {
  userFindMany.mockResolvedValue([{ id: "cleaner", name: "Test", email: "test@example.test", role: "CLEANER" }]);
  getCleanerInvoiceData.mockResolvedValue(emptyInvoice({ estimatedPay: 50, rows: [
    { jobId: "job-1", jobName: "Same property", date: "2026-07-01", amount: 25 },
    { jobId: "job-2", jobName: "Same property", date: "2026-07-02", amount: 25 },
  ] }));
  submissionFindMany.mockResolvedValue([{ id: "sub-1", status: "SUBMITTED", totalAmount: 25, createdAt: new Date(), lineData: { jobIds: ["job-1"], lines: [{ description: "Same property" }] } }]);
  const result = await getExpectedInvoicesForPeriod({});
  expect(result.cleaners[0].submission?.missingJobs.map(row => row.jobId)).toEqual(["job-2"]);
  expect(result.cleaners[0].submission?.variance).toBeNull();
});

// 2026-12-20: a job billed while unfinished still has pay to come.
it("keeps a part-paid job listed as not yet covered by the submitted invoice", async () => {
  userFindMany.mockResolvedValue([{ id: "cleaner", name: "Test", email: "test@example.test", role: "CLEANER" }]);
  getCleanerInvoiceData.mockResolvedValue(emptyInvoice({ estimatedPay: 150, rows: [
    { jobId: "job-1", jobName: "Finished earlier", date: "2026-07-01", amount: 50 },
    { jobId: "job-2", jobName: "Was unfinished", date: "2026-07-02", amount: 100 },
  ] }));
  submissionFindMany.mockResolvedValue([{ id: "sub-1", status: "SUBMITTED", totalAmount: 90, createdAt: new Date(), lineData: {
    jobIds: ["job-1", "job-2"],
    partJobs: { "job-2": { paidBase: 40, hours: 0.8, state: "STARTED" } },
    lines: [{ description: "Finished earlier" }, { description: "Was unfinished", partJobId: "job-2", partExtras: 0, quantity: 1, unitAmount: 40 }],
  } }]);
  const result = await getExpectedInvoicesForPeriod({});
  expect(result.cleaners[0].submission?.missingJobs.map(row => row.jobId)).toEqual(["job-2"]);
});

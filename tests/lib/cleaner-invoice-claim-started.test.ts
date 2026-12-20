// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Claiming an invoice that carries a started job (owner request 2026-12-20):
 * a part-paid job may come back for its balance, a fully billed job may not,
 * and an unfinished line is refused once the job is no longer unfinished.
 */

const m = vi.hoisted(() => ({ tx: vi.fn(), previous: vi.fn(), create: vi.fn(), jobCount: vi.fn(), locks: vi.fn() }));

vi.mock("@/lib/db", () => ({ db: { $transaction: m.tx } }));
vi.mock("@/lib/billing/invoice-sequence", () => ({ issueInvoiceNumber: async () => "CL-1" }));
vi.mock("@/lib/inventory/shopping-runs", () => ({
  markCleanerShoppingRunsInvoiced: vi.fn(),
  stampShoppingSettlementsForCleanerInvoice: vi.fn(),
}));
vi.mock("@/lib/finance/holiday-rates", () => ({ assertHolidayRateSnapshots: vi.fn() }));

import { claimCleanerInvoice } from "@/lib/cleaner/invoice-claim";

type ClaimData = Parameters<typeof claimCleanerInvoice>[0]["data"];

function dataWith(rows: Array<{ jobId: string }>, partJobs: Record<string, unknown> = {}): ClaimData {
  return {
    start: new Date(),
    end: new Date(),
    rows,
    partJobs,
    extraLineRows: [],
    qaInspectionRows: [],
    expenseRows: [],
    shoppingTimeRows: [],
    includedAdjustmentIds: [],
    claimableAllowanceDays: [],
    transportAllowanceRows: [],
    hours: 1,
    estimatedPay: 50,
  } as unknown as ClaimData;
}

const partRecord = { paidBase: 40, hours: 0.8, state: "STARTED" };

function claim(data: ClaimData) {
  return claimCleanerInvoice({ cleanerId: "cleaner", requestId: "request", data, lineData: {} });
}

/** The statuses each job count was asked for, in call order. */
function countedStatuses(): string[][] {
  return m.jobCount.mock.calls.map((call) => call[0].where.status.in as string[]);
}

beforeEach(() => {
  vi.resetAllMocks();
  m.previous.mockResolvedValue([]);
  m.jobCount.mockImplementation(async (args: { where: { id: { in: string[] } } }) => args.where.id.in.length);
  m.create.mockResolvedValue({ id: "receipt", invoiceNumber: "CL-1", status: "SENDING" });
  m.tx.mockImplementation(async (fn: (tx: unknown) => unknown) =>
    fn({
      $executeRaw: m.locks,
      $queryRaw: m.locks,
      cleanerInvoiceSubmission: { findMany: m.previous, create: m.create },
      job: { count: m.jobCount },
    })
  );
});

describe("claiming a cleaner invoice with started work", () => {
  it("checks finished jobs against finished statuses and started jobs against unfinished ones", async () => {
    await claim(dataWith([{ jobId: "done" }, { jobId: "running" }], { running: partRecord }));
    expect(countedStatuses()).toEqual([
      ["SUBMITTED", "QA_REVIEW", "COMPLETED", "INVOICED"],
      ["IN_PROGRESS", "WAITING_CONTINUATION_APPROVAL", "PAUSED"],
    ]);
    expect(m.jobCount.mock.calls[0][0].where.id.in).toEqual(["done"]);
    expect(m.jobCount.mock.calls[1][0].where.id.in).toEqual(["running"]);
    expect(m.create).toHaveBeenCalledOnce();
  });

  it("refuses an unfinished line once the job is no longer unfinished", async () => {
    m.jobCount.mockImplementation(async (args: { where: { status: { in: string[] }; id: { in: string[] } } }) =>
      args.where.status.in.includes("IN_PROGRESS") ? 0 : args.where.id.in.length
    );
    await expect(claim(dataWith([{ jobId: "running" }], { running: partRecord }))).rejects.toThrow("A started job changed");
    expect(m.create).not.toHaveBeenCalled();
  });

  it("keeps the payroll and assignment guards on an unfinished job", async () => {
    await claim(dataWith([{ jobId: "running" }], { running: partRecord }));
    expect(m.jobCount.mock.calls[0][0].where).toMatchObject({
      payrollRunId: null,
      cleanSkipStatus: { not: "SKIPPED" },
      assignments: { some: { userId: "cleaner", removedAt: null } },
    });
  });

  it("lets a part-paid job come back for its balance", async () => {
    m.previous.mockResolvedValue([
      { id: "old", status: "SUBMITTED", lineData: { requestId: "other", jobIds: ["job"], partJobs: { job: partRecord } } },
    ]);
    await expect(claim(dataWith([{ jobId: "job" }]))).resolves.toMatchObject({ id: "receipt", reused: false });
  });

  it("still refuses a job an earlier invoice billed in full", async () => {
    m.previous.mockResolvedValue([{ id: "old", status: "SUBMITTED", lineData: { requestId: "other", jobIds: ["job"] } }]);
    await expect(claim(dataWith([{ jobId: "job" }]))).rejects.toThrow("Invoice work changed");
    expect(m.create).not.toHaveBeenCalled();
  });

  it("refuses a job once its balance has been billed", async () => {
    m.previous.mockResolvedValue([
      { id: "first", status: "PAID", lineData: { requestId: "a", jobIds: ["job"], partJobs: { job: partRecord } } },
      { id: "second", status: "SUBMITTED", lineData: { requestId: "b", jobIds: ["job"] } },
    ]);
    await expect(claim(dataWith([{ jobId: "job" }]))).rejects.toThrow("Invoice work changed");
  });
});

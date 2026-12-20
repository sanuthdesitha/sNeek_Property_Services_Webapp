import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  stats: vi.fn(),
  context: vi.fn(),
  overdueRows: vi.fn(),
  submissionAggregate: vi.fn(),
  submissionRows: vi.fn(),
  submissionCount: vi.fn(),
  payAggregate: vi.fn(),
  timeCount: vi.fn(),
  unfinished: vi.fn(),
  expected: vi.fn(),
  users: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({
  db: {
    clientInvoice: { findMany: m.overdueRows },
    cleanerInvoiceSubmission: { aggregate: m.submissionAggregate, findMany: m.submissionRows, count: m.submissionCount },
    cleanerPayAdjustment: { aggregate: m.payAggregate },
    timeLogAdjustmentRequest: { count: m.timeCount },
    user: { findMany: m.users },
  },
}));
vi.mock("@/lib/billing/client-invoice-stats", () => ({ getClientInvoiceStats: m.stats }));
vi.mock("@/lib/billing/client-invoice-list", () => ({ loadListContext: m.context, overdueWhere: () => ({ overdue: true }) }));
vi.mock("@/lib/cleaner/invoice-unfinished", () => ({ unfinishedJobsBySubmission: m.unfinished }));
vi.mock("@/lib/cleaner/expected-invoice", () => ({ getExpectedInvoicesForPeriod: m.expected }));

import { getMoneyToday, getNotSentCleaners, listCleanerInvoicesToPay } from "@/lib/finance/money-today";

const STATS = {
  readyToBill: { total: 3175, jobs: 14, clients: 3, unratedJobs: 1, blockedClients: 0 },
  drafts: { count: 2, total: 3795, missingRateDrafts: 0, missingRateJobs: 0 },
  outstanding: { count: 3, owing: 4090, overdue: 1, oldest: null },
  paidThisMonth: { count: 2, total: 3780, monthStart: "2026-12-01" },
  invoicedThisMonth: { total: 0, invoiceCount: 0, invoiceTotal: 0, creditNoteCount: 0, creditTotal: 0, monthStart: "2026-12-01" },
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  m.stats.mockResolvedValue(STATS);
  m.context.mockResolvedValue({ timezone: "Australia/Sydney", overdueIds: ["i1"], fullyCreditedIds: [] });
  m.overdueRows.mockResolvedValue([{ totalAmount: 1000, paidAmount: 100, creditNotes: [{ status: "SENT", totalAmount: -20 }] }]);
  m.submissionAggregate.mockImplementation(async ({ where }: { where: { status: { in: string[] } } }) =>
    where.status.in.includes("APPROVED") ? { _count: { _all: 6 }, _sum: { totalAmount: 2412.5 } } : { _count: { _all: 0 }, _sum: { totalAmount: null } },
  );
  m.submissionRows.mockResolvedValue([
    { id: "s1", totalAmount: 1000.335, lineData: {} },
    { id: "s2", totalAmount: 1731.335, lineData: {} },
  ]);
  m.unfinished.mockResolvedValue(new Map([["s1", [{ jobId: "a" }, { jobId: "b" }]], ["s2", [{ jobId: "c" }]]]));
  m.payAggregate.mockResolvedValue({ _count: { _all: 1 }, _sum: { requestedAmount: 52.5 } });
  m.timeCount.mockResolvedValue(1);
});

describe("getMoneyToday", () => {
  it("reads each part from the tab's own service and sums on the server", async () => {
    const today = await getMoneyToday({ clients: true, cleaners: true }, new Date("2026-12-14T02:00:00Z"));
    expect(today.clients).toEqual({
      state: "ok",
      value: {
        owed: { count: 3, amount: 4090 },
        overdue: { count: 1, amount: 880 },
        notDue: { count: 2, amount: 3210 },
        drafts: { count: 2, amount: 3795 },
        readyToBill: { jobs: 14, clients: 3, amount: 3175, unratedJobs: 1 },
        paidThisMonth: { count: 2, amount: 3780, monthStart: "2026-12-01" },
      },
    });
    expect(m.overdueRows).toHaveBeenCalledWith(expect.objectContaining({ where: { overdue: true } }));
    expect(today.cleaners).toEqual({
      state: "ok",
      value: {
        toCheck: { count: 2, amount: 2731.67, unfinishedJobs: 3 },
        toPay: { count: 6, amount: 2412.5 },
        paidClaims: { count: 0, amount: 0 },
      },
    });
    expect(today.payChanges).toEqual({ state: "ok", value: { payRequests: { count: 1, amount: 52.5 }, timeRequests: 1 } });
  });

  it("does not read a part the viewer may not open", async () => {
    const today = await getMoneyToday({ clients: true, cleaners: false });
    expect(today.cleaners).toEqual({ state: "hidden" });
    expect(today.payChanges).toEqual({ state: "hidden" });
    expect(m.submissionRows).not.toHaveBeenCalled();
    expect(m.submissionAggregate).not.toHaveBeenCalled();
    expect(m.payAggregate).not.toHaveBeenCalled();

    vi.clearAllMocks();
    const other = await getMoneyToday({ clients: false, cleaners: true });
    expect(other.clients).toEqual({ state: "hidden" });
    expect(m.stats).not.toHaveBeenCalled();
    expect(m.overdueRows).not.toHaveBeenCalled();
  });

  it("reports a failed part as failed and keeps the others", async () => {
    m.stats.mockRejectedValue(new Error("database down"));
    const today = await getMoneyToday({ clients: true, cleaners: true });
    expect(today.clients).toEqual({ state: "failed" });
    expect(today.cleaners.state).toBe("ok");
    expect(today.payChanges.state).toBe("ok");
  });

  it("keeps the invoices to check and says the unfinished jobs are unknown when that read fails", async () => {
    m.unfinished.mockRejectedValue(new Error("jobs unreadable"));
    const today = await getMoneyToday({ clients: false, cleaners: true });
    expect(today.cleaners).toMatchObject({ state: "ok", value: { toCheck: { count: 2, amount: 2731.67, unfinishedJobs: null } } });
  });
});

describe("getNotSentCleaners", () => {
  it("asks for this month so far in the organisation timezone", async () => {
    m.expected.mockResolvedValue({
      start: "2026-12-01",
      end: "2026-12-15",
      cleaners: [
        { jobCount: 2, expectedTotal: 500, submission: null },
        { jobCount: 1, expectedTotal: 80, submission: { id: "s" } },
      ],
    });
    // 14 Dec 14:30 UTC is already 15 Dec in Sydney.
    const result = await getNotSentCleaners(new Date("2026-12-14T14:30:00Z"));
    expect(m.expected).toHaveBeenCalledWith({ startDate: "2026-12-01", endDate: "2026-12-15" });
    expect(result).toEqual({ count: 1, expectedAmount: 500, start: "2026-12-01", end: "2026-12-15" });
  });
});

describe("listCleanerInvoicesToPay", () => {
  it("lists approved, unpaid invoices oldest first with the payee's name", async () => {
    m.submissionRows.mockResolvedValue([
      { id: "s1", invoiceNumber: "CI-1", cleanerId: "u1", periodStart: new Date("2026-12-01T00:00:00Z"), periodEnd: new Date("2026-12-14T00:00:00Z"), totalAmount: 310, status: "APPROVED" },
    ]);
    m.submissionCount.mockResolvedValue(4);
    m.users.mockResolvedValue([{ id: "u1", name: "Jane Cleaner", email: "jane@example.com" }]);
    const result = await listCleanerInvoicesToPay();
    expect(m.submissionRows).toHaveBeenCalledWith(
      expect.objectContaining({ where: { status: { in: ["APPROVED", "XERO_EXPORTING", "XERO_PUSHED"] } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 8 }),
    );
    expect(result.rows).toEqual([
      { id: "s1", invoiceNumber: "CI-1", cleanerName: "Jane Cleaner", periodStart: "2026-12-01T00:00:00.000Z", periodEnd: "2026-12-14T00:00:00.000Z", totalAmount: 310, status: "APPROVED" },
    ]);
    expect(result.total).toEqual({ count: 6, amount: 2412.5 });
    expect(result.toCheck).toBe(4);
  });
});

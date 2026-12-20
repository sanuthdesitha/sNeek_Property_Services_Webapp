import { describe, expect, it } from "vitest";
import {
  failedMoneyParts,
  moneyTodayRows,
  notDueFrom,
  notSentFrom,
  type CleanerMoneyToday,
  type ClientMoneyToday,
  type MoneyPart,
  type PayChangesToday,
} from "@/lib/finance/money-today-rules";

const clients = (over: Partial<ClientMoneyToday> = {}): ClientMoneyToday => ({
  owed: { count: 3, amount: 4090 },
  overdue: { count: 1, amount: 880 },
  notDue: { count: 2, amount: 3210 },
  drafts: { count: 2, amount: 3795 },
  readyToBill: { jobs: 14, clients: 3, amount: 3175, unratedJobs: 0 },
  paidThisMonth: { count: 2, amount: 3780, monthStart: "2026-12-01" },
  ...over,
});

const cleaners = (over: Partial<CleanerMoneyToday> = {}): CleanerMoneyToday => ({
  toCheck: { count: 4, amount: 2731.67, unfinishedJobs: 4 },
  toPay: { count: 6, amount: 2412.5 },
  paidClaims: { count: 0, amount: 0 },
  ...over,
});

const changes = (over: Partial<PayChangesToday> = {}): PayChangesToday => ({
  payRequests: { count: 1, amount: 52.5 },
  timeRequests: 1,
  ...over,
});

const ok = <T,>(value: T): MoneyPart<T> => ({ state: "ok", value });

describe("money today rows", () => {
  it("lists what needs the office, most urgent first, each with its filtered list", () => {
    const rows = moneyTodayRows({ clients: ok(clients()), cleaners: ok(cleaners()), payChanges: ok(changes()) });
    expect(rows.map((row) => row.key)).toEqual(["overdue", "cleaner-to-check", "drafts", "ready-to-bill", "pay-changes"]);
    expect(rows[0]).toMatchObject({ count: 1, title: "Client invoice overdue", amount: 880, href: "/v2/admin/finance?tab=invoices&status=overdue" });
    expect(rows[1]).toMatchObject({
      count: 4,
      title: "Cleaner invoices to check",
      detail: "4 jobs on them are not finished.",
      amount: 2731.67,
      href: "/v2/admin/finance?tab=cleaner-invoices&view=submitted&status=SUBMITTED",
    });
    expect(rows[2].href).toBe("/v2/admin/finance?tab=invoices&status=DRAFT");
    expect(rows[3]).toMatchObject({ count: 14, detail: "3 clients.", href: "/v2/admin/finance/invoices/new" });
    expect(rows[4]).toMatchObject({ count: 2, amount: 52.5, detail: "1 extra pay request, 1 time correction. The amount is the extra pay asked for." });
  });

  it("leaves out a row with nothing waiting", () => {
    const rows = moneyTodayRows({
      clients: ok(clients({ overdue: { count: 0, amount: 0 }, drafts: { count: 0, amount: 0 }, readyToBill: { jobs: 0, clients: 0, amount: 0, unratedJobs: 0 } })),
      cleaners: ok(cleaners({ toCheck: { count: 0, amount: 0, unfinishedJobs: 0 } })),
      payChanges: ok(changes({ payRequests: { count: 0, amount: 0 }, timeRequests: 0 })),
    });
    expect(rows).toEqual([]);
  });

  it("says so when the unfinished jobs could not be checked, and never calls that none", () => {
    const [row] = moneyTodayRows({
      clients: { state: "hidden" },
      cleaners: ok(cleaners({ toCheck: { count: 1, amount: 100, unfinishedJobs: null } })),
      payChanges: { state: "hidden" },
    });
    expect(row.title).toBe("Cleaner invoice to check");
    expect(row.detail).toBe("Unfinished jobs on it could not be checked. Open the invoice to see.");
  });

  it("says every job is finished only when that was read", () => {
    const [row] = moneyTodayRows({
      clients: { state: "hidden" },
      cleaners: ok(cleaners({ toCheck: { count: 2, amount: 100, unfinishedJobs: 0 } })),
      payChanges: { state: "hidden" },
    });
    expect(row.detail).toBe("Every job on them is finished.");
  });

  it("notes jobs with no rate that are not in the ready-to-bill amount", () => {
    const rows = moneyTodayRows({
      clients: ok(clients({ overdue: { count: 0, amount: 0 }, drafts: { count: 0, amount: 0 }, readyToBill: { jobs: 5, clients: 1, amount: 400, unratedJobs: 2 } })),
      cleaners: { state: "hidden" },
      payChanges: { state: "hidden" },
    });
    expect(rows[0].detail).toBe("1 client. 2 jobs have no rate and are not in the amount.");
  });

  it("gives time corrections no dollar figure and opens the time list", () => {
    const [row] = moneyTodayRows({
      clients: { state: "hidden" },
      cleaners: { state: "hidden" },
      payChanges: ok(changes({ payRequests: { count: 0, amount: 0 }, timeRequests: 2 })),
    });
    expect(row).toMatchObject({ count: 2, amount: null, detail: "2 time corrections.", href: "/v2/admin/finance?tab=time" });
  });

  it("shows payment claims waiting for the office", () => {
    const rows = moneyTodayRows({
      clients: { state: "hidden" },
      cleaners: ok(cleaners({ toCheck: { count: 0, amount: 0, unfinishedJobs: 0 }, paidClaims: { count: 1, amount: 310 } })),
      payChanges: { state: "hidden" },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ key: "paid-claims", title: "Cleaner says they were paid", href: "/v2/admin/finance?tab=cleaner-invoices&view=submitted&status=PAID_CLAIMED" });
  });

  it("adds no rows for a failed or hidden part, and names the failed ones", () => {
    const input = { clients: { state: "failed" } as const, cleaners: { state: "hidden" } as const, payChanges: { state: "failed" } as const };
    expect(moneyTodayRows(input)).toEqual([]);
    expect(failedMoneyParts(input)).toEqual(["client invoices", "pay and time changes"]);
  });
});

describe("money today figures", () => {
  it("takes overdue from owed, never below zero", () => {
    expect(notDueFrom({ count: 3, amount: 4090 }, { count: 1, amount: 880 })).toEqual({ count: 2, amount: 3210 });
    expect(notDueFrom({ count: 1, amount: 100 }, { count: 2, amount: 150 })).toEqual({ count: 0, amount: 0 });
  });

  it("counts payees with jobs in the period and no invoice", () => {
    const result = notSentFrom({
      start: "2026-12-01",
      end: "2026-12-14",
      cleaners: [
        { jobCount: 3, expectedTotal: 700.1, submission: null },
        { jobCount: 2, expectedTotal: 770.2, submission: null },
        { jobCount: 4, expectedTotal: 900, submission: { id: "s1" } },
        { jobCount: 0, expectedTotal: 45, submission: null },
      ],
    });
    expect(result).toEqual({ count: 2, expectedAmount: 1470.3, start: "2026-12-01", end: "2026-12-14" });
  });
});

describe("money today wording", () => {
  it("speaks of one invoice as it, not them", () => {
    const [row] = moneyTodayRows({
      clients: { state: "hidden" },
      cleaners: ok(cleaners({ toCheck: { count: 1, amount: 180.83, unfinishedJobs: 2 } })),
      payChanges: { state: "hidden" },
    });
    expect(row.detail).toBe("2 jobs on it are not finished.");
  });
});

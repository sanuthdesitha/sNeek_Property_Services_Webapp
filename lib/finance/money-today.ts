import "server-only";
/**
 * Reads for the "Today" tab of Invoices and payments (2026-12-20). Each part
 * is read on its own, so one failing read leaves the others standing and is
 * reported as "could not be read" rather than as zero. Every figure comes from
 * the service the matching tab already uses, so Today and the tab agree:
 *   clients     — getClientInvoiceStats (the Client invoices tab's figures) plus
 *                 what is owing on the overdue invoices (same overdue rule).
 *   cleaners    — stored totals of payee invoices by status, and the unfinished
 *                 jobs still on the ones waiting for a check.
 *   pay changes — the Approvals "Pay" and "Clock" queues' own pending rules.
 *   not sent    — the Predicted view's forecast for this month so far.
 * Nothing here writes, and a part the viewer may not open is never read.
 */
import { PayAdjustmentStatus } from "@prisma/client";
import { formatInTimeZone } from "date-fns-tz";
import { db } from "@/lib/db";
import { ACCOUNTABILITY_SOURCES } from "@/lib/admin/approvals/sources";
import { getClientInvoiceStats } from "@/lib/billing/client-invoice-stats";
import { loadListContext, overdueWhere } from "@/lib/billing/client-invoice-list";
import { getExpectedInvoicesForPeriod } from "@/lib/cleaner/expected-invoice";
import { unfinishedJobsBySubmission } from "@/lib/cleaner/invoice-unfinished";
import { creditedAmountOf, REDUCING_CREDIT_NOTES_SELECT, summarizeReceivables } from "./receivables";
import {
  notDueFrom,
  notSentFrom,
  type CleanerMoneyToday,
  type ClientMoneyToday,
  type CountAndAmount,
  type MoneyPart,
  type NotSentCleaners,
  type PayChangesToday,
} from "./money-today-rules";

/** Approved by the office (or already in Xero) and not recorded as paid. */
export const CLEANER_TO_PAY_STATUSES = ["APPROVED", "XERO_EXPORTING", "XERO_PUSHED"] as const;

export type MoneyToday = {
  clients: MoneyPart<ClientMoneyToday>;
  cleaners: MoneyPart<CleanerMoneyToday>;
  payChanges: MoneyPart<PayChangesToday>;
};

export type MoneyTodayScope = {
  /** Finance pack: client invoices. */
  clients: boolean;
  /** Payroll pack: cleaner invoices, pay and time changes. */
  cleaners: boolean;
};

async function readPart<T>(name: string, allowed: boolean, read: () => Promise<T>): Promise<MoneyPart<T>> {
  if (!allowed) return { state: "hidden" };
  try {
    return { state: "ok", value: await read() };
  } catch (error) {
    console.error(`[money-today] ${name} could not be read`, error);
    return { state: "failed" };
  }
}

async function readOverdue(now: Date): Promise<CountAndAmount> {
  const context = await loadListContext(now);
  const rows = await db.clientInvoice.findMany({
    where: overdueWhere(context),
    select: { totalAmount: true, paidAmount: true, creditNotes: REDUCING_CREDIT_NOTES_SELECT },
  });
  const summary = summarizeReceivables(
    rows.map((row) => ({ totalAmount: row.totalAmount, paidAmount: row.paidAmount, creditedAmount: creditedAmountOf(row.creditNotes) })),
  );
  return { count: summary.outstandingCount, amount: summary.outstandingAud };
}

async function readClients(now: Date): Promise<ClientMoneyToday> {
  const [stats, overdue] = await Promise.all([getClientInvoiceStats(now), readOverdue(now)]);
  const owed: CountAndAmount = { count: stats.outstanding.count, amount: stats.outstanding.owing };
  return {
    owed,
    overdue,
    notDue: notDueFrom(owed, overdue),
    drafts: { count: stats.drafts.count, amount: stats.drafts.total },
    readyToBill: {
      jobs: stats.readyToBill.jobs,
      clients: stats.readyToBill.clients,
      amount: stats.readyToBill.total,
      unratedJobs: stats.readyToBill.unratedJobs,
    },
    paidThisMonth: { count: stats.paidThisMonth.count, amount: stats.paidThisMonth.total, monthStart: stats.paidThisMonth.monthStart },
  };
}

async function sumByStatus(statuses: readonly string[]): Promise<CountAndAmount> {
  const result = await db.cleanerInvoiceSubmission.aggregate({
    where: { status: { in: [...statuses] } },
    _count: { _all: true },
    _sum: { totalAmount: true },
  });
  return { count: result._count._all, amount: Number((result._sum.totalAmount ?? 0).toFixed(2)) };
}

async function readToCheck(): Promise<CleanerMoneyToday["toCheck"]> {
  const rows = await db.cleanerInvoiceSubmission.findMany({
    where: { status: "SUBMITTED" },
    select: { id: true, totalAmount: true, lineData: true },
  });
  const amount = Number(rows.reduce((sum, row) => sum + row.totalAmount, 0).toFixed(2));
  // The jobs are a second read: when it fails the invoices are still counted,
  // and the row says the unfinished jobs could not be checked.
  const unfinishedJobs = await unfinishedJobsBySubmission(rows)
    .then((bySubmission) => Array.from(bySubmission.values()).reduce((sum, jobs) => sum + jobs.length, 0))
    .catch((error) => {
      console.error("[money-today] unfinished jobs could not be read", error);
      return null;
    });
  return { count: rows.length, amount, unfinishedJobs };
}

async function readCleaners(): Promise<CleanerMoneyToday> {
  const [toCheck, toPay, paidClaims] = await Promise.all([
    readToCheck(),
    sumByStatus(CLEANER_TO_PAY_STATUSES),
    sumByStatus(["PAID_CLAIMED"]),
  ]);
  return { toCheck, toPay, paidClaims };
}

/** Pending extra pay and time corrections, by the Approvals queues' own rules. */
export async function readPayChanges(): Promise<PayChangesToday> {
  const [pay, timeRequests] = await Promise.all([
    db.cleanerPayAdjustment.aggregate({
      where: {
        status: PayAdjustmentStatus.PENDING,
        OR: [{ source: null }, { source: { notIn: [...ACCOUNTABILITY_SOURCES] } }],
      },
      _count: { _all: true },
      _sum: { requestedAmount: true },
    }),
    db.timeLogAdjustmentRequest.count({ where: { status: "PENDING" } }),
  ]);
  return {
    payRequests: { count: pay._count._all, amount: Number((pay._sum.requestedAmount ?? 0).toFixed(2)) },
    timeRequests,
  };
}

export async function getMoneyToday(scope: MoneyTodayScope, now = new Date()): Promise<MoneyToday> {
  const [clients, cleaners, payChanges] = await Promise.all([
    readPart("client invoices", scope.clients, () => readClients(now)),
    readPart("cleaner invoices", scope.cleaners, readCleaners),
    readPart("pay and time changes", scope.cleaners, readPayChanges),
  ]);
  return { clients, cleaners, payChanges };
}

/**
 * Payees with work this month and no invoice sent for it. Slow (it builds
 * every payee's forecast), so the page streams it apart from the rest.
 */
export async function getNotSentCleaners(now = new Date()): Promise<NotSentCleaners> {
  const context = await loadListContext(now);
  const end = formatInTimeZone(now, context.timezone, "yyyy-MM-dd");
  const start = `${end.slice(0, 7)}-01`;
  return notSentFrom(await getExpectedInvoicesForPeriod({ startDate: start, endDate: end }));
}

/** Cleaner invoices approved and not recorded as paid, oldest first, for the Pay runs tab. */
export type CleanerInvoiceToPay = {
  id: string;
  invoiceNumber: string | null;
  cleanerName: string;
  periodStart: string;
  periodEnd: string;
  totalAmount: number;
  status: string;
};

export async function listCleanerInvoicesToPay(limit = 8): Promise<{ rows: CleanerInvoiceToPay[]; total: CountAndAmount; toCheck: number }> {
  const where = { status: { in: [...CLEANER_TO_PAY_STATUSES] } };
  const [rows, total, toCheck] = await Promise.all([
    db.cleanerInvoiceSubmission.findMany({
      where,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: limit,
      select: { id: true, invoiceNumber: true, cleanerId: true, periodStart: true, periodEnd: true, totalAmount: true, status: true },
    }),
    sumByStatus(CLEANER_TO_PAY_STATUSES),
    db.cleanerInvoiceSubmission.count({ where: { status: "SUBMITTED" } }),
  ]);
  const payees = await db.user.findMany({
    where: { id: { in: Array.from(new Set(rows.map((row) => row.cleanerId))) } },
    select: { id: true, name: true, email: true },
  });
  const nameOf = new Map(payees.map((payee) => [payee.id, payee.name || payee.email || "Cleaner"]));
  return {
    rows: rows.map((row) => ({
      id: row.id,
      invoiceNumber: row.invoiceNumber ?? null,
      cleanerName: nameOf.get(row.cleanerId) ?? "Cleaner",
      periodStart: row.periodStart.toISOString(),
      periodEnd: row.periodEnd.toISOString(),
      totalAmount: row.totalAmount,
      status: row.status,
    })),
    total,
    toCheck,
  };
}


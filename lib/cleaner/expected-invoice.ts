import { db } from "@/lib/db";
import { getCleanerInvoiceData } from "@/lib/cleaner/invoice";
import { priorJobPayments } from "@/lib/cleaner/invoice-started-jobs";
import { INVOICE_PAYEE_ROLES } from "@/lib/profile/completeness";

/**
 * Predict what each cleaner is going to invoice for a pay period, BEFORE they
 * submit — so the admin can (a) see the money to prepare for upcoming pay days
 * and (b) review each expected invoice with full transparency: which hours the
 * cleaner overrode vs the system's original, which extra payments are approved
 * vs still pending, and — once they DO submit — whether their submitted total
 * matches what we expected (i.e. jobs they forgot to add, or amounts that drift).
 *
 * This reuses getCleanerInvoiceData (the exact same computation the cleaner sees
 * on their own invoice screen), so the prediction and the cleaner's number are
 * derived from one source of truth — no separate, drifting math.
 */

export interface ExpectedInvoiceRow {
  jobId: string;
  date: string;
  jobName: string;
  property: string;
  jobType: string;
  hours: number;
  originalHours: number;
  isHoursOverridden: boolean;
  hoursChangeNote?: string;
  baseAmount: number;
  approvedExtraAmount: number;
  transportAllowance: number;
  amount: number;
  rateMissing: boolean;
  comment?: string;
}

export interface ExpectedCleanerInvoice {
  cleanerId: string;
  cleanerName: string;
  cleanerEmail: string;
  /** CLEANER or QA_INSPECTOR — both raise their own invoices on this rail. */
  role: string;
  /** Employment type — CONTRACTOR cleaners invoice; others are payrolled. */
  employmentType: string | null;
  expectedTotal: number;
  expectedHours: number;
  jobCount: number;
  /** Rows whose paid-hours the cleaner changed away from the system default. */
  overriddenCount: number;
  /** Approved extra pay already folded into the job lines above. */
  approvedExtraTotal: number;
  /** Extra-pay requests still awaiting admin approval (NOT in expectedTotal). */
  pendingCount: number;
  pendingAmount: number;
  /** Job lines with a missing pay rate — expectedTotal understates until fixed. */
  rateMissingCount: number;
  expenseTotal: number;
  shoppingTimeTotal: number;
  /** QA inspection pay this payee will bill (already inside expectedTotal). */
  qaInspectionTotal: number;
  qaInspectionCount: number;
  rows: ExpectedInvoiceRow[];
  /** If the cleaner has already submitted an invoice overlapping this period. */
  submission: {
    id: string;
    status: string;
    submittedTotal: number;
    submittedJobCount: number;
    submittedAt: string;
    /** Null when current unsettled forecast cannot be compared to historical snapshots. */
    variance: number | null;
    /** Expected jobs not represented in the submitted lines (forgot to add). */
    missingJobs: Array<{ jobId: string; jobName: string; date: string; amount: number }>;
  } | null;
}

export interface ExpectedInvoicesResult {
  start: string;
  end: string;
  /** Sum of every non-contractor+contractor expected total — money to prepare. */
  grandExpectedTotal: number;
  /** Sum of pending (unapproved) extra pay across all cleaners. */
  grandPendingAmount: number;
  cleaners: ExpectedCleanerInvoice[];
}

function fmtDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export async function getExpectedInvoicesForPeriod(opts: {
  startDate?: string;
  endDate?: string;
  cleanerId?: string;
}): Promise<ExpectedInvoicesResult> {
  // Every role that raises its own invoice, not just cleaners. QA inspectors
  // self-invoice on this same rail, and an inspector holds no cleaner
  // assignments — filtering on CLEANER left their upcoming inspection pay out
  // of the admin payday forecast entirely, even though getCleanerInvoiceData
  // already computes it and the send route already bills it.
  const cleaners = await db.user.findMany({
    where: {
      role: { in: INVOICE_PAYEE_ROLES },
      isActive: true,
      ...(opts.cleanerId ? { id: opts.cleanerId } : {}),
    },
    select: { id: true, name: true, email: true, employmentType: true, role: true },
    orderBy: { name: "asc" },
  });

  const results: ExpectedCleanerInvoice[] = [];

  for (const cleaner of cleaners) {
    // excludePaidJobs: only count what is still owed (not already on a pay run),
    // so the prediction reflects money genuinely upcoming.
    const data = await getCleanerInvoiceData({
      userId: cleaner.id,
      startDate: opts.startDate,
      endDate: opts.endDate,
      excludePaidJobs: true,
    });

    const hasAnything =
      data.rows.length > 0 ||
      data.expenseTotal > 0 ||
      data.shoppingTimeTotal > 0 ||
      // A payee who did only QA inspections has no job rows at all; without this
      // their upcoming pay would be invisible to the admin payday forecast.
      data.qaInspectionRows.length > 0 ||
      data.pendingAdjustmentCount > 0;
    if (!hasAnything) continue;

    const rows: ExpectedInvoiceRow[] = data.rows.map((r) => ({
      jobId: r.jobId,
      date: r.date,
      jobName: r.jobName,
      property: r.property,
      jobType: r.jobType,
      hours: r.hours,
      originalHours: r.originalHours,
      isHoursOverridden: r.isHoursOverridden,
      hoursChangeNote: r.hoursChangeNote,
      baseAmount: r.baseAmount,
      approvedExtraAmount: r.approvedExtraAmount,
      transportAllowance: r.transportAllowance,
      amount: r.amount,
      rateMissing: r.rateMissing,
      comment: r.comment,
    }));

    // Pair with an already-submitted invoice overlapping this period, if any.
    const submissionRows = await db.cleanerInvoiceSubmission.findMany({
      where: {
        cleanerId: cleaner.id,
        status: { notIn: ["VOID", "CHANGES_REQUESTED", "SENDING"] },
        periodStart: { lte: data.end },
        periodEnd: { gte: data.start },
      },
      orderBy: { createdAt: "desc" },
    });

    const submissionRow = submissionRows[0];
    let submission: ExpectedCleanerInvoice["submission"] = null;
    if (submissionRow) {
      // A job billed while unfinished is not covered yet: the rest of its pay
      // is still to be invoiced, so it stays listed as missing until then.
      const coveredIds = priorJobPayments(submissionRows.map(row => row.lineData)).fullyInvoiced;
      const missingJobs = rows.filter(row => !coveredIds.has(row.jobId))
        .map(row => ({ jobId: row.jobId, jobName: row.jobName, date: row.date, amount: row.amount }));
      submission = {
        id: submissionRow.id,
        status: submissionRows.length > 1 ? `MULTIPLE (${submissionRows.length})` : submissionRow.status,
        submittedTotal: submissionRows.reduce((sum, row) => sum + row.totalAmount, 0),
        submittedJobCount: coveredIds.size,
        submittedAt: submissionRow.createdAt.toISOString(),
        // Current unpaid forecast is not a like-for-like historical snapshot.
        variance: null,
        missingJobs,
      };
    }

    results.push({
      cleanerId: cleaner.id,
      cleanerName: cleaner.name ?? data.cleanerName,
      cleanerEmail: cleaner.email,
      role: cleaner.role,
      employmentType: cleaner.employmentType ?? null,
      expectedTotal: Number(data.estimatedPay.toFixed(2)),
      expectedHours: Number(data.hours.toFixed(2)),
      jobCount: data.rows.length,
      overriddenCount: data.rows.filter((r) => r.isHoursOverridden).length,
      approvedExtraTotal: Number(
        (
          data.rows.reduce((sum, r) => sum + (r.approvedExtraAmount ?? 0), 0) + data.extraLineTotal
        ).toFixed(2),
      ),
      pendingCount: data.pendingAdjustmentCount,
      pendingAmount: Number(data.pendingAdjustmentAmount.toFixed(2)),
      rateMissingCount: data.rows.filter((r) => r.rateMissing).length,
      expenseTotal: Number(data.expenseTotal.toFixed(2)),
      shoppingTimeTotal: Number(data.shoppingTimeTotal.toFixed(2)),
      qaInspectionTotal: Number(data.qaInspectionTotal.toFixed(2)),
      qaInspectionCount: data.qaInspectionRows.length,
      rows,
      submission,
    });
  }

  // expectedTotal already includes expenses + shopping time (it's the cleaner's
  // full estimatedPay), so summing those again here double-counted the payday
  // figure by (expenses + shopping time) per cleaner.
  const grandExpectedTotal = Number(
    results.reduce((sum, c) => sum + c.expectedTotal, 0).toFixed(2),
  );
  const grandPendingAmount = Number(results.reduce((sum, c) => sum + c.pendingAmount, 0).toFixed(2));

  // Derive the resolved window from any computed cleaner (falls back to inputs).
  const start = opts.startDate ?? fmtDate(new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const end = opts.endDate ?? fmtDate(new Date());

  return {
    start,
    end,
    grandExpectedTotal,
    grandPendingAmount,
    cleaners: results,
  };
}

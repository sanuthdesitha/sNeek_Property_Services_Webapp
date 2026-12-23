import { JobStatus, PayAdjustmentStatus, Prisma, QaAssignmentStatus } from "@prisma/client";
import { db } from "@/lib/db";
import { getAppSettings } from "@/lib/settings";
import { parseJobInternalNotes } from "@/lib/jobs/meta";
import { computeCleanerPay } from "@/lib/finance/job-money";
import {
  adjustmentSignedAmount,
  partitionAdjustmentsForInvoice,
  adjustmentUnsettledWhere,
} from "@/lib/finance/pay-adjustments";
import { deriveAdjustmentOrigin } from "@/lib/finance/job-pay-summary";
import {
  cleanerExtraDetail,
  cleanerExtraText,
  invoiceMoney,
  relatedJobText,
  type CleanerExtraDetail,
} from "@/lib/pay-adjustments/invoice-text";
import { qaAssignmentPayeeWhere } from "@/lib/qa/ownership";
import {
  computeQaAssignmentPay,
  isQaAssignmentAvailableForSettlement,
  qaAssignmentSettlementAmount,
  sumQaPay,
} from "@/lib/finance/qa-pay";
import {
  listCleanerApprovedShoppingTimeRuns,
  listCleanerReimbursableShoppingRuns,
} from "@/lib/inventory/shopping-runs";
import {
  shoppingExpenseSettlementAmount,
  shoppingTimeSettlementAmount,
  sumShoppingPay,
} from "@/lib/finance/shopping-settlement";
import { sydneyDayStart, sydneyDayEndInclusive } from "@/lib/time/sydney-range";
import { invoicePayeeKind } from "@/lib/invoicing/payee-kind";
import {
  sydneyDayKey,
  transportAllowanceDescription,
  transportAllowanceLines,
  transportAllowanceTotal,
} from "@/lib/finance/qa-transport";
import { loadPayRateBook } from "@/lib/accounts/pay-rate";
import {
  FINISHED_JOB_STATUSES,
  PAUSED_JOB_STATUSES,
  STARTED_JOB_STATUSES,
  baseStillOwed,
  invoiceJobNote,
  invoiceWorkState,
  priorJobPayments,
  unfinishedPaidHours,
  officePayRule,
  pausedJobAmount,
  type OfficePayRule,
  type InvoiceWorkState,
  type PartJobRecord,
} from "@/lib/cleaner/invoice-started-jobs";

interface InvoiceOptions {
  userId: string;
  startDate?: string;
  endDate?: string;
  showSpentHours?: boolean;
  /**
   * When false, the rendered PDF hides ALL hours: the Paid Hours summary tile,
   * the Paid Hours table column, the Hours Spent column, and the Hours Changed
   * column. This is the figure cleaners forward to accounts, so hiding hours must
   * be total — no hour value may leak through any column. Defaults to true (hours
   * shown). Data/on-screen editing views are unaffected; this only gates the PDF.
   */
  showHours?: boolean;
  jobComments?: Record<string, string>;
  jobHourOverrides?: Record<string, number>;
  /**
   * When true, exclude jobs already attached to a payroll run (Job.payrollRunId
   * set). This is the same idempotency guard the primary payroll engine uses
   * (getPayrollSummary({ excludePaidJobs: true })) and prevents a job's pay being
   * counted by more than one run. Off by default so cleaner-facing invoices keep
   * showing every job in the period, paid or not.
   */
  excludePaidJobs?: boolean;
  /**
   * When recomputing the lines of an existing pay run, pass that run's id here so
   * rows already stamped with THIS run are still included (only rows paid by a
   * DIFFERENT run are excluded). Only meaningful together with excludePaidJobs.
   *
   * This covers ALL THREE settlement streams, not just jobs: jobs
   * (Job.payrollRunId), pay adjustments and QA inspections
   * (`includedInPayrollRunId` on each). It is the payroll-run mirror of
   * `includeInvoiceId` and maps straight onto the `includePayrollRunId` option of
   * `isAdjustmentAvailableForInvoice` / `isQaAssignmentAvailableForSettlement`.
   * Without the adjustment/QA half, a pay run that refreshed itself dropped its
   * own adjustments and inspections as "already paid by someone else" and then
   * released them — silently changing what it was about to pay.
   */
  includePaidRunId?: string;
  /**
   * When true, exclude jobs the cleaner has ALREADY submitted on a prior invoice
   * (tracked via CleanerInvoiceSubmission.lineData.jobIds). Keeps a job from being
   * invoiced twice and stops it reappearing on the cleaner's invoice screen once
   * submitted. Used by the cleaner-facing preview/download/send.
   */
  excludeInvoicedJobs?: boolean;
  /**
   * Cleaner-facing preview, download and send only (owner request 2026-12-20):
   * also offer jobs that are started but not finished, at the time recorded so
   * far (lib/cleaner/invoice-started-jobs.ts). Paused jobs are listed in
   * `pausedJobs` and go on the invoice only when named in
   * `includedPausedJobIds`. Off everywhere else, so pay runs and office
   * screens keep counting finished work only.
   */
  includeStartedJobs?: boolean;
  /** Paused jobs the cleaner chose to add to this invoice. */
  includedPausedJobIds?: string[];
  /**
   * The payee's own amount for a paused job they added (2026-12-23), base pay
   * only. Absent: the office's figure. Above the office's figure, zero or not
   * a number: refused with a message naming the job.
   */
  pausedJobAmounts?: Record<string, number>;
  /**
   * Job ids the cleaner has removed from THIS invoice (transient — they stay
   * available for a future invoice). Also excludes matching expense/shopping runs
   * via excludedRunIds.
   */
  excludedJobIds?: string[];
  /** Shopping-run ids the cleaner removed from this invoice. */
  excludedRunIds?: string[];
  /**
   * Approved pay-adjustment ids removed from THIS invoice. Like the job and run
   * excludes these are transient: the row is never stamped, so it stays owed and
   * lands on the next invoice instead of being silently written off.
   *
   * Applied AFTER the partition so it also subtracts from `perJobTotals` —
   * excluding a job-linked adjustment has to remove its money from that job's
   * line, not just from the carry-over list, or the total keeps money the
   * payee explicitly took off the invoice.
   */
  excludedAdjustmentIds?: string[];
  /**
   * When re-rendering an EXISTING CleanerInvoiceSubmission, pass its id so the
   * adjustments it already settled stay visible on it (mirrors includePaidRunId
   * for payroll runs). Without it, a previously-stamped adjustment is treated as
   * spent and disappears from its own invoice.
   */
  includeInvoiceId?: string;
}

export interface CleanerInvoiceData {
  cleanerName: string;
  cleanerEmail: string;
  /**
   * The payee's role. This rail serves CLEANERs and QA_INSPECTORs (an inspector
   * self-invoices for inspections and adjustments with no cleans at all), so
   * anything user-facing derived from the invoice — PDF filename, email subject
   * — reads off this rather than assuming "cleaner".
   */
  payeeRole?: string;
  cleanerPhone?: string;
  cleanerAddress?: string;
  cleanerAbn?: string;
  cleanerBankName?: string;
  cleanerBankBsb?: string;
  cleanerBankAccountNumber?: string;
  cleanerBankAccountName?: string;
  start: Date;
  end: Date;
  hours: number;
  estimatedPay: number;
  showSpentHours: boolean;
  /** When false the PDF omits every hours column/tile. Defaults to true. */
  showHours: boolean;
  /**
   * DETECTION ONLY — these jobs are NOT billed and this field changes no
   * amount. A job whose completedAt landed OUTSIDE the period while its
   * scheduledDate is INSIDE matches neither branch of the date window above
   * (the evening clean submitted after midnight Sydney is the classic case)
   * and silently vanishes from the invoice. Until the period rule itself is
   * decided (it decides what people are PAID, so it needs the owner's call),
   * the payee and admin at least get told instead of the job disappearing.
   */
  gapJobs?: Array<{
    jobId: string;
    jobNumber: string | null;
    property: string;
    scheduledDate: string;
    completedAt: string;
  }>;
  rows: Array<{
    jobId: string;
    jobNumber?: string | null;
    date: string;
    jobName: string;
    property: string;
    jobType: string;
    split: number;
    payBasis: "ALLOCATED" | "TIMER";
    /**
     * "CUSTOM" when a fixed payout was set for this cleaner on this job (or the
     * job is a rework paid at QA's amount) — the hours × rate line is then a
     * fiction, because the amount does not derive from either number.
     */
    paySource: "CUSTOM" | "JOBTYPE_RATE";
    rate: number | null;
    rateMissing: boolean;
    hours: number;
    originalHours: number;
    isHoursOverridden: boolean;
    hoursChangeNote?: string;
    spentHours: number | null;
    baseAmount: number;
    approvedExtraAmount: number;
    transportAllowance: number;
    amount: number;
    extraRequestNote?: string;
    /**
     * Each approved SERVICE extra folded into this line (2026-11-18): what it
     * was, how it was worked out and the payee's note. `amount` above is the
     * combined total; `baseAmount` + these amounts + transport equal it to the
     * cent. Absent on snapshots written before this existed.
     */
    extraDetails?: CleanerExtraDetail[];
    comment?: string;
    /** "STARTED" or "PAUSED" when the job was not finished when this was built. */
    workState?: InvoiceWorkState;
    /** Time on the timer so far, for an unfinished job. */
    recordedHours?: number;
    /** Base pay earlier invoices already paid for this job while it was unfinished. */
    alreadyPaidBase?: number;
    /** A paused job: how the office set the job to be paid. */
    officePayRule?: OfficePayRule;
    /**
     * A paused job whose amount the payee changed: the office's figure for
     * the same work. Absent when the line pays the office's figure.
     */
    officeBaseAmount?: number;
  }>;
  /**
   * Paused jobs in the period that are NOT on this invoice. The cleaner is
   * shown these and chooses which to add. Detection only: no amount here is in
   * any total.
   */
  pausedJobs?: Array<{
    jobId: string;
    jobNumber: string | null;
    date: string;
    property: string;
    jobType: string;
    recordedHours: number;
    amount: number;
    /** How the office set the job to be paid; `amount` follows it. */
    officePayRule?: OfficePayRule;
  }>;
  /** Job lines by group (finished, started, paused and added), with what is left off. */
  workSummary?: {
    finished: { count: number; amount: number };
    started: { count: number; amount: number };
    pausedAdded: { count: number; amount: number };
    pausedNotAdded: number;
  };
  /** Unfinished jobs on this invoice: what the send route stores as `partJobs`. */
  partJobs?: Record<string, PartJobRecord>;
  expenseRows: Array<{
    runId: string;
    date: string;
    runName: string;
    properties: string;
    amount: number;
    paymentMethod: string;
    note?: string;
  }>;
  expenseTotal: number;
  shoppingTimeRows: Array<{
    runId: string;
    date: string;
    runName: string;
    properties: string;
    minutes: number;
    hourlyRate: number;
    amount: number;
    note?: string;
  }>;
  shoppingTimeTotal: number;
  /**
   * Approved extra payments NOT tied to a specific job — they appear as their
   * own invoice lines with the cleaner's description (e.g. a one-off bonus or a
   * property-level allowance) instead of being folded into a job's clean price.
   */
  extraLineRows: Array<{
    id: string;
    date: string;
    description: string;
    amount: number;
    /** Where the adjustment came from — AUTOMATIC (system-generated) or MANUAL. */
    origin: "AUTOMATIC" | "MANUAL";
    /** Display label, e.g. "Automatic — rework deduction" / "Manual". */
    originLabel: string;
    /** The job the adjustment is linked to, when any (not on this invoice). */
    jobId: string | null;
    /** Free-text reason (the payee's note), when any. */
    reason: string | null;
    /** SERVICE | PARKING | REIMBURSEMENT — what kind of money this is. */
    category: string;
    /** False for money the payee spent and is getting back (not income). */
    taxable: boolean;
    /** "for Bondi Apartment, 12/11/2026 (job J-1042)" when linked to a job. */
    relatedJob?: string | null;
  }>;
  extraLineTotal: number;
  /**
   * The invoice split into money EARNED and money REFUNDED. A reimbursement is
   * not income — printing a $12 parking ticket inside the services total says
   * the payee earned it, which is wrong on the document a tax return is built
   * from. No GST maths is applied either way; this is presentation of a real
   * distinction, not a tax calculation (owner decision, 2026-08).
   */
  taxableTotal: number;
  nonTaxableTotal: number;
  /**
   * COMPLETED QA inspections this invoice bills. A QA inspector holds no cleaner
   * assignments, so these never arrive via `rows` — they are their own settlement
   * stream on the same rail (see the QA block in getCleanerInvoiceData).
   */
  qaInspectionRows: Array<{
    assignmentId: string;
    jobId: string | null;
    jobNumber: string | null;
    date: string;
    property: string;
    /** Resolved pay mode: FIXED or HOURLY (a NONE/$0 inspection is not billed). */
    mode: string;
    /** How the hours were derived (ALLOCATED / ACTUAL / DEFAULT_HOURS / NONE). */
    basis: string;
    hours: number;
    rate: number;
    rateMissing: boolean;
    note?: string;
    amount: number;
  }>;
  qaInspectionTotal: number;
  transportAllowanceRows: Array<{ day: string; description: string; amount: number }>;
  transportAllowanceTotal: number;
  claimableAllowanceDays: string[];
  /**
   * Ids of every QaAssignment this invoice settles. The send route stamps these
   * with includedInCleanerInvoiceId + freezes paySettledAmount so neither the
   * next invoice nor a payroll run can pay them again.
   */
  includedQaAssignmentIds: string[];
  /**
   * Ids of every CleanerPayAdjustment this invoice settles (both the ones
   * folded into a job line and the standalone carry-over lines). The send route
   * stamps these with includedInCleanerInvoiceId so the NEXT invoice cannot
   * bill them again.
   */
  includedAdjustmentIds: string[];
  claimVersions?: { jobs: Record<string, string | undefined>; adjustments: Record<string, string | undefined>; qa: Record<string, string | undefined>; shopping: Record<string, string | undefined> };
  pendingAdjustmentCount: number;
  pendingAdjustmentAmount: number;
  companyName: string;
  logoUrl?: string;
}

function resolveDateRange(startDate?: string, endDate?: string) {
  const now = new Date();
  // Use Sydney calendar boundaries so the cleaner-invoice / expected-invoice
  // window matches the payroll engine + finance summary (which use
  // sydneyDayStart/sydneyDayEndInclusive). Hardcoded UTC `Z` boundaries shifted
  // the window ~10-14h, bucketing edge-of-period jobs differently between the
  // invoice and what payroll actually paid.
  const start = startDate
    ? sydneyDayStart(startDate)
    : new Date(now.getFullYear(), now.getMonth(), 1);
  const end = endDate ? sydneyDayEndInclusive(endDate) : now;
  return { start, end };
}

export async function getCleanerInvoiceData(options: InvoiceOptions): Promise<CleanerInvoiceData> {
  const { start, end } = resolveDateRange(options.startDate, options.endDate);
  const showSpentHours = options.showSpentHours === true;
  const showHours = options.showHours !== false;
  const [user, settings] = await Promise.all([
    db.user.findUnique({
      where: { id: options.userId },
      select: {
        name: true,
        email: true,
        phone: true,
        address: true,
        suburb: true,
        state: true,
        postcode: true,
        abn: true,
        role: true,
        hourlyRate: true,
        bankBsb: true,
        bankAccountNumber: true,
        bankAccountName: true,
      },
    }),
    getAppSettings(),
  ]);

  if (!user?.email) {
    throw new Error("Payee account not found.");
  }

  // Jobs the cleaner has already put on a submitted invoice — never show again.
  // A job an earlier invoice billed while it was unfinished is NOT in this
  // list: it comes back once, for the rest of its pay (partPaidBase).
  const alreadyInvoicedJobIds: string[] = [];
  let partPaidBase = new Map<string, number>();
  if (options.excludeInvoicedJobs) {
    const priorSubmissions = await db.cleanerInvoiceSubmission.findMany({
      where: { cleanerId: options.userId, status: { notIn: ["VOID", "CHANGES_REQUESTED"] } },
      select: { lineData: true },
    });
    const prior = priorJobPayments(priorSubmissions.map((sub) => sub.lineData));
    alreadyInvoicedJobIds.push(...Array.from(prior.fullyInvoiced));
    partPaidBase = prior.partPaidBase;
  }
  const includeStarted = options.includeStartedJobs === true;
  const chosenPausedIds = new Set(includeStarted ? options.includedPausedJobIds ?? [] : []);
  const payableStatuses: JobStatus[] = includeStarted
    ? [...FINISHED_JOB_STATUSES, ...STARTED_JOB_STATUSES, ...PAUSED_JOB_STATUSES]
    : FINISHED_JOB_STATUSES;
  const excludedJobIds = Array.from(
    new Set([...(options.excludedJobIds ?? []), ...alreadyInvoicedJobIds]),
  );

  const jobWhere: Prisma.JobWhereInput = {
    // Bucket by completion date when set (next-day/custom), else scheduled date.
    OR: [
      { completedAt: { gte: start, lte: end } },
      { completedAt: null, scheduledDate: { gte: start, lte: end } },
    ],
    // Paused jobs are fetched too when started work is offered, so the popup
    // can list them; only the ones the cleaner chose become invoice lines.
    status: { in: payableStatuses },
    // Only jobs this cleaner is CURRENTLY assigned to (removedAt: null). Without
    // this, a job reassigned away from the cleaner (their assignment removed and
    // given to someone else) still matched via the stale assignment row, so the
    // cleaner kept invoicing another cleaner's job → duplicate payments. Matches
    // the canonical `removedAt: null` filter used by payroll/finance.
    assignments: { some: { userId: options.userId, removedAt: null } },
    ...(excludedJobIds.length > 0 ? { id: { notIn: excludedJobIds } } : {}),
  };
  if (options.excludePaidJobs) {
    // Combined with AND so it coexists with the date OR above. A job counts only
    // if it isn't already attached to another payroll run; when recomputing an
    // existing run we still include that run's own previously-stamped jobs.
    jobWhere.AND = [
      options.includePaidRunId
        ? { OR: [{ payrollRunId: null }, { payrollRunId: options.includePaidRunId }] }
        : { payrollRunId: null },
    ];
  }

  const payableJobs = await db.job.findMany({
    where: jobWhere,
    include: {
      property: { select: { name: true } },
      assignments: {
        select: { userId: true, payRate: true, removedAt: true },
      },
    },
    orderBy: { scheduledDate: "asc" },
  });

  // The fail-safe for the known window gap (see gapJobs on the interface).
  // Same status, assignment and exclusion filters as the payable query — only
  // the date arm differs: scheduled INSIDE, completed OUTSIDE. Never throws;
  // a broken detector must not block an invoice.
  const gapJobRows = await db.job
    .findMany({
      where: {
        scheduledDate: { gte: start, lte: end },
        completedAt: { not: null },
        NOT: { completedAt: { gte: start, lte: end } },
        status: {
          in: [JobStatus.SUBMITTED, JobStatus.QA_REVIEW, JobStatus.COMPLETED, JobStatus.INVOICED],
        },
        assignments: { some: { userId: options.userId, removedAt: null } },
        ...(excludedJobIds.length > 0 ? { id: { notIn: excludedJobIds } } : {}),
        ...(options.excludePaidJobs
          ? options.includePaidRunId
            ? { OR: [{ payrollRunId: null }, { payrollRunId: options.includePaidRunId }] }
            : { payrollRunId: null }
          : {}),
      },
      select: {
        id: true,
        jobNumber: true,
        scheduledDate: true,
        completedAt: true,
        property: { select: { name: true } },
      },
      orderBy: { scheduledDate: "asc" },
      take: 50,
    })
    .catch(() => []);

  // Which fetched jobs become lines. A paused job the cleaner did not add, a
  // started job with a fixed payout and an unfinished rework are not on this
  // invoice, so their extras must not fold into it either (they would be
  // marked settled without being paid). A paused job with a fixed payout is
  // paid that payout when the cleaner adds it (owner request 2026-12-23).
  const fixedPayoutFor = (job: (typeof payableJobs)[number]): number | undefined => {
    if (job.isRework) {
      return typeof job.reworkPayAmount === "number" && Number.isFinite(job.reworkPayAmount) ? job.reworkPayAmount : 0;
    }
    return parseJobInternalNotes(job.internalNotes).cleanerPayouts?.[options.userId];
  };
  const unfinishedJobOffered = (job: (typeof payableJobs)[number], state: InvoiceWorkState): boolean => {
    if (job.isRework) return false;
    return state === "PAUSED" || typeof fixedPayoutFor(job) !== "number";
  };
  const isLineJob = (job: (typeof payableJobs)[number]): boolean => {
    // Only a job known to be started or paused is treated as unfinished: the
    // query above already limits the statuses, so anything else is finished.
    const state = invoiceWorkState(job.status) ?? "FINISHED";
    if (state === "FINISHED") return true;
    if (!unfinishedJobOffered(job, state)) return false;
    return state === "STARTED" || (state === "PAUSED" && chosenPausedIds.has(job.id));
  };
  const lineJobIds = new Set(payableJobs.filter(isLineJob).map((job) => job.id));
  const jobIds = Array.from(lineJobIds);
  const timedJobIds = payableJobs.map((job) => job.id);

  // EVERY approved, not-yet-settled adjustment for this cleaner — NOT just the
  // ones whose job happens to be on this invoice.
  //
  // The old query was `jobId: { in: jobIds }`, and jobIds came from jobs the
  // cleaner is CURRENTLY ASSIGNED to inside the period. That meant an approved
  // adjustment vanished whenever its job wasn't on the invoice — most visibly
  // the QA-inspector credit (lib/qa/rework-transfers.ts and the
  // QA_RECTIFICATION_PAY row in app/api/admin/qa/issues/[id]/route.ts are
  // written against the CLEANER's job, which the QA was never assigned to), and
  // any adjustment approved after its job's period had already been invoiced.
  // Approving it changed nothing the payee was ever paid.
  //
  // Selection is now purely "APPROVED and neither settlement stamp set"
  // (lib/finance/pay-adjustments.ts). Rows with a job on this invoice fold into
  // that job's line as before; everything else becomes its own carry-over line
  // so it reaches the NEXT invoice exactly once.
  const settleableAdjustments = await db.cleanerPayAdjustment.findMany({
    where: {
      cleanerId: options.userId,
      status: PayAdjustmentStatus.APPROVED,
      // THE settlement predicate (lib/finance/pay-adjustments.ts): neither
      // stamp set — except by this very run/invoice recomputing itself — and
      // never paid outside the system.
      ...adjustmentUnsettledWhere({
        includePayrollRunId: options.includePaidRunId ?? null,
        includeInvoiceId: options.includeInvoiceId ?? null,
      }),
    },
    select: {
      id: true,
      updatedAt: true,
      jobId: true,
      title: true,
      status: true,
      approvedAmount: true,
      requestedAmount: true,
      includedInPayrollRunId: true,
      includedInCleanerInvoiceId: true,
      paidOutsideAt: true,
      cleanerNote: true,
      requestedAt: true,
      reviewedAt: true,
      // What the extra was, for the folded job line's description and for a
      // money-back line that has to say which job it relates to.
      type: true,
      requestedHours: true,
      requestedRate: true,
      job: { select: { scheduledDate: true, jobNumber: true, property: { select: { name: true } } } },
      // Provenance, so the invoice line can say WHERE the money came from
      // ("Automatic — rework deduction" vs "Manual") — pay-transparency wave.
      source: true,
      sourceKey: true,
      // Income vs money-back. A parking fee or a receipt reimbursement is the
      // payee being put back where they started, not paid — so the invoice
      // prints it under its own heading with its own total (2026-08).
      category: true,
      taxable: true,
    },
    orderBy: { requestedAt: "asc" },
  });

  // ── QA inspections ────────────────────────────────────────────────────
  //
  // The SECOND settlement stream on this rail. A QA inspector is paid for the
  // inspection itself (lib/finance/qa-pay.ts) and holds NO cleaner assignment,
  // so nothing they did would ever reach `payableJobs` — an inspections-only
  // payee's invoice would come out empty and the money would silently never be
  // billed. This is the invoice mirror of the `extraPayees` fix in
  // lib/finance/payroll.ts.
  //
  // PERIOD vs STAMP — deliberately the same decision the adjustment rail and the
  // committable payroll run already made: the *stamp* is what prevents double
  // payment, never the date window. So there is NO lower bound: an inspection
  // completed before a period closed but settled late is still billed, exactly
  // once, on whichever invoice picks it up next. The upper bound (completedAt <=
  // end) is kept only so an inspection completed AFTER the invoiced period isn't
  // dragged into an earlier-dated invoice — it will be on the next one. A
  // COMPLETED row with a null completedAt (data anomaly) is included rather than
  // dropped: it is work that was done and is owed.
  const qaAssignmentRows = await db.qaAssignment.findMany({
    where: {
      // PAYEE, not assignee — an inspection this inspector picked up themselves
      // has a null `assignedToId`, and keying on the assignee alone made every
      // self-serve inspection permanently un-invoiceable. lib/qa/ownership.ts.
      ...qaAssignmentPayeeWhere(options.userId),
      status: QaAssignmentStatus.COMPLETED,
      // Never touch an inspection a payroll run already paid — the cross-rail
      // half of the double-pay guard. The ONE exception is a pay run recomputing
      // ITSELF (includePaidRunId), handled in the AND block below so this run
      // re-evaluates its own inspections instead of dropping them.
      ...(options.includePaidRunId ? {} : { includedInPayrollRunId: null }),
      AND: [
        { OR: [{ completedAt: { lte: end } }, { completedAt: null }] },
        options.includeInvoiceId
          ? {
              OR: [
                { includedInCleanerInvoiceId: null },
                { includedInCleanerInvoiceId: options.includeInvoiceId },
              ],
            }
          : { includedInCleanerInvoiceId: null },
        ...(options.includePaidRunId
          ? [
              {
                OR: [
                  { includedInPayrollRunId: null },
                  { includedInPayrollRunId: options.includePaidRunId },
                ],
              },
            ]
          : []),
      ],
    },
    select: {
      id: true,
      updatedAt: true,
      status: true,
      completedAt: true,
      onSiteMinutes: true,
      payMode: true,
      payAmount: true,
      payHourlyRate: true,
      payHoursAllocated: true,
      payNote: true,
      paySettledAmount: true,
      includedInPayrollRunId: true,
      includedInCleanerInvoiceId: true,
      job: {
        select: { id: true, jobNumber: true, scheduledDate: true, property: { select: { name: true } } },
      },
    },
    orderBy: [{ completedAt: "asc" }],
  });
  // The payee's default rate in force on each job's day (effective-dated history).
  const rateBook = await loadPayRateBook([options.userId]);

  const qaInspectionRows = qaAssignmentRows
    // THE selector — re-applied in memory so the rule lives in one pure place
    // even if the query above ever drifts. It checks BOTH stamps.
    .filter((row) =>
      isQaAssignmentAvailableForSettlement(row, {
        includeInvoiceId: options.includeInvoiceId ?? null,
        // A pay run recomputing itself must still see its own inspections.
        includePayrollRunId: options.includePaidRunId ?? null,
      })
    )
    .map((row) => {
      const pay = computeQaAssignmentPay({
        assignment: row,
        inspector: { hourlyRate: rateBook.rateFor(options.userId, row.job?.scheduledDate ?? row.completedAt, user.hourlyRate) },
        settings: settings.qaPay,
      });
      return {
        assignmentId: row.id,
        jobId: row.job?.id ?? null,
        jobNumber: row.job?.jobNumber ?? null,
        date: row.completedAt
          ? new Date(row.completedAt).toLocaleDateString("en-AU", {
              timeZone: "Australia/Sydney",
            })
          : "-",
        property: row.job?.property?.name ?? "Inspection",
        mode: pay.mode,
        basis: pay.basis,
        hours: pay.hours,
        rate: pay.rate,
        rateMissing: pay.rateMissing,
        note: row.payNote ?? undefined,
        // A frozen paySettledAmount always wins over a recomputation, so
        // re-rendering an existing invoice shows exactly what it billed.
        amount: qaAssignmentSettlementAmount(row, pay.amount),
      };
    })
    // A $0 inspection (mode NONE, or nothing configured) is not a payable line —
    // same rule as the payroll rail. It stays unstamped and therefore selectable
    // if it is later given a real amount.
    .filter((row) => row.amount > 0);
  const qaInspectionTotal = sumQaPay(qaInspectionRows);

  // TRAVEL, PAID ONCE PER DAY WORKED. Four properties on a Tuesday is one
  // journey, so the allowance follows the DAY rather than the inspection.
  //
  // Days already claimed on an earlier invoice are excluded HERE rather than
  // left to fail the unique constraint at send time — the invoice a payee
  // previews has to be the invoice they are paid. The claim itself is written
  // by the send route; this only proposes it.
  const claimedAllowanceDays =
    settings.qaPay.transportAllowancePerDay > 0 && qaInspectionRows.length > 0
      ? (
          await db.qaDayAllowance.findMany({
            where: {
              inspectorId: options.userId,
              OR: [{ includedInPayrollRunId: { not: null } }, { includedInCleanerInvoiceId: { not: null } }],
              // A row belonging to THIS invoice is not "already claimed" — a
              // payee reopening their own draft must still see their travel.
              ...(options.includeInvoiceId
                ? {
                    NOT: { includedInCleanerInvoiceId: options.includeInvoiceId },
                  }
                : {}),
            },
            select: { day: true },
          })
        ).map((row) => sydneyDayKey(row.day))
      : [];

  const transportAllowanceRows = transportAllowanceLines({
    inspectionInstants: qaAssignmentRows
      .filter((row) => qaInspectionRows.some((kept) => kept.assignmentId === row.id))
      .map((row) => row.completedAt),
    amountPerDay: settings.qaPay.transportAllowancePerDay,
    alreadyClaimedDays: claimedAllowanceDays,
  }).map((line) => ({
    day: line.day,
    description: transportAllowanceDescription(line.day),
    amount: line.amount,
  }));
  const transportAllowanceTotalAmount = transportAllowanceTotal(transportAllowanceRows);

  // Removed adjustments are dropped BEFORE the partition rather than filtered
  // out of its results. That single placement is what keeps three things in
  // agreement: the carry-over lines, `perJobTotals` (so an excluded job-linked
  // row also leaves that job's line), and `includedAdjustmentIds` — an excluded
  // row must not be stamped as settled, or it would vanish from every future
  // invoice while never having been paid.
  const excludedAdjustmentSet = new Set(options.excludedAdjustmentIds ?? []);
  const selectableAdjustments = excludedAdjustmentSet.size
    ? settleableAdjustments.filter((row) => !excludedAdjustmentSet.has(row.id))
    : settleableAdjustments;

  const adjustmentSplit = partitionAdjustmentsForInvoice(selectableAdjustments, {
    jobIdsOnInvoice: jobIds,
    includeInvoiceId: options.includeInvoiceId ?? null,
    // A pay run recomputing itself must still see its own adjustments.
    includePayrollRunId: options.includePaidRunId ?? null,
  });
  const approvedAdjustments = adjustmentSplit.perJobRows;
  const pendingAdjustments = await db.cleanerPayAdjustment.findMany({
    where: {
      cleanerId: options.userId,
      status: PayAdjustmentStatus.PENDING,
      OR: [
        {
          // Job-linked: match the same window used for payable jobs.
          job: {
            OR: [
              { completedAt: { gte: start, lte: end } },
              { completedAt: null, scheduledDate: { gte: start, lte: end } },
            ],
          },
        },
        // Unlinked (no job): fall back to the request date being in the window.
        { jobId: null, requestedAt: { gte: start, lte: end } },
      ],
    },
    select: {
      requestedAmount: true,
    },
  });

  // Approved adjustments with no line to fold into: unlinked extras AND
  // job-linked ones whose job isn't on this invoice (QA credits, late
  // approvals). They become their own lines, carried into whichever invoice is
  // generated next, and are settled exactly once by the inclusion stamp.
  // No date window: an adjustment approved after its period closed is still
  // owed, and dropping it for being "out of period" is how money went missing.
  const unlinkedApprovedAdjustments = adjustmentSplit.carryOverRows;

  const extrasByJob = adjustmentSplit.perJobTotals;
  const extraNotesByJob = new Map<string, string[]>();
  // The details printed under each job line. Built from the SAME rows the
  // partition folded (so the parts always add up to perJobTotals).
  const extraDetailsByJob = new Map<string, CleanerExtraDetail[]>();
  for (const row of approvedAdjustments) {
    if (!row.jobId) continue;
    const details = extraDetailsByJob.get(row.jobId) ?? [];
    details.push(cleanerExtraDetail(row, adjustmentSignedAmount(row)));
    extraDetailsByJob.set(row.jobId, details);
    const note = row.cleanerNote?.trim();
    if (note) {
      const existing = extraNotesByJob.get(row.jobId) ?? [];
      if (!existing.includes(note)) {
        existing.push(note);
      }
      extraNotesByJob.set(row.jobId, existing);
    }
  }

  const spentByJob = new Map<string, number>();
  if (timedJobIds.length > 0) {
    const logs = await db.timeLog.findMany({
      where: {
        userId: options.userId,
        jobId: { in: timedJobIds },
        // A running segment counts only when started work is offered: an
        // unfinished job is paid for the time on the timer so far.
        ...(includeStarted ? {} : { stoppedAt: { not: null } }),
      },
      select: { jobId: true, durationM: true, startedAt: true, stoppedAt: true },
    });

    const now = Date.now();
    for (const log of logs) {
      const current = spentByJob.get(log.jobId) ?? 0;
      const minutes = log.stoppedAt
        ? log.durationM ?? 0
        : Math.max(0, Math.floor((now - log.startedAt.getTime()) / 60_000));
      spentByJob.set(log.jobId, current + minutes / 60);
    }
  }

  const allJobRows = payableJobs
    .map((job) => {
      const activeAssignments = job.assignments.filter((assignment) => !assignment.removedAt);
      const splitCount = Math.max(1, activeAssignments.length);
      // Only an ACTIVE assignment for this cleaner earns a line. Do not fall back
      // to a removed assignment — a cleaner reassigned off the job must not keep
      // invoicing it (that caused cross-cleaner duplicate pay). The query already
      // filters to active assignments; this is the matching in-memory guard.
      const cleanerAssignment = activeAssignments.find(
        (assignment) => assignment.userId === options.userId
      );

      if (!cleanerAssignment) return null;

      const timerHours = Math.max(0, spentByJob.get(job.id) ?? 0);
      const workState = invoiceWorkState(job.status) ?? "FINISHED";
      const unfinished = workState !== "FINISHED";
      // A started job is paid for the time recorded so far, capped at this
      // cleaner's share of the allocated time. A paused job is paid as the
      // office set the job: its fixed pay, its pay hours, or the clocked time
      // when no pay hours are set (owner request 2026-12-23); the cleaner may
      // lower that amount below. Typed hours apply to neither: the invoice
      // screen sends every line's hours back, which would freeze the time at
      // the first preview while the timer is still running.
      const typedOverride = unfinished ? undefined : options.jobHourOverrides?.[job.id];
      const overrideRaw =
        workState === "STARTED"
          ? unfinishedPaidHours({ recordedHours: timerHours, allocatedHours: job.estimatedHours, split: splitCount })
          : typedOverride;
      const hasOverride =
        overrideRaw != null &&
        Number.isFinite(Number(overrideRaw)) &&
        Number(overrideRaw) >= 0;
      const jobMeta = parseJobInternalNotes(job.internalNotes);
      const approvedExtraAmount = extrasByJob.get(job.id) ?? 0;
      const comment = options.jobComments?.[job.id]?.trim() || "";

      // Rework pay is governed ENTIRELY by the QA decision, never hours×rate.
      // reworkPayAmount is the amount QA set (null when unpaid), so an unpaid
      // rework contributes $0 and a paid one contributes exactly QA's amount.
      // This overrides the cleanerPayouts meta so a missing/legacy meta entry
      // can't leak an unpaid rework back into pay at the hourly rate.
      const effectiveCustomPayout = fixedPayoutFor(job);
      // A fixed payout (or a rework at QA's amount) is one sum for the whole
      // job: a started job with one waits until it is finished, and so does an
      // unfinished rework. A paused job the cleaner adds is paid the payout.
      if (unfinished && !unfinishedJobOffered(job, workState)) return null;
      // Travel is paid once, with the finished job.
      const transportForLine = unfinished ? undefined : jobMeta.transportAllowances?.[options.userId];

      // Canonical cleaner-pay math (single source of truth) — the cleaner invoice
      // and the payroll run / finance summary never disagree on what a job pays.
      // We compute the un-overridden pay first to report originalHours, then the
      // overridden pay for the actual amounts.
      const original = computeCleanerPay(
        { jobType: job.jobType, estimatedHours: job.estimatedHours },
        { payRate: cleanerAssignment.payRate, userHourlyRate: rateBook.rateFor(options.userId, job.scheduledDate, user.hourlyRate) },
        { cleanerJobHourlyRates: settings.cleanerJobHourlyRates },
        {
          cleanerId: options.userId,
          activeAssignmentCount: splitCount,
          timerHours,
          customPayout: effectiveCustomPayout,
          transportAllowance: transportForLine,
          approvedAdjustments: approvedExtraAmount,
        }
      );
      const pay = hasOverride
        ? computeCleanerPay(
            { jobType: job.jobType, estimatedHours: job.estimatedHours },
            { payRate: cleanerAssignment.payRate, userHourlyRate: rateBook.rateFor(options.userId, job.scheduledDate, user.hourlyRate) },
            { cleanerJobHourlyRates: settings.cleanerJobHourlyRates },
            {
              cleanerId: options.userId,
              activeAssignmentCount: splitCount,
              timerHours,
              // MUST be `effectiveCustomPayout`, not the raw meta. This branch
              // re-read `jobMeta.cleanerPayouts` directly, throwing away the
              // rework override computed above — so an admin hours override on
              // a rework job silently reverted it to hourly pay, and an UNPAID
              // rework (reworkPayAmount null → $0) started billing at the
              // hourly rate the moment anyone adjusted the hours.
              customPayout: effectiveCustomPayout,
              transportAllowance: transportForLine,
              approvedAdjustments: approvedExtraAmount,
              hoursOverride: Number(overrideRaw),
            }
          )
        : original;

      // Hours "changed" means the payee typed them; the recorded time of an
      // unfinished job is not a change to highlight.
      const isHoursOverridden =
        typedOverride != null && hasOverride && Math.abs(pay.hours - original.hours) > 0.0001;
      // Earlier invoices may have paid part of this job while it was unfinished.
      const alreadyPaidBase = Math.min(pay.base, partPaidBase.get(job.id) ?? 0);
      const officeBase = baseStillOwed(pay.base, alreadyPaidBase);
      // A paused job the cleaner added may carry their own, lower amount.
      let baseAmount = officeBase;
      let officeBaseAmount: number | undefined;
      if (workState === "PAUSED" && chosenPausedIds.has(job.id)) {
        const checked = pausedJobAmount({
          officeBase,
          requested: options.pausedJobAmounts?.[job.id],
          jobLabel: `${job.property.name} (${new Date(job.scheduledDate).toLocaleDateString("en-AU", { timeZone: "Australia/Sydney" })})`,
        });
        if (!checked.ok) throw new Error(checked.error);
        baseAmount = checked.base;
        if (checked.changed) officeBaseAmount = officeBase;
      }
      const lineAmount = Math.round((pay.total - (pay.base - baseAmount)) * 100) / 100;

      return {
        jobId: job.id,
        jobNumber: job.jobNumber ?? null,
        workState,
        recordedHours: unfinished ? Math.round(timerHours * 100) / 100 : undefined,
        alreadyPaidBase: alreadyPaidBase > 0 ? alreadyPaidBase : undefined,
        officePayRule: workState === "PAUSED" ? officePayRule(pay) : undefined,
        officeBaseAmount,
        // Use the SCHEDULED date (matches the jobs page + the scheduledDate sort
        // order). Using completedAt here caused a job scheduled late one day but
        // completed after the Sydney midnight boundary to display as the next
        // day, misaligning dates against back-to-back rows (e.g. 12th → 13th).
        date: new Date(job.scheduledDate).toLocaleDateString("en-AU", { timeZone: "Australia/Sydney" }),
        jobName: `${job.property.name} - ${job.jobType.replace(/_/g, " ")}`,
        property: job.property.name,
        jobType: job.jobType.replace(/_/g, " "),
        split: pay.split,
        payBasis: pay.payBasis,
        paySource: pay.source,
        // Surface null when the rate is genuinely missing so the UI shows "Not set".
        rate: pay.rateMissing ? null : pay.rate,
        rateMissing: pay.rateMissing,
        hours: pay.hours,
        originalHours: original.hours,
        isHoursOverridden,
        hoursChangeNote: isHoursOverridden
          ? `${original.hours.toFixed(2)} -> ${pay.hours.toFixed(2)}`
          : undefined,
        spentHours: showSpentHours ? timerHours : null,
        baseAmount,
        approvedExtraAmount: pay.adjustments,
        transportAllowance: pay.transportAllowance,
        amount: lineAmount,
        extraRequestNote: (extraNotesByJob.get(job.id) ?? []).join(" | "),
        extraDetails: extraDetailsByJob.get(job.id) ?? [],
        comment,
      };
    })
    .filter((row): row is NonNullable<typeof row> => Boolean(row));

  // Paused jobs the cleaner has not added are listed for the popup and kept
  // off the invoice. Nothing below this line counts them.
  const pausedJobs = allJobRows
    .filter((row) => row.workState === "PAUSED" && !chosenPausedIds.has(row.jobId))
    .map((row) => ({
      jobId: row.jobId,
      jobNumber: row.jobNumber,
      date: row.date,
      property: row.property,
      jobType: row.jobType,
      recordedHours: row.recordedHours ?? 0,
      amount: row.amount,
      officePayRule: row.officePayRule,
    }));
  const rows = allJobRows.filter((row) => lineJobIds.has(row.jobId));
  // Counts and amounts per group, so no screen has to add lines up itself.
  const groupOf = (state: InvoiceWorkState) => {
    const group = rows.filter((row) => row.workState === state);
    return { count: group.length, amount: Number(group.reduce((sum, row) => sum + row.amount, 0).toFixed(2)) };
  };
  const workSummary = {
    finished: groupOf("FINISHED"),
    started: groupOf("STARTED"),
    pausedAdded: groupOf("PAUSED"),
    pausedNotAdded: pausedJobs.length,
  };
  const partJobs: Record<string, PartJobRecord> = {};
  for (const row of rows) {
    if (row.workState === "FINISHED") continue;
    partJobs[row.jobId] = {
      paidBase: row.baseAmount,
      hours: row.hours,
      state: row.workState,
      ...(typeof row.officeBaseAmount === "number" ? { officeBase: row.officeBaseAmount } : {}),
    };
  }

  const excludedRunSet = new Set(options.excludedRunIds ?? []);
  // Shopping is the FOURTH settlement stream and folds into estimatedPay below,
  // so it needs the same double-pay guard as jobs, adjustments and inspections:
  // select only what NEITHER rail has settled, un-excluding rows this very pay
  // run / invoice stamped. Until these options existed the selectors filtered on
  // status + date window alone, and a reimbursement already paid by a payroll run
  // was billed all over again here (and by the next overlapping invoice).
  const shoppingSelection = {
    cleanerId: options.userId,
    start,
    end,
    includePayrollRunId: options.includePaidRunId ?? null,
    includeInvoiceId: options.includeInvoiceId ?? null,
  };
  const shoppingExpenseRuns = (
    await listCleanerReimbursableShoppingRuns(shoppingSelection)
  ).filter((run) => !excludedRunSet.has(run.id));
  const shoppingTimeRuns = (await listCleanerApprovedShoppingTimeRuns(shoppingSelection)).filter(
    (run) => !excludedRunSet.has(run.id)
  );
  const expenseRunVersions = new Map(shoppingExpenseRuns.map((run) => [run.id, run.updatedAt]));
  for (const run of shoppingTimeRuns) {
    if (expenseRunVersions.has(run.id) && expenseRunVersions.get(run.id) !== run.updatedAt) {
      throw new Error("Shopping run changed while preparing this invoice. Refresh and review again.");
    }
  }
  const expenseRows = shoppingExpenseRuns.map((run) => ({
    runId: run.id,
    date: new Date(run.completedAt || run.updatedAt || run.createdAt).toLocaleDateString("en-AU", { timeZone: "Australia/Sydney" }),
    runName: run.name,
    properties: Array.from(new Set(run.rows.map((row) => row.propertyName))).join(", "),
    // The FROZEN figure wins once a rail has settled this run: editing its line
    // costs afterwards must not retro-alter what accounts was billed (exactly
    // the rule qaAssignmentSettlementAmount applies to inspections).
    amount: shoppingExpenseSettlementAmount(
      run.settlement ?? {},
      Number(run.totals.actualTotalCost ?? 0)
    ),
    paymentMethod: run.payment.method.replace(/_/g, " "),
    note: run.reimbursementNote || run.payment.note || undefined,
  }));
  const expenseTotal = sumShoppingPay(expenseRows);
  const shoppingTimeRows = shoppingTimeRuns.map((run) => ({
    runId: run.id,
    date: new Date(run.completedAt || run.updatedAt || run.createdAt).toLocaleDateString("en-AU", { timeZone: "Australia/Sydney" }),
    runName: run.name,
    properties: Array.from(new Set(run.rows.map((row) => row.propertyName))).join(", "),
    minutes: Number(run.shoppingTime.approvedMinutes ?? 0),
    hourlyRate: Number(run.shoppingTime.approvedRate ?? 0),
    amount: shoppingTimeSettlementAmount(
      run.settlement ?? {},
      Number(run.shoppingTime.approvedAmount ?? 0)
    ),
    note: run.shoppingTime.note || undefined,
  }));
  const shoppingTimeTotal = sumShoppingPay(shoppingTimeRows);

  const extraLineRows = unlinkedApprovedAdjustments.map((adj) => {
    // Signed: a carry-over row can be a DEDUCTION (negative) as well as an
    // addition — e.g. a QA rework deduction against a job that has already been
    // invoiced. Both must reach the next invoice with the correct sign.
    const amount = adjustmentSignedAmount(adj);
    const label = adj.title?.trim() || adj.cleanerNote?.trim() || "Extra payment";
    // Provenance for the line (pay transparency): AUTOMATIC vs MANUAL derived
    // from the same (source, sourceKey) conventions as the job pay summary.
    const originInfo = deriveAdjustmentOrigin(adj.source ?? null, adj.sourceKey ?? null);
    return {
      id: adj.id,
      date: new Date(adj.reviewedAt ?? adj.requestedAt).toLocaleDateString("en-AU", {
        timeZone: "Australia/Sydney",
      }),
      description: amount < 0 ? `Deduction — ${label}` : label,
      amount,
      origin: originInfo.origin,
      originLabel: originInfo.label,
      jobId: adj.jobId ?? null,
      reason: adj.cleanerNote?.trim() || null,
      category: adj.category ?? "SERVICE",
      // Rows predating the split have taxable = true by column default, which
      // is the honest answer for them: they were all recorded as work.
      taxable: adj.taxable !== false,
      // A parking fee or receipt stays in its own section but names the job it
      // relates to, so accounts can see what it was for.
      relatedJob: adj.job
        ? relatedJobText({
            propertyName: adj.job.property?.name ?? null,
            date: new Date(adj.job.scheduledDate).toLocaleDateString("en-AU", { timeZone: "Australia/Sydney" }),
            jobNumber: adj.job.jobNumber ?? null,
          })
        : null,
    };
  });
  const extraLineTotal = extraLineRows.reduce((sum, row) => sum + row.amount, 0);

  const hours = rows.reduce((sum, row) => sum + row.hours, 0);
  const estimatedPay =
    rows.reduce((sum, row) => sum + row.amount, 0) +
    extraLineTotal +
    expenseTotal +
    shoppingTimeTotal +
    qaInspectionTotal +
    transportAllowanceTotalAmount;
  // Money back vs money earned. Shopping expense reimbursements are always the
  // former — the payee bought supplies with their own money — so they join the
  // non-taxable side alongside any adjustment flagged that way. Everything else
  // on the invoice is work. The two always sum to estimatedPay.
  const nonTaxableTotal =
    expenseTotal + extraLineRows.filter((row) => !row.taxable).reduce((sum, row) => sum + row.amount, 0);
  const taxableTotal = estimatedPay - nonTaxableTotal;

  const pendingAdjustmentAmount = pendingAdjustments.reduce(
    (sum, row) => sum + Number(row.requestedAmount ?? 0),
    0
  );

  const addressParts = [user.address, user.suburb, user.state, user.postcode]
    .map((part) => (typeof part === "string" ? part.trim() : ""))
    .filter(Boolean);

  return {
    cleanerName: user.name ?? user.email,
    cleanerEmail: user.email,
    // DERIVED FROM THE CONTENTS, not copied from the account. A person who
    // both cleans and inspects produces one invoice holding both kinds of line,
    // and a scalar copied from User.role would describe only half of it — then
    // get frozen into the snapshot at send time and label every Xero line
    // wrongly for good.
    payeeRole: invoicePayeeKind({
      cleaningLineCount: rows.length,
      inspectionLineCount: qaInspectionRows.length,
    }),
    cleanerPhone: user.phone ?? undefined,
    cleanerAddress: addressParts.length ? addressParts.join(", ") : undefined,
    cleanerAbn: user.abn ?? undefined,
    cleanerBankBsb: user.bankBsb ?? undefined,
    cleanerBankAccountNumber: user.bankAccountNumber ?? undefined,
    cleanerBankAccountName: user.bankAccountName ?? undefined,
    start,
    end,
    gapJobs: gapJobRows.map((job) => ({
      jobId: job.id,
      jobNumber: job.jobNumber,
      property: job.property?.name ?? "",
      scheduledDate: job.scheduledDate.toISOString(),
      completedAt: job.completedAt?.toISOString() ?? "",
    })),
    hours,
    estimatedPay,
    showSpentHours,
    showHours,
    rows,
    pausedJobs,
    partJobs,
    workSummary,
    expenseRows,
    expenseTotal,
    shoppingTimeRows,
    shoppingTimeTotal,
    extraLineRows,
    extraLineTotal,
    taxableTotal,
    nonTaxableTotal,
    qaInspectionRows,
    qaInspectionTotal,
    transportAllowanceRows,
    transportAllowanceTotal: transportAllowanceTotalAmount,
    /** The days the send route must claim, so this travel cannot be paid twice. */
    claimableAllowanceDays: transportAllowanceRows.map((row) => row.day),
    includedQaAssignmentIds: qaInspectionRows.map((row) => row.assignmentId),
    claimVersions: {
      jobs: Object.fromEntries(payableJobs.map(row => [row.id, row.updatedAt?.toISOString()])),
      adjustments: Object.fromEntries(settleableAdjustments.map(row => [row.id, row.updatedAt?.toISOString()])),
      qa: Object.fromEntries(qaAssignmentRows.map(row => [row.id, row.updatedAt?.toISOString()])),
      shopping: Object.fromEntries([...shoppingExpenseRuns, ...shoppingTimeRuns].map(row => [row.id, row.updatedAt])),
    },
    includedAdjustmentIds: adjustmentSplit.includedRows
      .map((row) => row.id)
      .filter((id): id is string => typeof id === "string" && id.length > 0),
    pendingAdjustmentCount: pendingAdjustments.length,
    pendingAdjustmentAmount,
    companyName: settings.companyName,
    logoUrl: settings.logoUrl || settings.reportLogoUrl,
  };
}

function formatCurrency(value: number) {
  return `$${value.toFixed(2)}`;
}

export function buildCleanerInvoiceHtml(data: CleanerInvoiceData, issuedNumber?: string | null) {
  // The real number off the CLEANER sequence, once one has been issued.
  //
  // The period-derived reference below is the fallback, and it is only adequate
  // for a preview: it is built purely from the date range, so every payee
  // billing the same fortnight produced the SAME "invoice number" on their PDF.
  // Accounts receiving four documents all headed INV-20260801-20260815 cannot
  // tell them apart, let alone quote one on a payment.
  const invoiceNumber =
    issuedNumber?.trim() ||
    `INV-${data.start.toISOString().slice(0, 10).replace(/-/g, "")}-${data.end
      .toISOString()
      .slice(0, 10)
      .replace(/-/g, "")}`;
  // When hours are hidden, EVERY hours-bearing column disappears — Paid Hours,
  // Hours Spent, and the Hours Changed override note (which prints hour values).
  // This is the amount cleaners send to accounts, so no hour may leak through.
  const showHours = data.showHours !== false;
  const showSpentHours = showHours && data.showSpentHours;
  const includeTransportColumn = data.rows.some((row) => row.transportAllowance > 0);
  const includeHoursChangeColumn = showHours && data.rows.some((row) => row.isHoursOverridden);
  const changedRowsCount = data.rows.filter((row) => row.isHoursOverridden).length;
  const includeCommentColumn = data.rows.some((row) =>
    Boolean((row.comment && row.comment.trim()) || (row.extraRequestNote && row.extraRequestNote.trim()))
  );
  const expenseRowsHtml = data.expenseRows
    .map(
      (row) => `
        <tr>
          <td class="cell">${row.date}</td>
          <td class="cell">${escapeHtml(row.runName)}</td>
          <td class="cell">${escapeHtml(row.properties)}</td>
          <td class="cell">${escapeHtml(row.paymentMethod)}</td>
          <td class="cell right">${formatCurrency(row.amount)}</td>
          <td class="cell">${row.note ? escapeHtml(row.note) : "-"}</td>
        </tr>
      `
    )
    .join("");
  const shoppingTimeRowsHtml = data.shoppingTimeRows
    .map(
      (row) => `
        <tr>
          <td class="cell">${row.date}</td>
          <td class="cell">${escapeHtml(row.runName)}</td>
          <td class="cell">${escapeHtml(row.properties)}</td>
          <td class="cell right">${row.minutes}</td>
          <td class="cell right">${formatCurrency(row.hourlyRate)}</td>
          <td class="cell right">${formatCurrency(row.amount)}</td>
          <td class="cell">${row.note ? escapeHtml(row.note) : "-"}</td>
        </tr>
      `
    )
    .join("");
  // Earned vs refunded. Two tables, two subtotals, no GST maths — the split is
  // presentational, but printing a reimbursement inside the services total
  // states that the payee earned it, and they didn't.
  const serviceExtraRows = data.extraLineRows.filter((row) => row.taxable !== false);
  const reimbursementRows = data.extraLineRows.filter((row) => row.taxable === false);
  const reimbursementTotal = reimbursementRows.reduce((sum, row) => sum + row.amount, 0);
  const renderExtraRows = (rows: typeof data.extraLineRows) =>
    rows
    .map(
      // The origin label ("Automatic — rework deduction" / "Manual") prints
      // under the description so the payee can see WHAT created each line.
      (row) => `
        <tr>
          <td class="cell">${row.date}</td>
          <td class="cell">${escapeHtml(row.description)}${
            row.relatedJob ? `<div style="color:#444;font-size:10px;margin-top:2px;">${escapeHtml(row.relatedJob)}</div>` : ""
          }${
            row.originLabel
              ? `<div style="color:#666;font-size:10px;margin-top:2px;">${escapeHtml(row.originLabel)}${
                  row.reason ? ` — ${escapeHtml(row.reason)}` : ""
                }</div>`
              : ""
          }</td>
          <td class="cell right">${formatCurrency(row.amount)}</td>
        </tr>
      `
    )
      .join("");
  // QA inspection lines. Basis text spells the hourly maths out (rate × hours)
  // so the figure is self-explaining — but hours are money-adjacent detail and
  // must obey showHours exactly like every other hours-bearing cell on this
  // invoice, so the multiplication collapses to the bare rate when hidden.
  const qaInspectionRows = data.qaInspectionRows ?? [];
  const qaInspectionTotal = Number(
    data.qaInspectionTotal ?? qaInspectionRows.reduce((sum, row) => sum + row.amount, 0)
  );
  const qaIncludeNoteColumn = qaInspectionRows.some((row) => Boolean(row.note?.trim()));

  // TRAVEL, ITS OWN SECTION. One line per day worked, each naming the day — a
  // charge that appears only in the total is a charge the payee cannot check,
  // and "why is this $75 more than my inspections add up to" is the message it
  // otherwise produces.
  const travelRows = data.transportAllowanceRows ?? [];
  const travelTotal = Number(
    data.transportAllowanceTotal ?? travelRows.reduce((sum, row) => sum + row.amount, 0)
  );
  const travelRowsHtml = travelRows
    .map(
      (row) => `
        <tr>
          <td class="cell">${escapeHtml(row.day)}</td>
          <td class="cell">${escapeHtml(row.description)}</td>
          <td class="cell right">${formatCurrency(row.amount)}</td>
        </tr>
      `
    )
    .join("");
  const qaInspectionRowsHtml = qaInspectionRows
    .map((row) => {
      const basis =
        row.mode === "HOURLY"
          ? showHours
            ? `Hourly — ${formatCurrency(row.rate)} × ${row.hours.toFixed(2)}h`
            : `Hourly — ${formatCurrency(row.rate)}/hr`
          : "Fixed";
      return `
        <tr>
          <td class="cell">${row.date}</td>
          <td class="cell">${escapeHtml(row.property)}</td>
          <td class="cell">${basis}${row.rateMissing ? " (rate not set)" : ""}</td>
          <td class="cell right">${formatCurrency(row.amount)}</td>
          ${qaIncludeNoteColumn ? `<td class="cell">${row.note?.trim() ? escapeHtml(row.note) : "-"}</td>` : ""}
        </tr>
      `;
    })
    .join("");

  const logoHtml = data.logoUrl
    ? `<img class="logo" src="${escapeHtml(data.logoUrl)}" alt="${escapeHtml(data.companyName)} logo" />`
    : "";

  const cleanerLines = [
    data.cleanerAddress ? `<p>${escapeHtml(data.cleanerAddress)}</p>` : "",
    data.cleanerPhone ? `<p>Mobile: ${escapeHtml(data.cleanerPhone)}</p>` : "",
    `<p>Email: ${escapeHtml(data.cleanerEmail)}</p>`,
    data.cleanerAbn ? `<p>ABN: ${escapeHtml(data.cleanerAbn)}</p>` : "",
  ]
    .filter(Boolean)
    .join("");

  const bankLines = [
    data.cleanerBankAccountName ? `<p>Account name: ${escapeHtml(data.cleanerBankAccountName)}</p>` : "",
    data.cleanerBankBsb ? `<p>BSB: ${escapeHtml(data.cleanerBankBsb)}</p>` : "",
    data.cleanerBankAccountNumber ? `<p>Account number: ${escapeHtml(data.cleanerBankAccountNumber)}</p>` : "",
  ]
    .filter(Boolean)
    .join("");

  const partiesHtml = `
        <div class="parties">
          <div class="party">
            <h2>From (Contractor)</h2>
            <p><strong>${escapeHtml(data.cleanerName)}</strong></p>
            ${cleanerLines}
          </div>
          <div class="party">
            <h2>Bill to</h2>
            <p><strong>${escapeHtml(data.companyName)}</strong></p>
            <p>Accounts Payable</p>
          </div>
          <div class="party">
            <h2>Payment details</h2>
            ${bankLines || '<p style="color:#b91c1c;">No bank details on file</p>'}
          </div>
        </div>`;

  const rowsHtml = data.rows
    .map(
      (row) => {
        const comments: string[] = [];
        const extraDetails = row.extraDetails ?? [];
        // A snapshot written before the details existed still has the joined
        // note; once details are present they carry each note themselves.
        if (extraDetails.length === 0 && row.extraRequestNote?.trim()) {
          comments.push(`<div><strong>Extra request:</strong> ${escapeHtml(row.extraRequestNote)}</div>`);
        }
        if (row.comment?.trim()) {
          comments.push(`<div><strong>Cleaner comment:</strong> ${escapeHtml(row.comment)}</div>`);
        }
        const commentCell = comments.length > 0 ? comments.join("") : "-";
        return `
        <tr${row.isHoursOverridden ? ` class="changed-row"` : ""}>
          <td class="cell">${row.date}</td>
          <td class="cell">${escapeHtml(row.property)}</td>
          <td class="cell">${escapeHtml(row.jobType)}${
            // Says plainly when the line is not a plain finished job.
            invoiceJobNote(row)
              ? `<div style="color:#444;font-size:10px;margin-top:2px;">${escapeHtml(invoiceJobNote(row) ?? "")}</div>`
              : ""
          }${
            // ONE line per job: the combined total in the Total column, and
            // under the description the base pay then each extra's details.
            extraDetails.length > 0
              ? `<div style="color:#444;font-size:10px;margin-top:2px;">Base pay ${escapeHtml(invoiceMoney(row.baseAmount))}</div>${extraDetails
                  .map((detail) => `<div style="color:#444;font-size:10px;">${escapeHtml(cleanerExtraText(detail, showHours))}</div>`)
                  .join("")}`
              : ""
          }</td>
          <td class="cell right">${row.split}</td>
          <td class="cell right">${
            // A fixed payout does not derive from a rate or from hours, so
            // printing "$30.00 / 2.67 h" beside an $80.10 line invites the
            // payee to check arithmetic that was never done.
            row.paySource === "CUSTOM"
              ? "Fixed"
              : row.rate != null
                ? `${formatCurrency(row.rate)}${row.rateMissing ? " (default)" : ""}`
                : "Not set"
          }</td>
          ${showHours ? `<td class="cell right">${row.paySource === "CUSTOM" ? "&mdash;" : row.hours.toFixed(2)}</td>` : ""}
          ${includeHoursChangeColumn ? `<td class="cell">${row.hoursChangeNote ? escapeHtml(row.hoursChangeNote) : "-"}</td>` : ""}
          ${showSpentHours ? `<td class="cell right">${(row.spentHours ?? 0).toFixed(2)}</td>` : ""}
          <td class="cell right">${formatCurrency(row.baseAmount)}</td>
          <td class="cell right">${formatCurrency(row.approvedExtraAmount)}</td>
          ${includeTransportColumn ? `<td class="cell right">${formatCurrency(row.transportAllowance)}</td>` : ""}
          <td class="cell right">${formatCurrency(row.amount)}</td>
          ${includeCommentColumn ? `<td class="cell">${commentCell}</td>` : ""}
        </tr>
      `;
      }
    )
    .join("");

  return `
    <!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <title>Cleaner Invoice</title>
        <style>
          body { font-family: Arial, sans-serif; color: #111; margin: 24px; }
          .header { display: flex; justify-content: space-between; margin-bottom: 18px; gap: 12px; }
          .brand { display: flex; gap: 12px; align-items: center; }
          .logo { max-width: 180px; max-height: 64px; width: auto; height: auto; object-fit: contain; background: #ffffff; border-radius: 8px; padding: 5px; }
          .parties { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin: 14px 0; }
          .party { border: 1px solid #e5e7eb; border-radius: 8px; padding: 12px; }
          .party h2 { font-size: 12px; text-transform: uppercase; letter-spacing: 0.04em; color: #666; margin: 0 0 6px; }
          .party p { margin: 2px 0; font-size: 12px; color: #222; }
          .title { font-size: 24px; margin: 0; }
          .sub { color: #555; margin: 2px 0; font-size: 12px; }
          .summary { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin: 16px 0; }
          .box { border: 1px solid #ddd; border-radius: 8px; padding: 10px; }
          .label { color: #666; font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; }
          .value { font-weight: bold; font-size: 16px; margin-top: 4px; }
          .rule { margin-top: 10px; font-size: 11px; color: #666; }
          table { width: 100%; border-collapse: collapse; margin-top: 12px; }
          th { text-align: left; border-bottom: 2px solid #ddd; padding: 8px; font-size: 12px; }
          .cell { border-bottom: 1px solid #eee; padding: 8px; font-size: 12px; vertical-align: top; }
          .right { text-align: right; white-space: nowrap; }
          .empty { border: 1px dashed #ddd; border-radius: 8px; padding: 16px; margin-top: 12px; color: #666; }
          .changed-row { background: #fffbeb; }
          .changed-note { margin-top: 8px; font-size: 11px; color: #92400e; }
        </style>
      </head>
      <body>
        <div class="header">
          <div class="brand">
            ${logoHtml}
            <div>
              <!--
                "Invoice", not "Tax Invoice". This document applies no GST and
                now carries a non-taxable reimbursements section, so calling it
                a tax invoice claimed something it does not do (owner decision,
                2026-08).
              -->
              <h1 class="title">Invoice</h1>
              <p class="sub"><strong>From:</strong> ${escapeHtml(data.cleanerName)} (${escapeHtml(data.cleanerEmail)})</p>
              <p class="sub"><strong>Period:</strong> ${data.start.toLocaleDateString("en-AU", { timeZone: "Australia/Sydney" })} to ${data.end.toLocaleDateString("en-AU", { timeZone: "Australia/Sydney" })}</p>
            </div>
          </div>
          <div style="text-align:right;">
            <p class="sub"><strong>Invoice #:</strong> ${escapeHtml(invoiceNumber)}</p>
            <p class="sub"><strong>Issued:</strong> ${new Date().toLocaleDateString("en-AU", { timeZone: "Australia/Sydney" })}</p>
            ${data.cleanerAbn ? `<p class="sub"><strong>ABN:</strong> ${escapeHtml(data.cleanerAbn)}</p>` : '<p class="sub" style="color:#b91c1c;">No ABN on file</p>'}
          </div>
        </div>
        ${partiesHtml}

        <div class="summary">
          ${
            showHours
              ? `<div class="box">
            <div class="label">Paid Hours</div>
            <div class="value">${data.hours.toFixed(2)}</div>
          </div>`
              : ""
          }
          <div class="box">
            <div class="label">Estimated Pay</div>
            <div class="value">${formatCurrency(data.estimatedPay)}</div>
          </div>
          ${
            // Only worth splitting out when there IS something non-taxable —
            // an invoice with no reimbursements shouldn't grow a $0.00 box.
            Number(data.nonTaxableTotal ?? 0) !== 0
              ? `<div class="box">
            <div class="label">Earnings / Reimbursed</div>
            <div class="value">${formatCurrency(Number(data.taxableTotal ?? 0))} / ${formatCurrency(Number(data.nonTaxableTotal ?? 0))}</div>
          </div>`
              : ""
          }
          <div class="box">
            <div class="label">Shopping Reimbursements</div>
            <div class="value">${formatCurrency(data.expenseTotal)}</div>
          </div>
          <div class="box">
            <div class="label">Shopping Time</div>
            <div class="value">${formatCurrency(data.shoppingTimeTotal)}</div>
          </div>
          ${
            qaInspectionRows.length > 0
              ? `<div class="box">
            <div class="label">QA Inspections</div>
            <div class="value">${formatCurrency(qaInspectionTotal)}</div>
          </div>`
              : ""
          }
          <div class="box">
            <div class="label">Payable Jobs</div>
            <div class="value">${data.rows.length}</div>
          </div>
          <div class="box">
            <div class="label">Invoice Type</div>
            <div class="value">Contractor</div>
          </div>
        </div>

        ${
          data.rows.length > 0
            ? `<p class="rule">Pay rule: fixed/allocated hours are paid in full and split equally across assigned cleaners. If fixed hours are not set, pay uses the cleaner's clocked timer. Approved extras are added per job.</p>`
            : ""
        }
        ${
          qaInspectionRows.length > 0
            ? `<p class="rule">QA inspection pay rule: each completed inspection is paid either a fixed amount or the applicable hourly rate for the allocated/on-site hours. Each inspection is billed once — on this invoice or a pay run, never both.</p>`
            : ""
        }
        ${showHours && changedRowsCount > 0 ? `<p class="changed-note">Hours overridden on ${changedRowsCount} row(s). Changed rows are highlighted.</p>` : ""}

        ${
          data.expenseRows.length > 0
            ? `
              <h2 style="margin-top:20px;font-size:16px;">Shopping reimbursements</h2>
              <table>
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Run</th>
                    <th>Properties</th>
                    <th>Paid By</th>
                    <th class="right">Amount</th>
                    <th>Note</th>
                  </tr>
                </thead>
                <tbody>${expenseRowsHtml}</tbody>
              </table>
            `
            : ""
        }

        ${
          data.shoppingTimeRows.length > 0
            ? `
              <h2 style="margin-top:20px;font-size:16px;">Shopping time</h2>
              <table>
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Run</th>
                    <th>Properties</th>
                    <th class="right">Minutes</th>
                    <th class="right">Rate</th>
                    <th class="right">Amount</th>
                    <th>Note</th>
                  </tr>
                </thead>
                <tbody>${shoppingTimeRowsHtml}</tbody>
              </table>
            `
            : ""
        }

        ${
          serviceExtraRows.length > 0
            ? `
              <h2 style="margin-top:20px;font-size:16px;">Extra payments (not job-linked)</h2>
              <table>
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Description</th>
                    <th class="right">Amount</th>
                  </tr>
                </thead>
                <tbody>${renderExtraRows(serviceExtraRows)}</tbody>
              </table>
            `
            : ""
        }

        ${
          // Money the payee spent and is getting back. Its own heading and its
          // own subtotal so it is never read as earnings.
          reimbursementRows.length > 0
            ? `
              <h2 style="margin-top:20px;font-size:16px;">Reimbursements (non-taxable)</h2>
              <p class="rule">Money you spent out of pocket, paid back to you. Not income.</p>
              <table>
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Description</th>
                    <th class="right">Amount</th>
                  </tr>
                </thead>
                <tbody>${renderExtraRows(reimbursementRows)}</tbody>
                <tfoot>
                  <tr>
                    <td class="cell"><strong>Reimbursements subtotal</strong></td>
                    <td class="cell"></td>
                    <td class="cell right"><strong>${formatCurrency(reimbursementTotal)}</strong></td>
                  </tr>
                </tfoot>
              </table>
            `
            : ""
        }

        ${
          qaInspectionRows.length > 0
            ? `
              <h2 style="margin-top:20px;font-size:16px;">QA inspections</h2>
              <table>
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Property</th>
                    <th>Basis</th>
                    <th class="right">Amount</th>
                    ${qaIncludeNoteColumn ? `<th>Note</th>` : ""}
                  </tr>
                </thead>
                <tbody>${qaInspectionRowsHtml}</tbody>
                <tfoot>
                  <tr>
                    <td class="cell" colspan="3"><strong>QA inspections subtotal</strong></td>
                    <td class="cell right"><strong>${formatCurrency(qaInspectionTotal)}</strong></td>
                    ${qaIncludeNoteColumn ? `<td class="cell"></td>` : ""}
                  </tr>
                </tfoot>
              </table>
            `
            : ""
        }
        ${
          travelRows.length > 0
            ? `
              <h2 style="margin-top:20px;font-size:16px;">Travel</h2>
              <table>
                <thead>
                  <tr>
                    <th>Day</th>
                    <th>Detail</th>
                    <th class="right">Amount</th>
                  </tr>
                </thead>
                <tbody>${travelRowsHtml}</tbody>
                <tfoot>
                  <tr>
                    <td class="cell" colspan="2"><strong>Travel subtotal</strong></td>
                    <td class="cell right"><strong>${formatCurrency(travelTotal)}</strong></td>
                  </tr>
                </tfoot>
              </table>
            `
            : ""
        }

        ${
          data.rows.length > 0
            ? `
              <h2 style="margin-top:20px;font-size:16px;">Cleaning jobs</h2>
              <table>
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Property</th>
                    <th>Job Type</th>
                    <th class="right">Split</th>
                    <th class="right">Rate</th>
                    ${showHours ? `<th class="right">Paid Hours</th>` : ""}
                    ${includeHoursChangeColumn ? `<th>Hours Changed</th>` : ""}
                    ${showSpentHours ? `<th class="right">Hours Spent</th>` : ""}
                    <th class="right">Base</th>
                    <th class="right">Approved Extras</th>
                    ${includeTransportColumn ? `<th class="right">Transport</th>` : ""}
                    <th class="right">Total</th>
                    ${includeCommentColumn ? `<th>Comment</th>` : ""}
                  </tr>
                </thead>
                <tbody>${rowsHtml}</tbody>
              </table>
            `
            : // Only claim "nothing here" when the invoice really is empty. An
              // inspections-only invoice is complete and must not read as if the
              // payee had cleans that went missing.
              qaInspectionRows.length > 0 ||
                data.extraLineRows.length > 0 ||
                data.expenseRows.length > 0 ||
                data.shoppingTimeRows.length > 0
              ? ""
              : `<div class="empty">No payable work found in this date range.</div>`
        }
      </body>
    </html>
  `;
}

export async function renderCleanerInvoicePdf(html: string): Promise<Buffer> {
  const { renderPdfFromHtml } = await import("@/lib/reports/pdf");
  return renderPdfFromHtml(html, "cleaner invoice PDF generation", {
    margin: { top: "16mm", right: "10mm", bottom: "16mm", left: "10mm" },
  });
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

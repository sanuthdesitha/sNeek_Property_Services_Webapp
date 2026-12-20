// Per-nav-item "needs attention" counts for the v2 admin portal rail.
//
// ACCURACY RULE: every count mirrors the pending definition of the page it
// badges — the Approvals number is the SAME fifteen queues the Approvals
// workspace renders (app/api/admin/all-approvals/route.ts is the canonical
// source; each count below cites the queue it mirrors). A page with no
// unambiguous pending queue gets NO badge rather than a guess (Calendar,
// Properties, System, …).
//
// JSON-backed queues (continuations, early checkouts, client approvals, QA
// rework transfers) go through the same list helpers the Approvals page uses,
// so those counts can never drift from the rows the page shows.

import { ClientInvoiceStatus, FalseConfirmationStatus, JobStatus, PayAdjustmentStatus, QaReworkTransferStatus } from "@prisma/client";
import { toZonedTime, fromZonedTime } from "date-fns-tz";
import { db } from "@/lib/db";
import { listContinuationRequests } from "@/lib/jobs/continuation-requests";
import { listEarlyCheckoutRequests } from "@/lib/jobs/early-checkout-requests";
import { listClientApprovals } from "@/lib/commercial/client-approvals";
import { listQaReworkTransfers } from "@/lib/qa/rework-transfers";
import { CLEANER_NEEDS_ACTION_STATUSES } from "@/lib/cleaner/invoice-transitions";
import { countUrgentNeedsAwaitingAcknowledgement } from "@/lib/inventory/urgent-stock-list";

const TZ = "Australia/Sydney";

// Mirrors app/api/admin/all-approvals/route.ts — keep in step or the Approvals
// badge stops matching the page's own "N pending" header.
const RECTIFICATION_SOURCES = ["QA_RECTIFICATION_PAY", "RECTIFICATION_DEDUCTION", "REWORK_DEDUCTION"];
const BONUS_SOURCES = ["STREAK_5", "STREAK_10", "MONTHLY_RANK_1", "MONTHLY_RANK_2"];
const ACCOUNTABILITY_SOURCES = [...RECTIFICATION_SOURCES, ...BONUS_SOURCES];

export type AdminAttentionCounts = {
  /** Unassigned jobs scheduled today or later (the board's Unassigned lane). */
  jobs: number;
  /** Sum of the fifteen Approvals queues — matches the workspace header. */
  approvals: number;
  /** Unclaimed QA inspections (QaAssignment OPEN). */
  quality: number;
  /** QA issues awaiting rectification (rectificationStatus PENDING). */
  qaIssues: number;
  /** Quality hub entry: `quality` + `qaIssues` (both real counts, no overlap). */
  qualityHub: number;
  /** Cases not yet triaged (CaseState OPEN or TRIAGE). */
  cases: number;
  /** Lost & found items still only REPORTED, or with a guest return request waiting (2026-11-20). */
  lostFound: number;
  /** Laundry tasks FLAGGED (cleaner said not ready — needs a decision). */
  laundry: number;
  /**
   * "Invoices and payments" entry: client invoices still to send plus payee
   * invoices awaiting the business. The two parts are exposed below so each
   * tab can badge its own queue.
   */
  finance: number;
  /** Client invoices not yet sent: DRAFT (to review) or APPROVED (to send). */
  clientInvoicesToSend: number;
  /** Payee invoices awaiting the business (CLEANER_NEEDS_ACTION_STATUSES). */
  cleanerInvoices: number;
  /** New, uncontacted leads. */
  growth: number;
  /**
   * Urgent stock needs awaiting acknowledgement (stage REPORTED) — the
   * Inventory entry. Null for a viewer who cannot open the Urgent needs tab
   * (administrators only), so no badge counts work they cannot see.
   */
  urgentStock: number | null;
  /** Battery devices with an open charge (Properties › Devices needing attention, 2026-11-20). */
  propertyDevices: number;
};

export type AdminAttentionOptions = {
  /** Count urgent stock needs (administrators only). */
  includeUrgentStock?: boolean;
};

export type MoneyAttentionCounts = {
  clientInvoicesToSend: number;
  cleanerInvoices: number;
};

/**
 * The two "Invoices and payments" queues. Shared by the nav badge and the tab
 * badges on the page, so the two can never disagree.
 */
export async function getMoneyAttentionCounts(): Promise<MoneyAttentionCounts> {
  const [clientInvoicesToSend, cleanerInvoices] = await Promise.all([
    db.clientInvoice.count({ where: { status: { in: [ClientInvoiceStatus.DRAFT, ClientInvoiceStatus.APPROVED] } } }),
    // The cleaner-invoice tab's own "Needs action" chip, so badge and chip
    // agree: APPROVED still needs the office until it is paid or in Xero, and
    // a delivery review or a pending export needs someone too.
    db.cleanerInvoiceSubmission.count({ where: { status: { in: [...CLEANER_NEEDS_ACTION_STATUSES] } } }),
  ]);
  return { clientInvoicesToSend, cleanerInvoices };
}

function startOfTodaySydney(now: Date): Date {
  const local = toZonedTime(now, TZ);
  local.setHours(0, 0, 0, 0);
  return fromZonedTime(local, TZ);
}

export async function getAdminAttentionCounts(now = new Date(), options: AdminAttentionOptions = {}): Promise<AdminAttentionCounts> {
  const [
    unassignedJobs,
    payRequests, // all-approvals: payAdjustments queue
    timeAdjustments, // all-approvals: timeAdjustments queue
    continuations, // all-approvals: continuations queue (AppSetting JSON)
    earlyCheckouts, // all-approvals: timingRequests queue
    clientApprovals, // all-approvals: clientApprovals queue
    flaggedLaundry, // all-approvals: flaggedLaundry queue + Laundry badge
    clientTasks, // all-approvals: allClientTasks queue
    reworkTransfers, // all-approvals: qaReworkTransfers queue
    skipRequests, // all-approvals: skipRequests queue
    rectifications, // all-approvals: rectificationAdjustments queue
    bonuses, // all-approvals: bonusProposals queue
    falseConfirmations, // all-approvals: falseConfirmations queue
    managementReviews, // all-approvals: managementReviews queue
    qaOutcomes, // all-approvals: qaOutcomes queue (lib/qa/outcome-approvals.ts WHERE)
    payClaims, // all-approvals: payClaims queue
    unusedChecks, // all-approvals: unusedChecks queue ("Looks unused — ask the office")
    openQaAssignments,
    pendingQaIssues,
    openCases,
    reportedLostFound,
    money,
    newLeads,
    awaitingAcknowledgement,
    devicesNeedingCharge,
  ] = await Promise.all([
    db.job.count({
      where: { status: JobStatus.UNASSIGNED, scheduledDate: { gte: startOfTodaySydney(now) } },
    }),
    db.cleanerPayAdjustment.count({
      where: {
        status: PayAdjustmentStatus.PENDING,
        OR: [{ source: null }, { source: { notIn: ACCOUNTABILITY_SOURCES } }],
      },
    }),
    db.timeLogAdjustmentRequest.count({ where: { status: "PENDING" } }),
    listContinuationRequests({ status: "PENDING" }).then((rows) => rows.length),
    listEarlyCheckoutRequests({ status: "PENDING" }).then((rows) => rows.length),
    // COUNTERED counts too — a client's counter-offer is waiting on admin just
    // as much as an unanswered request is (CP-3b).
    listClientApprovals().then(
      (rows) => rows.filter((row) => row.status === "PENDING" || row.status === "COUNTERED").length
    ),
    db.laundryTask.count({ where: { status: "FLAGGED" } }),
    db.jobTask.count({ where: { source: "CLIENT", approvalStatus: "PENDING_APPROVAL" } }),
    listQaReworkTransfers(QaReworkTransferStatus.PENDING).then((rows) => rows.length),
    db.job.count({ where: { cleanSkipStatus: "REQUESTED" } }),
    db.cleanerPayAdjustment.count({
      where: { status: PayAdjustmentStatus.PENDING, source: { in: RECTIFICATION_SOURCES } },
    }),
    db.cleanerPayAdjustment.count({
      where: { status: PayAdjustmentStatus.PENDING, source: { in: BONUS_SOURCES } },
    }),
    db.qaIssue.count({ where: { falseConfirmation: FalseConfirmationStatus.SUSPECTED } }),
    db.qAReview.count({ where: { managementReview: true, editedById: null } }),
    db.job.count({
      where: { status: JobStatus.QA_REVIEW, qaReviews: { some: { kind: { in: ["QA", "ADMIN"] } } } },
    }),
    db.cleanerInvoiceSubmission.count({ where: { status: "PAID_CLAIMED" } }),
    db.jobUnusedCheck.count({ where: { decidedAt: null } }),
    db.qaAssignment.count({ where: { status: "OPEN" } }),
    db.qaIssue.count({ where: { rectificationStatus: "PENDING" } }),
    db.issueTicket.count({ where: { state: { in: ["OPEN", "TRIAGE"] } } }),
    db.lostFoundItem.count({ where: { OR: [{ status: "REPORTED" }, { returnRequests: { some: { status: "PENDING" } } }] } }),
    getMoneyAttentionCounts(),
    db.quoteLead.count({ where: { status: "NEW" } }),
    options.includeUrgentStock ? countUrgentNeedsAwaitingAcknowledgement() : Promise.resolve(null),
    db.propertyDevice.count({ where: { isActive: true, batteryPowered: true, chargeCondition: "NEEDS_CHARGE" } }),
  ]);

  return {
    jobs: unassignedJobs,
    approvals:
      payRequests +
      timeAdjustments +
      continuations +
      earlyCheckouts +
      clientApprovals +
      flaggedLaundry +
      clientTasks +
      reworkTransfers +
      skipRequests +
      rectifications +
      bonuses +
      falseConfirmations +
      managementReviews +
      qaOutcomes +
      payClaims +
      unusedChecks,
    quality: openQaAssignments,
    qaIssues: pendingQaIssues,
    qualityHub: openQaAssignments + pendingQaIssues,
    cases: openCases,
    lostFound: reportedLostFound,
    laundry: flaggedLaundry,
    finance: money.clientInvoicesToSend + money.cleanerInvoices,
    clientInvoicesToSend: money.clientInvoicesToSend,
    cleanerInvoices: money.cleanerInvoices,
    growth: newLeads,
    urgentStock: awaitingAcknowledgement,
    propertyDevices: devicesNeedingCharge,
  };
}

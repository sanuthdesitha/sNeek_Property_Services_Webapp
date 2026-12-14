import { ClientInvoiceStatus, JobStatus, JobType, Prisma } from "@prisma/client";
import { format } from "date-fns";
import { isFallbackClientName } from "@/lib/jobs/service-site";
import { db } from "@/lib/db";
import { startedWorkPeriodWhere, snapshotStartedWork, hasStartedWorkEvidence } from "./started-work-review";
import { inspectStartedWorkReview } from "./started-work-reconciliation";
import { logger } from "@/lib/logger";
import { renderPdfFromHtml } from "@/lib/reports/pdf";
import { publicUrl } from "@/lib/s3";
import { getAppSettings } from "@/lib/settings";
import { calculateShoppingAwareInvoiceTotals } from "./shopping-client-charges";
import { shoppingXeroMapping } from "@/lib/finance/shopping-accounting";
import { CLIENT_INVOICE_EXPORT_REFUSAL } from "@/lib/xero/client-invoice-accounts";
import { getPhase3IntegrationsSettings } from "@/lib/phase3/integrations";
import { computeClientCharge } from "@/lib/finance/job-money";
import { assertHolidayRateSnapshots } from "@/lib/finance/holiday-rates";
import { issueInvoiceNumber } from "@/lib/billing/invoice-sequence";
import { buildMaintenanceInvoiceLines } from "@/lib/billing/maintenance-billing";
import { groupInvoiceLines, shouldGroupInvoice } from "@/lib/billing/invoice-grouping";
import { withSectionProperty, xeroLineOrder } from "@/lib/billing/client-invoice-xero-lines";
import { isCreditNoteDocument, pdfClientNoteHtml, pdfDocumentTitle, pdfDueLine, pdfHeaderExtrasHtml, pdfMoney } from "./client-invoice-pdf-parts";
import { effectivePaymentTermsDays, paymentTermsDaysFrom } from "./invoice-due";
import { LIVE_INVOICE_WHERE } from "@/lib/invoicing/invoiced-job-rule";
import { buildJobInvoiceLine, type JobInvoiceLine } from "./invoice-job-lines";
import { invoiceTotalsMismatch } from "./invoice-totals-check";
import { loadPendingPayRequestCharges, releasePayRequestClientCharges, writePayRequestCharges } from "./pay-request-client-billing";
import { planPayRequestCharges } from "./pay-request-client-plan";
import { quotedSpreadsheetCell } from "@/lib/utils/csv-cell";

/**
 * Jobs eligible to be billed on a client invoice: any job that has actually
 * started or finished. Assignment and travel alone are not proof of work.
 * Historical time logs also qualify jobs whose workflow has since reset.
 * Skipped cleans are
 * filtered separately via cleanSkipStatus. (There is no CANCELLED status in the
 * Job model.) This lets admins bill unfinished/in-progress work, not just
 * COMPLETED/INVOICED jobs.
 */
export const BILLABLE_JOB_STATUSES: JobStatus[] = [
  JobStatus.IN_PROGRESS,
  JobStatus.PAUSED,
  JobStatus.WAITING_CONTINUATION_APPROVAL,
  JobStatus.SUBMITTED,
  JobStatus.QA_REVIEW,
  JobStatus.COMPLETED,
  JobStatus.INVOICED,
];

// Discount and credit lines print as "-$12.50".
const money = pdfMoney;

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Why "Unassigned / One-off Jobs" is never invoiced, with the way forward. */
export const ONE_OFF_CATCH_ALL_REFUSAL =
  "“Unassigned / One-off Jobs” holds one-off jobs made without a client, so it is not invoiced. Attach each site to its client (job page › Invoice and pay › Attach to client, or this client's Properties tab), then invoice that client.";

export async function listInvoiceContext() {
  const [clients, properties, rates, invoices] = await Promise.all([
    db.client.findMany({
      where: { isActive: true },
      select: { id: true, name: true, email: true, properties: { select: { id: true, name: true } } },
      orderBy: [{ name: "asc" }],
    }),
    db.property.findMany({
      where: { isActive: true },
      select: {
        id: true,
        name: true,
        suburb: true,
        clientId: true,
        client: { select: { name: true } },
      },
      orderBy: [{ name: "asc" }],
    }),
    db.propertyClientRate.findMany({
      include: {
        property: { select: { id: true, name: true, clientId: true, client: { select: { name: true } } } },
      },
      orderBy: [{ property: { name: "asc" } }, { jobType: "asc" }],
    }),
    db.clientInvoice.findMany({
      include: {
        client: { select: { id: true, name: true, email: true } },
        lines: true,
      },
      orderBy: [{ createdAt: "desc" }],
      take: 100,
    }),
  ]);
  return { clients, properties, rates, invoices };
}

/**
 * Clients and properties for the invoice generator, editor and list filters,
 * without the invoice list itself (the screen pages invoices separately).
 */
export async function listInvoiceFormContext() {
  const [clients, properties] = await Promise.all([
    db.client.findMany({
      where: { isActive: true },
      select: { id: true, name: true, email: true },
      orderBy: [{ name: "asc" }],
    }),
    db.property.findMany({
      where: { isActive: true },
      select: { id: true, name: true, suburb: true, clientId: true },
      orderBy: [{ name: "asc" }],
    }),
  ]);
  return { clients, properties };
}

export async function upsertPropertyClientRate(input: {
  propertyId: string;
  jobType: JobType;
  baseCharge: number;
  billingUnit?: string;
  defaultDescription?: string | null;
  isActive?: boolean;
}) {
  return db.propertyClientRate.upsert({
    where: { propertyId_jobType: { propertyId: input.propertyId, jobType: input.jobType } },
    create: {
      propertyId: input.propertyId,
      jobType: input.jobType,
      baseCharge: input.baseCharge,
      billingUnit: input.billingUnit?.trim() || "PER_JOB",
      defaultDescription: input.defaultDescription?.trim() || null,
      isActive: input.isActive ?? true,
    },
    update: {
      baseCharge: input.baseCharge,
      billingUnit: input.billingUnit?.trim() || "PER_JOB",
      defaultDescription: input.defaultDescription?.trim() || null,
      isActive: input.isActive ?? true,
    },
    include: {
      property: { select: { id: true, name: true, clientId: true, client: { select: { name: true } } } },
    },
  });
}

/**
 * The next number on the CLIENT sequence.
 *
 * Was `INV-<yyyyMMdd>-<6 random hex>`, which no accountant could look up and
 * which could collide with itself against the UNIQUE column with no retry. The
 * allocator falls back to that old format if the sequence table is unreachable,
 * so an environment whose migration has not run still issues invoices.
 */
async function nextInvoiceNumber() {
  return issueInvoiceNumber("CLIENT");
}

/**
 * Which date the invoice period is measured against.
 *
 * SERVICE is the historic rule: the completion date when there is one, else the
 * scheduled date. It bills work by when it was actually finished, but a job
 * scheduled 28 Jun and completed 3 Jul then lands on a July invoice while every
 * line still PRINTS its scheduled date - so the invoice appears to contain a
 * job from outside the period.
 *
 * SCHEDULED measures against the same date the line prints, so nothing can ever
 * appear out of frame. The trade is that a job finished late belongs to the
 * period it was scheduled in, which needs a catch-up run if that period was
 * already invoiced.
 *
 * Neither is right for every invoice, so the admin chooses per run. SERVICE
 * stays the default, which keeps automatic invoicing (lib/finance/auto-invoice)
 * behaving exactly as before.
 */
export type InvoicePeriodBasis = "SERVICE" | "SCHEDULED";

/**
 * Job lines that count as billed: a job line on a LIVE invoice of this client
 * (the shared rule, `lib/invoicing/invoiced-job-rule.ts`: kind INVOICE, not
 * VOID, not fully credited). The generator skips these jobs, so the same work
 * is never on two live invoices it created; the editor's checklist reads the
 * same rule. A job whose invoice was voided or fully credited is billable again.
 */
export function billedJobLinesWhere(clientId: string): Prisma.ClientInvoiceLineWhereInput {
  return {
    jobId: { not: null },
    // Scope to THIS client — avoid scanning every invoice line for every client.
    invoice: { ...LIVE_INVOICE_WHERE, clientId },
  };
}

// The totals fail-safe lives in its own module (shared with the approval
// rules); re-exported here for existing callers.
export { invoiceTotalsMismatch } from "./invoice-totals-check";

/** What the generator is asked for (shared by the generator and its preview). */
export type ClientInvoiceGeneratorInput = {
  clientId: string;
  propertyId?: string | null;
  periodStart?: Date | null;
  periodEnd?: Date | null;
  gstEnabled?: boolean;
  periodBasis?: InvoicePeriodBasis;
  /**
   * Bill only work that is actually FINISHED.
   *
   * BILLABLE_JOB_STATUSES deliberately includes in-progress work, because an
   * admin generating a period invoice by hand may well want it. A client on the
   * ON_COMPLETION cadence chose the opposite: bill me as the work is done. An
   * invoice arriving for a clean still in progress is the fastest way to have
   * every other line on it questioned.
   */
  completedOnly?: boolean;
  /** Closed-period started work, provisional agreed price and mandatory office review. */
  startedWork?: boolean;
};

/** A job the generator found unrated and the office chose to leave off the draft. */
export type NotBilledJob = {
  jobId: string;
  jobNumber: string | null;
  jobType: string;
  propertyName: string;
  scheduledDate: string;
  reason: "NO_RATE";
};

/**
 * The generator's selection: the client, its rate tables, the eligible jobs,
 * which of them are already on a live invoice, and each remaining job's
 * canonical charge. The generator and the New invoice preview both read this,
 * so the preview shows exactly the jobs and charges a draft would hold.
 */
export async function loadGeneratorJobs(input: ClientInvoiceGeneratorInput) {
  const [client, rates, existingInvoiced, settings, priceBook] = await Promise.all([
    db.client.findUnique({ where: { id: input.clientId }, select: { id: true, name: true, email: true } }),
    db.propertyClientRate.findMany({
      where: {
        property: { clientId: input.clientId },
        ...(input.propertyId ? { propertyId: input.propertyId } : {}),
        isActive: true,
      },
    }),
    db.clientInvoiceLine.findMany({
      where: billedJobLinesWhere(input.clientId),
      select: { jobId: true },
    }),
    getAppSettings(),
    db.priceBook.findMany({
      where: { isActive: true },
      select: { jobType: true, baseRate: true },
    }),
  ]);
  if (!client) {
    throw new Error("Client not found.");
  }
  // The catch-all client of one-off jobs made without a client is nobody to
  // invoice: refuse, and say how to reach the real client (2026-11-23).
  if (isFallbackClientName(client.name)) {
    throw new Error(ONE_OFF_CATCH_ALL_REFUSAL);
  }

  const invoicedJobIds = new Set(existingInvoiced.map((row) => row.jobId).filter((value): value is string => Boolean(value)));
  const propertyRates = rates.map((rate) => ({
    propertyId: rate.propertyId,
    jobType: rate.jobType,
    baseCharge: rate.baseCharge,
    defaultDescription: rate.defaultDescription,
  }));

  const jobs = await db.job.findMany({
    where: {
      property: {
        clientId: input.clientId,
        ...(input.propertyId ? { id: input.propertyId } : {}),
      },
      ...(input.startedWork
        ? startedWorkPeriodWhere(input.periodStart!, input.periodEnd!)
        : input.completedOnly
        ? { status: { in: [JobStatus.COMPLETED, JobStatus.INVOICED] } }
        : { AND: [{ OR: [{ status: { in: BILLABLE_JOB_STATUSES } }, { timeLogs: { some: {} } }] }] }),
      // Skipped cleans ("don't clean this turnover") are never billed.
      cleanSkipStatus: { not: "SKIPPED" },
      // Cancelled jobs are never billed, even with time logged before the
      // cancel (the started-work branches match any job with time). NOT, so it
      // never replaces a status condition spread above.
      NOT: { status: JobStatus.CANCELLED },
      ...(!input.startedWork && (input.periodStart || input.periodEnd)
        ? input.periodBasis === "SCHEDULED"
          ? {
              // Measured against the very date each line prints, so a generated
              // invoice can never show a job from outside the chosen window.
              scheduledDate: {
                ...(input.periodStart ? { gte: input.periodStart } : {}),
                ...(input.periodEnd ? { lte: input.periodEnd } : {}),
              },
            }
          : {
              // Bucket by completion date when set (next-day/custom), else scheduled.
              OR: [
                {
                  completedAt: {
                    ...(input.periodStart ? { gte: input.periodStart } : {}),
                    ...(input.periodEnd ? { lte: input.periodEnd } : {}),
                  },
                },
                {
                  completedAt: null,
                  scheduledDate: {
                    ...(input.periodStart ? { gte: input.periodStart } : {}),
                    ...(input.periodEnd ? { lte: input.periodEnd } : {}),
                  },
                },
              ],
            }
        : {}),
    },
    include: {
      property: { select: { id: true, name: true, suburb: true } },
      ...(input.startedWork ? { timeLogs: { where: { startedAt: { lte: input.periodEnd! } }, select: { startedAt: true, stoppedAt: true }, orderBy: { startedAt: "asc" as const } } } : {}),
    },
    orderBy: [{ scheduledDate: "asc" }],
  });

  const eligibleJobs = input.startedWork ? jobs.filter(job => hasStartedWorkEvidence(job, input.periodEnd!)) : jobs;
  const unInvoicedJobs = eligibleJobs.filter((job) => !invoicedJobIds.has(job.id));
  const alreadyInvoicedJobCount = eligibleJobs.length - unInvoicedJobs.length;

  // Canonical client charge per job (fixed job price → property rate → job-type
  // price). Compute once and reuse for both the missing-rate guard and the lines,
  // so the invoice can never silently drop a job that DID have a resolvable charge.
  const chargeByJob = new Map(
    unInvoicedJobs.map((job) => [
      job.id,
      computeClientCharge(
        { jobType: job.jobType, propertyId: job.propertyId, fixedPrice: job.fixedPrice },
        { propertyRates, priceBook }
      ),
    ])
  );

  return { client, settings, priceBook, propertyRates, eligibleJobs, unInvoicedJobs, invoicedJobIds, alreadyInvoicedJobCount, chargeByJob };
}

export type GeneratorJobs = Awaited<ReturnType<typeof loadGeneratorJobs>>;

/** The generator's job lines (null-amount jobs never become lines). */
export function buildGeneratorJobLines(input: ClientInvoiceGeneratorInput, selection: Pick<GeneratorJobs, "unInvoicedJobs" | "chargeByJob">): JobInvoiceLine[] {
  const { unInvoicedJobs, chargeByJob } = selection;
  // The generator's line builder, shared with "Add finished jobs".
  return unInvoicedJobs
    .map((job) =>
      buildJobInvoiceLine(
        job,
        chargeByJob.get(job.id),
        input.startedWork ? [job.invoiceNote?.trim(),
          snapshotStartedWork(job, input.periodStart!, input.periodEnd!).unfinishedAtCutoff ? "PROVISIONAL agreed client price: unfinished at period cutoff; office review required." : null,
          snapshotStartedWork(job, input.periodStart!, input.periodEnd!).priorPeriodCarryover ? "Prior-period uninvoiced work carried forward for review." : null,
        ].filter(Boolean).join("\n") || null : job.invoiceNote?.trim() || null,
      ),
    )
    .filter((line): line is JobInvoiceLine => line !== null);
}

/** Shopping reimbursements, allocated shopping charges and client-paid repairs the generator also bills. */
export async function loadGeneratorExtraLines(input: ClientInvoiceGeneratorInput, client: { id: string }) {
  const shoppingRuns = await db.shoppingRun.findMany({
    where: {
      shoppingClientCharges: { none: {} },
      settlements: {
        some: {
          clientBillable: true,
          adminApprovedForClient: true,
          includedInClientInvoiceId: null,
        },
      },
      ...(input.periodStart || input.periodEnd
        ? {
            updatedAt: {
              ...(input.periodStart ? { gte: input.periodStart } : {}),
              ...(input.periodEnd ? { lte: input.periodEnd } : {}),
            },
          }
        : {}),
      lines: {
        some: input.propertyId
          ? { propertyId: input.propertyId }
          : { property: { clientId: input.clientId } },
      },
    },
    include: {
      lines: {
        include: {
          property: { select: { id: true, name: true, clientId: true } },
        },
      },
      settlements: {
        where: {
          clientBillable: true,
          adminApprovedForClient: true,
          includedInClientInvoiceId: null,
        },
        take: 1,
      },
    },
    orderBy: [{ updatedAt: "asc" }],
  });

  const shoppingLines = shoppingRuns
    .filter((run) => {
      if (run.lines.length === 0) return false;
      const properties = run.lines.map((line) => line.property);
      if (properties.some((property) => !property || property.clientId !== input.clientId)) return false;
      if (input.propertyId && properties.some((property) => property?.id !== input.propertyId)) return false;
      return run.settlements.length > 0;
    })
    .map((run) => {
      const settlement = run.settlements[0];
      const total = Number(
        run.lines.reduce((sum, line) => sum + Number(line.lineCost ?? 0), 0).toFixed(2)
      );
      if (total <= 0) return null;
      return {
        jobId: null,
        shoppingRunId: run.id,
        description: `Shopping reimbursement - ${run.title}`,
        note: null,
        quantity: 1,
        unitPrice: total,
        lineTotal: total,
        category: "SHOPPING_REIMBURSEMENT",
        settlementId: settlement.id,
        sourceUpdatedAt: run.updatedAt,
      };
    })
    .filter(Boolean) as Array<{
      jobId: null;
      shoppingRunId: string;
      description: string;
      note: null;
      quantity: number;
      unitPrice: number;
      lineTotal: number;
      category: string;
      settlementId: string;
      sourceUpdatedAt: Date;
    }>;

  const allocatedCharges = await db.shoppingClientCharge.findMany({ where: {
    clientId: input.clientId, property: { clientId: input.clientId }, status: "APPROVED", invoiceId: null,
    treatment: { in: ["AGENCY_DISBURSEMENT", "RECHARGE"] },
    ...(input.propertyId ? { propertyId: input.propertyId } : {}),
    ...(input.periodEnd ? { approvedAt: { lte: input.periodEnd } } : {}),
  }, include: { property: { select: { name: true } }, shoppingRun: { select: { title: true } } }, orderBy: [{ shoppingRunId: "asc" }, { id: "asc" }] });
  const chargeLines = allocatedCharges.flatMap(charge => {
    const common = { jobId: null, shoppingRunId: charge.shoppingRunId, shoppingClientChargeId: charge.id, propertyId: charge.propertyId, note: charge.reviewNote };
    const rows = [];
    if (charge.expenseAmount > 0) rows.push({ ...common, description: "Shopping purchases - " + charge.property.name + " - " + charge.shoppingRun.title, quantity: 1, unitPrice: charge.expenseAmount, lineTotal: charge.expenseAmount, category: charge.treatment === "AGENCY_DISBURSEMENT" ? "SHOPPING_DISBURSEMENT" : "SHOPPING_REIMBURSEMENT" });
    if (charge.labourAmount > 0 && charge.shoppingMinutes > 0 && charge.hourlyRate !== null) rows.push({ ...common, description: "Shopping time - " + charge.property.name + " (" + charge.shoppingMinutes + " min @ $" + charge.hourlyRate.toFixed(2) + "/hour)", quantity: 1, unitPrice: charge.labourAmount, lineTotal: charge.labourAmount, category: "SHOPPING_TIME" });
    return rows;
  });
  const billedCharges = allocatedCharges.filter(charge => chargeLines.some(line => line.shoppingClientChargeId === charge.id));

  // REPAIRS THE CLIENT AGREED TO COVER. `payPayer: "CLIENT"` has always meant
  // "bill this on" and nothing has ever billed it, so an agreed repair was paid
  // out and never charged. The query is deliberately narrow — this client's
  // properties, completed work, never billed before — and the rule that decides
  // what actually makes it onto a line is pure, in ./maintenance-billing.
  const maintenanceAssignments = await db.maintenanceItemAssignment.findMany({
    where: {
      removedAt: null,
      payPayer: "CLIENT",
      completedAt: {
        not: null,
        ...(input.periodStart ? { gte: input.periodStart } : {}),
        ...(input.periodEnd ? { lte: input.periodEnd } : {}),
      },
      includedInClientInvoiceId: null,
      item: {
        propertyId: input.propertyId ? input.propertyId : undefined,
        property: { clientId: client.id },
      },
    },
    select: {
      id: true,
      payType: true,
      payAmount: true,
      payHours: true,
      payPayer: true,
      completedAt: true,
      includedInClientInvoiceId: true,
      item: {
        select: {
          title: true,
          propertyId: true,
          property: { select: { clientId: true } },
        },
      },
    },
  });

  const maintenanceLines = buildMaintenanceInvoiceLines({
    assignments: maintenanceAssignments,
    clientId: client.id,
    propertyId: input.propertyId ?? null,
    periodStart: input.periodStart ?? null,
    periodEnd: input.periodEnd ?? null,
  });

  // APPROVED PAY REQUESTS THE OFFICE BILLED TO THE CLIENT (2026-11-18). Where
  // each one lands — folded into its job's line, its own line, or waiting for
  // the job's own invoice — is decided by `applyPayRequestCharges`.
  const payRequestCharges = await loadPendingPayRequestCharges({
    clientId: client.id,
    propertyId: input.propertyId ?? null,
    periodEnd: input.periodEnd ?? null,
  });

  return { shoppingLines, chargeLines, billedCharges, maintenanceLines, payRequestCharges };
}

/**
 * Fold the client-billed pay requests into this draft's job lines (one line,
 * combined total, the details in the description), make own lines for those
 * whose job is already on another live invoice or that have no job, and leave
 * the rest for their job's own invoice. The generator and its preview both
 * call this, so the preview shows exactly what the draft will hold.
 */
export function applyPayRequestCharges(lines: JobInvoiceLine[], extras: GeneratorExtraLines, invoicedJobIds: ReadonlySet<string>) {
  return planPayRequestCharges({ jobLines: lines, charges: extras.payRequestCharges, invoicedJobIds });
}

export type GeneratorExtraLines = Awaited<ReturnType<typeof loadGeneratorExtraLines>>;

/** Every line the draft holds, in the generator's order. */
export function combineGeneratorLines(lines: JobInvoiceLine[], extras: GeneratorExtraLines) {
  const { shoppingLines, chargeLines, maintenanceLines } = extras;
  const allLines = [
    ...lines,
    ...shoppingLines.map(({ settlementId, sourceUpdatedAt, ...line }) => line),
    ...chargeLines,
    // propertyId is carried through so the invoice can group the repair under
    // the right property — a maintenance charge with no property on a
    // multi-property invoice is a line the client cannot place.
    ...maintenanceLines.map(({ assignmentId, ...line }) => ({
      jobId: null,
      shoppingRunId: null,
      note: null,
      ...line,
    })),
  ];

  return allLines;
}

export async function generateClientInvoice(input: ClientInvoiceGeneratorInput & {
  /**
   * Jobs the office saw as unrated in the New invoice preview and chose to
   * leave off this draft (owner default, pending confirmation). They are not
   * billed and are listed on the draft as "not billed: no rate". Any OTHER
   * unrated job still refuses the draft, as before. Ignored for started work.
   */
  leaveOutUnratedJobIds?: readonly string[];
}) {
  if (input.startedWork && (!input.periodStart || !input.periodEnd)) throw new Error("Started-work preparation requires a closed period.");
  const selection = await loadGeneratorJobs(input);
  const { client, settings, unInvoicedJobs, alreadyInvoicedJobCount, chargeByJob } = selection;

  // Check for missing rates before silently skipping jobs.
  const missingRateJobs = unInvoicedJobs.filter((job) => chargeByJob.get(job.id)?.rateMissing);
  const acknowledged = !input.startedWork && input.leaveOutUnratedJobIds ? new Set(input.leaveOutUnratedJobIds) : null;
  const blockingRateJobs = acknowledged ? missingRateJobs.filter((job) => !acknowledged.has(job.id)) : missingRateJobs;
  if (blockingRateJobs.length > 0) {
    const details = blockingRateJobs
      .map((j) => `${j.jobNumber || j.id} (${j.jobType}) at ${j.property.name}`)
      .join(", ");
    throw new Error(
      `Missing client rates for ${blockingRateJobs.length} job(s): ${details}. Set rates in Billing Rates before invoicing.`
    );
  }
  const notBilled: NotBilledJob[] = acknowledged
    ? missingRateJobs.map((job) => ({
        jobId: job.id,
        jobNumber: job.jobNumber ?? null,
        jobType: String(job.jobType),
        propertyName: job.property.name,
        scheduledDate: job.scheduledDate.toISOString(),
        reason: "NO_RATE" as const,
      }))
    : [];

  const extras = await loadGeneratorExtraLines(input, client);
  const payRequestPlan = applyPayRequestCharges(buildGeneratorJobLines(input, selection), extras, selection.invoicedJobIds);
  const lines = payRequestPlan.jobLines;
  const { shoppingLines, billedCharges, maintenanceLines } = extras;
  const allLines = combineGeneratorLines(lines, extras);
  // Own lines are written after the invoice so each can be stamped with its id;
  // they count in the totals from the start.
  const payRequestOwnLines = payRequestPlan.ownLines;

  if (allLines.length === 0 && payRequestOwnLines.length === 0) {
    // WORDING IS LOAD-BEARING. lib/finance/auto-invoice.ts matches this string
    // with /No billable completed jobs/i to tell "nothing to bill this period"
    // apart from a real failure, and advance the cadence checkpoint quietly.
    // Rewording it turns every empty period into a logged error and stalls the
    // client's invoicing schedule. The sentence now covers shopping and
    // maintenance too, but the first four words must not change.
    throw new Error("No billable completed jobs found for the selected client and period." +
      (alreadyInvoicedJobCount > 0 ? ` ${alreadyInvoicedJobCount} eligible job(s) are already on a non-void invoice, including drafts.` : ""));
  }

  const gstFlag = input.gstEnabled ?? settings.pricing.gstEnabled;
  const { subtotal, gstAmount, totalAmount } = calculateShoppingAwareInvoiceTotals([...allLines, ...payRequestOwnLines], gstFlag);

  const invoiceNumber = await nextInvoiceNumber();
  // Atomic: create the invoice (with its lines) AND mark the consumed shopping
  // settlements in one transaction, so a crash can't leave settlements billable
  // again or produce an invoice with orphaned consumption.
  const invoice = await db.$transaction(async (tx) => {
    // Serialize job claims by client, then recheck the snapshot after waiting.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`client-invoice:${client.id}`}))`;
    const jobIds = lines.map(line => line.jobId).filter((id): id is string => Boolean(id));
    await assertHolidayRateSnapshots(tx, jobIds, Object.fromEntries(unInvoicedJobs.map(job => [job.id, job.updatedAt])));
    if (jobIds.length && await tx.clientInvoiceLine.findFirst({ where: {
      jobId: { in: jobIds }, invoice: { ...LIVE_INVOICE_WHERE, clientId: client.id },
    }, select: { id: true } })) {
      throw new Error("Some work was invoiced by another request. Refresh before generating again.");
    }

    if (input.startedWork && jobIds.length) {
      for (const id of [...jobIds].sort()) await tx.$queryRaw`SELECT "id" FROM "Job" WHERE "id" = ${id} FOR UPDATE`;
      const unchanged = await tx.job.count({ where: { id: { in: jobIds }, OR: unInvoicedJobs.map(job => ({ id: job.id, updatedAt: job.updatedAt })) } });
      if (unchanged !== jobIds.length) throw new Error("Started work changed while preparing the draft. Refresh before trying again.");
    }
    const runIds = Array.from(new Set([...shoppingLines.map(line => line.shoppingRunId), ...billedCharges.map(charge => charge.shoppingRunId)])).sort();
    for (const runId of runIds) await tx.$queryRaw`SELECT "id" FROM "ShoppingRun" WHERE "id" = ${runId} FOR UPDATE`;
    const created = await tx.clientInvoice.create({
    data: {
      clientId: client.id,
      invoiceNumber,
      status: ClientInvoiceStatus.DRAFT,
      periodStart: input.periodStart ?? null,
      periodEnd: input.periodEnd ?? null,
      subtotal,
      gstAmount,
      totalAmount,
      gstEnabled: gstFlag,
      metadata: {
        source: "job-rate-generator",
        ...(input.startedWork ? { startedWorkReview: {
          version: 1, required: true, pricingPolicy: "PROVISIONAL_AGREED_PRICE",
          periodStart: input.periodStart!.toISOString(), periodEnd: input.periodEnd!.toISOString(), preparedAt: new Date().toISOString(),
          jobs: unInvoicedJobs.map(job => ({ ...snapshotStartedWork(job, input.periodStart!, input.periodEnd!), agreedAmount: chargeByJob.get(job.id)!.amount })),
        } } : {}),
        shoppingRunCount: new Set([...shoppingLines.map(line => line.shoppingRunId), ...billedCharges.map(charge => charge.shoppingRunId)]).size,
        maintenanceCount: maintenanceLines.length,
        payRequestCount: payRequestPlan.folds.length + payRequestOwnLines.length,
        generationSummary: { includedJobCount: lines.length, alreadyInvoicedJobCount },
        ...(notBilled.length > 0 ? { notBilled } : {}),
      },
      lines: { create: allLines },
    },
    include: {
      client: { select: { id: true, name: true, email: true } },
      lines: {
        include: {
          job: {
            select: {
              id: true,
              jobNumber: true,
              scheduledDate: true,
              property: { select: { id: true, name: true, suburb: true } },
            },
          },
          // Only ever set on a MANUAL line, as its grouping hint. A job-backed
          // line takes its property from the job above, which is the truthful
          // one; the admin UI never offers to override that.
          property: { select: { id: true, name: true, suburb: true } },
        },
      },
    },
  });

    if (shoppingLines.length > 0) {
      const consumed = await tx.shoppingSettlement.updateMany({
        where: { id: { in: shoppingLines.map((line) => line.settlementId) }, includedInClientInvoiceId: null, clientBillable: true, adminApprovedForClient: true, shoppingRun: { shoppingClientCharges: { none: {} }, lines: { every: { property: { clientId: input.clientId, ...(input.propertyId ? { id: input.propertyId } : {}) } } } }, OR: shoppingLines.map(line => ({ id: line.settlementId, shoppingRun: { updatedAt: line.sourceUpdatedAt } })) },
        data: { includedInClientInvoiceId: created.id },
      });
      if (consumed.count !== shoppingLines.length) throw new Error("Shopping billing changed while the invoice was generated. Refresh and try again.");
    }

    for (const charge of billedCharges) {
      const clientPaid = charge.expenseAmount > 0 ? await tx.shoppingSettlement.findFirst({ where: { shoppingRunId: charge.shoppingRunId, OR: [{ paidByScope: "CLIENT" }, { paymentMethod: "CLIENT_CARD" }] }, select: { id: true } }) : null;
      if (clientPaid) throw new Error("The client already paid these shopping expenses. Review the allocation before invoicing.");
      const claimed = await tx.shoppingClientCharge.updateMany({ where: { id: charge.id, revision: charge.revision, invoiceId: null, status: "APPROVED", treatment: charge.treatment, clientId: input.clientId, property: { clientId: input.clientId } }, data: { invoiceId: created.id, billedAt: new Date(), revision: { increment: 1 }, billingSnapshot: { expenseAmount: charge.expenseAmount, shoppingMinutes: charge.shoppingMinutes, hourlyRate: charge.hourlyRate, labourAmount: charge.labourAmount, treatment: charge.treatment, revision: charge.revision } } });
      if (claimed.count !== 1) throw new Error("Shopping billing changed while the invoice was generated. Refresh and try again.");
    }

    // Inside the SAME transaction as the invoice, for the same reason the
    // shopping stamp is: a crash between the two would leave these repairs
    // billable again, and the second invoice would look every bit as legitimate
    // as the first. The only person who would notice is the client.
    if (maintenanceLines.length > 0) {
      const maintenanceClaim = await tx.maintenanceItemAssignment.updateMany({
        where: { id: { in: maintenanceLines.map((line) => line.assignmentId) }, includedInClientInvoiceId: null, removedAt: null, payPayer: "CLIENT" },
        data: { includedInClientInvoiceId: created.id, includedInClientInvoiceAt: new Date() },
      });
      if (maintenanceClaim.count !== maintenanceLines.length) throw new Error("Maintenance billing changed while generating. Refresh before retrying.");
    }

    // Same transaction again: the extras folded into job lines are stamped
    // against those lines, and each own line is written and stamped, so no
    // extra can reach a second invoice.
    await writePayRequestCharges(tx, { invoiceId: created.id, folds: payRequestPlan.folds, ownLines: payRequestOwnLines });

    return created;
  });

  return { ...invoice, generationSummary: { includedJobCount: lines.length, alreadyInvoicedJobCount }, notBilled };
}

/**
 * Hand back everything an invoice consumed, so it can be billed again.
 *
 * VOIDING AN INVOICE MUST NOT DESTROY THE WORK ON IT. The rule is that a void
 * means "resubmit a new invoice, the items stay unpaid" — but the stamps that
 * stop double-billing were never cleared, so a voided invoice took its shopping
 * reimbursements and its client-paid repairs down with it. They stayed marked as
 * billed, against an invoice nobody would ever pay, and no future run would pick
 * them up. The charge simply disappeared, silently, and the only person who
 * could notice was whoever eventually wondered why a repair never reached a bill.
 *
 * JOBS NEED NO RELEASE. Their guard is a live scan of ClientInvoiceLine.jobId
 * across NON-VOID invoices, so voiding frees them by construction. The other two
 * rails use a stored stamp, and a stored stamp has to be undone deliberately.
 *
 * Runs inside the caller's transaction so the release and the status change land
 * together — releasing against an invoice that then failed to void would make
 * the same work billable on two live invoices at once.
 */
export async function releaseInvoiceConsumables(
  tx: Prisma.TransactionClient,
  invoiceId: string
): Promise<{ shoppingSettlements: number; maintenanceAssignments: number }> {
  const [shopping, maintenance] = await Promise.all([
    // Charges retain their historical invoice lines and snapshot when released.
    tx.shoppingSettlement.updateMany({
      where: { includedInClientInvoiceId: invoiceId },
      data: { includedInClientInvoiceId: null },
    }),
    tx.maintenanceItemAssignment.updateMany({
      where: { includedInClientInvoiceId: invoiceId },
      data: { includedInClientInvoiceId: null, includedInClientInvoiceAt: null },
    }),
  ]);
  await tx.shoppingClientCharge.updateMany({ where: { invoiceId }, data: { invoiceId: null, billedAt: null, revision: { increment: 1 } } });
  // Client-billed pay requests: the void invoice keeps its lines as issued;
  // the extras themselves become billable again on the next invoice.
  await releasePayRequestClientCharges(tx, invoiceId);
  return {
    shoppingSettlements: shopping.count,
    maintenanceAssignments: maintenance.count,
  };
}

export async function getClientInvoice(invoiceId: string) {
  const invoice = await db.clientInvoice.findUnique({
    where: { id: invoiceId },
    include: {
      client: {
        select: {
          id: true, name: true, email: true, phone: true,
          address: true, suburb: true, state: true, postcode: true,
          paymentTermsDays: true,
        },
      },
      lines: {
        include: {
          job: {
            select: {
              id: true,
              jobNumber: true,
              scheduledDate: true,
              property: { select: { name: true, suburb: true } },
            },
          },
          // Never fetched before, so the grouping an admin set on a manual line
          // — and the property a maintenance charge belongs to — could not
          // reach the document the client actually receives.
          property: { select: { name: true, suburb: true } },
          // Wave F: the case a manual charge was added from ("From case …").
          case: { select: { id: true, title: true } },
        },
        orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      },
      // Credit notes: both directions of the link, for the editor and the PDF.
      creditsInvoice: { select: { id: true, invoiceNumber: true, status: true, totalAmount: true } },
      creditNotes: { select: { id: true, invoiceNumber: true, status: true, totalAmount: true }, orderBy: { createdAt: "asc" } },
    },
  });
  if (!invoice) return null;

  // Reconciliation fail-safe: totalAmount is DENORMALISED from the lines, and
  // several code paths recompute it. If any of them drifts, the stored total
  // is what the client is charged — so the disagreement must surface, not sit
  // silent. Detection only: the flag never changes an amount.
  const lineSum = Number(
    invoice.lines.reduce((sum, line) => sum + Number(line.lineTotal), 0).toFixed(2)
  );
  const expected = calculateShoppingAwareInvoiceTotals(invoice.lines, invoice.gstEnabled ?? true, { kind: invoice.kind });
  const totalsMismatch = invoiceTotalsMismatch(invoice);
  if (totalsMismatch) {
    logger.warn(
      {
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        storedTotal: invoice.totalAmount,
        expectedTotal: expected.totalAmount,
        lineSum,
      },
      "Client invoice totals disagree with its lines"
    );
  }

  const startedWorkStatus = await inspectStartedWorkReview(invoice, db);
  return { ...invoice, totalsMismatch, startedWorkStatus };
}

/** Make a logo value loadable by the server-side PDF renderer: absolute URLs /
 *  data URIs pass through; an S3 key or bare path becomes an absolute URL. */
function resolveInvoiceLogo(raw?: string | null): string {
  const v = (raw ?? "").trim();
  if (!v) return "";
  if (/^(https?:|data:)/i.test(v)) return v;
  try {
    return publicUrl(v.replace(/^\/+/, ""));
  } catch {
    return v;
  }
}

export function buildClientInvoiceHtml(
  invoice: NonNullable<Awaited<ReturnType<typeof getClientInvoice>>>,
  companyName: string,
  logoUrl?: string | null,
  invoicingSettings?: {
    abn?: string;
    companyAddress?: string;
    bankName?: string;
    bankBsb?: string;
    bankAccountNumber?: string;
    bankAccountName?: string;
    paymentNote?: string;
    defaultPaymentTermsDays?: number;
  },
  /** Organisation timezone for the due day (the list's rule). */
  timezone?: string | null,
  /** Office preview of an unsent invoice: label the due day provisional. */
  options: { provisionalDue?: boolean } = {},
) {
  function lineRowHtml(line: (typeof invoice.lines)[number], showProperty: boolean) {
    // The property is dropped from the row when the SECTION already names it —
    // repeating "Bondi Apartment" on every one of its eight lines is noise that
    // makes the heading look decorative rather than structural.
    const parts =
      line.job != null
        ? [
            showProperty ? line.job.property.name : null,
            line.job.jobNumber || line.job.id,
            format(new Date(line.job.scheduledDate), "dd MMM yyyy"),
          ]
        : [showProperty ? (line.property?.name ?? null) : null];
    const meta = parts
      .filter((part): part is string => Boolean(part))
      .map((part) => escapeHtml(part))
      .join(" · ");
    return `
        <tr>
          <td style="padding:10px 8px;border-bottom:1px solid #e5e7eb;">
            <div style="font-weight:600;white-space:pre-line;">${escapeHtml(line.description)}</div>
            ${meta ? `<div style="font-size:12px;color:#6b7280;">${meta}</div>` : ""}
            ${line.note ? `<div style="font-size:12px;color:#374151;margin-top:4px;">${escapeHtml(line.note)}</div>` : ""}
          </td>
          <td style="padding:10px 8px;border-bottom:1px solid #e5e7eb;text-align:right;">${line.quantity.toFixed(2)}</td>
          <td style="padding:10px 8px;border-bottom:1px solid #e5e7eb;text-align:right;">${money(line.unitPrice)}</td>
          <td style="padding:10px 8px;border-bottom:1px solid #e5e7eb;text-align:right;">${money(line.lineTotal)}</td>
        </tr>
      `;
  }

  const groups = groupInvoiceLines(invoice.lines);
  // A single-property invoice with no extras gets no headings: wrapping four
  // lines in a section named after the only property on the invoice adds a row
  // of chrome and no information.
  const grouped = shouldGroupInvoice(groups);

  const linesHtml = grouped
    ? groups
        .map(
          (group) => `
        <tr>
          <td colspan="4" style="padding:16px 8px 6px;border-bottom:2px solid #111827;">
            <div style="font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;">${escapeHtml(group.title)}</div>
          </td>
        </tr>
        ${group.lines.map((line) => lineRowHtml(line, false)).join("")}
        <tr>
          <td colspan="3" style="padding:6px 8px 14px;text-align:right;font-size:12px;color:#6b7280;">Subtotal — ${escapeHtml(group.title)}</td>
          <td style="padding:6px 8px 14px;text-align:right;font-size:12px;font-weight:700;">${money(group.subtotal)}</td>
        </tr>
      `
        )
        .join("")
    : invoice.lines.map((line) => lineRowHtml(line, true)).join("");

  const gstSummaryHtml =
    Number(invoice.gstAmount ?? 0) > 0
      ? `
          <div style="display:flex;justify-content:space-between;padding:8px 0;">
            <span>GST</span>
            <strong>${money(invoice.gstAmount)}</strong>
          </div>
        `
      : "";

  // The invoice's snapshot (taken at first send), else the client's terms,
  // else the organisation default: the same rule the list and overdue use.
  const termsDays = effectivePaymentTermsDays({
    invoiceTermsDays: invoice.paymentTermsDays,
    clientTermsDays: invoice.client?.paymentTermsDays ?? null,
    organisationDefaultDays: paymentTermsDaysFrom(invoicingSettings?.defaultPaymentTermsDays),
  });
  const dueLine = pdfDueLine(invoice, termsDays, timezone, { provisional: options.provisionalDue });
  const creditNote = isCreditNoteDocument(invoice);

  // A credit note asks for no payment, so it carries no bank details.
  const paymentHtml =
    !creditNote && invoicingSettings?.bankAccountNumber
      ? `
        <div style="margin-top:32px;padding:16px;border:1px solid #e5e7eb;border-radius:8px;background:#f9fafb;">
          <p style="margin:0 0 8px;font-weight:700;font-size:14px;">Payment Details</p>
          ${invoicingSettings.bankName ? `<p style="margin:2px 0;font-size:13px;"><strong>Bank:</strong> ${escapeHtml(invoicingSettings.bankName)}</p>` : ""}
          ${invoicingSettings.bankAccountName ? `<p style="margin:2px 0;font-size:13px;"><strong>Account name:</strong> ${escapeHtml(invoicingSettings.bankAccountName)}</p>` : ""}
          ${invoicingSettings.bankBsb ? `<p style="margin:2px 0;font-size:13px;"><strong>BSB:</strong> ${escapeHtml(invoicingSettings.bankBsb)}</p>` : ""}
          <p style="margin:2px 0;font-size:13px;"><strong>Account number:</strong> ${escapeHtml(invoicingSettings.bankAccountNumber)}</p>
          <p style="margin:2px 0;font-size:13px;"><strong>Reference:</strong> ${escapeHtml(invoice.invoiceNumber)}</p>
          ${invoicingSettings.paymentNote ? `<p style="margin:8px 0 0;font-size:12px;color:#6b7280;">${escapeHtml(invoicingSettings.paymentNote)}</p>` : ""}
        </div>
      `
      : "";

  const logo = resolveInvoiceLogo(logoUrl);
  const c = invoice.client;
  const clientCityLine = [c.suburb, c.state, c.postcode].filter(Boolean).join(" ").trim();

  return `
    <html>
      <body style="font-family:Arial,sans-serif;color:#111827;margin:32px;max-width:800px;">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:32px;">
          <div>
            ${logo ? `<img src="${logo}" alt="${escapeHtml(companyName)}" style="display:block;height:56px;width:auto;max-width:220px;object-fit:contain;margin-bottom:14px;border:0;" />` : ""}
            <h1 style="margin:0 0 4px;font-size:26px;color:#111827;">${escapeHtml(companyName)}</h1>
            ${invoicingSettings?.abn ? `<p style="margin:2px 0;font-size:12px;color:#6b7280;">ABN: ${escapeHtml(invoicingSettings.abn)}</p>` : ""}
            ${invoicingSettings?.companyAddress ? `<p style="margin:2px 0;font-size:12px;color:#6b7280;">${escapeHtml(invoicingSettings.companyAddress)}</p>` : ""}
          </div>
          <div style="text-align:right;">
            <p style="margin:0;font-size:22px;font-weight:700;color:#111827;">${pdfDocumentTitle(invoice)}</p>
            <p style="margin:4px 0 0;font-size:14px;"><strong>${escapeHtml(invoice.invoiceNumber)}</strong></p>
            <p style="margin:4px 0 0;font-size:13px;color:#6b7280;">Date: ${format(new Date(invoice.createdAt), "dd MMM yyyy")}</p>
            ${dueLine ? `<p style="margin:4px 0 0;font-size:13px;color:#6b7280;">${dueLine}</p>` : ""}
            ${pdfHeaderExtrasHtml(invoice)}
            <p style="margin:6px 0 0;display:inline-block;padding:3px 10px;border-radius:4px;font-size:12px;font-weight:700;background:${invoice.status === "PAID" ? "#d1fae5" : invoice.status === "SENT" ? "#dbeafe" : "#fef3c7"};color:${invoice.status === "PAID" ? "#065f46" : invoice.status === "SENT" ? "#1e40af" : "#92400e"};">${escapeHtml(invoice.status)}</p>
          </div>
        </div>

        <div style="margin-bottom:28px;padding:14px 16px;border:1px solid #e5e7eb;border-radius:6px;background:#f9fafb;">
          <p style="margin:0 0 4px;font-size:11px;font-weight:600;text-transform:uppercase;color:#6b7280;letter-spacing:0.05em;">Bill To</p>
          <p style="margin:0;font-weight:700;font-size:16px;">${escapeHtml(c.name)}</p>
          ${c.address ? `<p style="margin:2px 0 0;font-size:13px;color:#374151;">${escapeHtml(c.address)}</p>` : ""}
          ${clientCityLine ? `<p style="margin:1px 0 0;font-size:13px;color:#374151;">${escapeHtml(clientCityLine)}</p>` : ""}
          ${c.phone ? `<p style="margin:2px 0 0;font-size:13px;color:#6b7280;">${escapeHtml(c.phone)}</p>` : ""}
          ${c.email ? `<p style="margin:2px 0 0;font-size:13px;color:#6b7280;">${escapeHtml(c.email)}</p>` : ""}
          ${invoice.periodStart && invoice.periodEnd ? `<p style="margin:4px 0 0;font-size:12px;color:#6b7280;">Service period: ${format(new Date(invoice.periodStart), "dd MMM yyyy")} – ${format(new Date(invoice.periodEnd), "dd MMM yyyy")}</p>` : ""}
        </div>

        <table style="width:100%;border-collapse:collapse;margin-bottom:24px;">
          <thead>
            <tr style="background:#f3f4f6;">
              <th style="text-align:left;padding:10px 12px;border-bottom:2px solid #111827;font-size:13px;">Description</th>
              <th style="text-align:right;padding:10px 12px;border-bottom:2px solid #111827;font-size:13px;">Qty</th>
              <th style="text-align:right;padding:10px 12px;border-bottom:2px solid #111827;font-size:13px;">Rate</th>
              <th style="text-align:right;padding:10px 12px;border-bottom:2px solid #111827;font-size:13px;">Total</th>
            </tr>
          </thead>
          <tbody>${linesHtml}</tbody>
        </table>

        <div style="display:flex;justify-content:flex-end;margin-bottom:8px;">
          <div style="min-width:280px;">
            <div style="display:flex;justify-content:space-between;padding:8px 0;border-top:1px solid #e5e7eb;">
              <span style="color:#6b7280;">Subtotal</span>
              <strong>${money(invoice.subtotal)}</strong>
            </div>
            ${gstSummaryHtml}
            <div style="display:flex;justify-content:space-between;padding:12px 0;border-top:2px solid #111827;font-size:18px;">
              <span><strong>${creditNote ? "Total credit (AUD)" : "Total (AUD)"}</strong></span>
              <strong>${money(invoice.totalAmount)}</strong>
            </div>
          </div>
        </div>

        ${pdfClientNoteHtml(invoice)}
        ${paymentHtml}
      </body>
    </html>
  `;
}

export async function renderClientInvoicePdf(
  invoice: NonNullable<Awaited<ReturnType<typeof getClientInvoice>>>,
  companyName: string,
  logoUrl?: string | null,
  invoicingSettings?: Parameters<typeof buildClientInvoiceHtml>[3],
  options: Parameters<typeof buildClientInvoiceHtml>[5] = {},
) {
  // The due day is read in the organisation timezone, as the list reads it.
  const timezone = (await getAppSettings()).timezone || null;
  return renderPdfFromHtml(buildClientInvoiceHtml(invoice, companyName, logoUrl, invoicingSettings, timezone, options), "client invoice PDF generation");
}

export async function buildClientInvoiceXeroCsv(invoice: NonNullable<Awaited<ReturnType<typeof getClientInvoice>>>) {
  const taxType = Number(invoice.gstAmount ?? 0) > 0 ? "OUTPUT" : "NONE";
  const integrationSettings = await getPhase3IntegrationsSettings();
  const header = [
    "ContactName",
    "EmailAddress",
    "InvoiceNumber",
    "InvoiceDate",
    "DueDate",
    "Description",
    "Quantity",
    "UnitAmount",
    "TaxType",
    "AccountCode",
    "Reference",
  ];
  // The PDF's order (grouped by property across properties), the same rule
  // the API push uses, so an imported CSV reads like the PDF too.
  // Each line's account from Settings › Money › Xero › Client invoices; with no
  // sales account the export is refused (never "200", 2026-11-23).
  const mappingOptions = { creditNote: invoice.kind === "CREDIT_NOTE", refusal: CLIENT_INVOICE_EXPORT_REFUSAL };
  const rows = xeroLineOrder(invoice.lines).lines.map(({ line, sectionProperty }) => {
    const mapping = shoppingXeroMapping(line.category, integrationSettings.xero, taxType, mappingOptions);
    return [
      invoice.client.name,
      invoice.client.email || "",
      invoice.invoiceNumber,
      format(new Date(invoice.createdAt), "yyyy-MM-dd"),
      format(new Date(invoice.periodEnd || invoice.createdAt), "yyyy-MM-dd"),
      withSectionProperty(line.description, sectionProperty),
      line.quantity.toFixed(2),
      line.unitPrice.toFixed(2),
      mapping.taxType ?? taxType,
      mapping.accountCode,
      line.job?.jobNumber || line.job?.id || line.id,
    ];
  });
  return [header, ...rows]
    .map((row) => row.map((value) => quotedSpreadsheetCell(String(value))).join(","))
    .join("\n");
}

import { NextRequest, NextResponse } from "next/server";
import { PayAdjustmentStatus, PayAdjustmentType, Role } from "@prisma/client";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { listClientApprovals } from "@/lib/commercial/client-approvals";
import { getAppSettings } from "@/lib/settings";
import { invoiceContentLock } from "@/lib/billing/client-invoice-guards";
import { latestApprovalByPayRequest, reconcilePayRequestClientBilling } from "@/lib/billing/pay-request-client-billing";
import { clientConsentState, defaultBillToClient } from "@/lib/pay-adjustments/lifecycle";
import { summarizeExtraBilling } from "@/lib/pay-adjustments/billing-summary";
import { roundCents } from "@/lib/finance/job-money";
import { publicUrl } from "@/lib/s3";
import { normalizePayAdjustmentAmounts } from "@/lib/pay-adjustments/display";
import {
  PAY_ADJUSTMENT_CATEGORY_VALUES,
  isTaxableCategory,
} from "@/lib/finance/pay-categories";

const createSchema = z.object({
  cleanerId: z.string().min(1),
  amount: z.number().positive(),
  title: z.string().trim().min(1).max(160),
  note: z.string().trim().max(4000).optional().nullable(),
  type: z.nativeEnum(PayAdjustmentType).optional(),
  // Optional job link (by job number) — when present the payment is attached to
  // that job + its property; otherwise it's a standalone extra payment.
  jobNumber: z.string().trim().optional().nullable(),
  propertyId: z.string().trim().optional().nullable(),
  // Admin-added payments are approved by default so they flow straight into the
  // cleaner's invoice; pass false to leave it pending review.
  autoApprove: z.boolean().optional().default(true),
  // Row-level sign convention (lib/finance/pay-adjustments.ts): a DEDUCTION is
  // stored NEGATIVE. `amount` above stays positive (the magnitude); direction
  // decides the sign. Default ADDITION preserves the historical behaviour.
  direction: z.enum(["ADDITION", "DEDUCTION"]).optional().default("ADDITION"),
  // When this row corrects a SETTLED adjustment (which is immutable — the PATCH
  // route 409s), pass the original id so provenance is traceable: the new row
  // gets sourceKey "correction:<id>" and stays MANUAL in origin terms.
  correctionOfId: z.string().trim().optional().nullable(),
  // Work vs money-back (parking, receipts). `taxable` is derived from this
  // server-side rather than accepted, so the pair can never contradict each
  // other on the payee's invoice.
  category: z.enum(PAY_ADJUSTMENT_CATEGORY_VALUES).optional(),
  /**
   * Charge an approved addition to the client (2026-12-17). Left out, the same
   * default an approval uses applies: on for a job-linked SERVICE payment at a
   * property with a client, when the organisation setting is on.
   */
  billToClient: z.boolean().optional(),
  clientAmount: z.number().positive().optional(),
});

/** The client of the job's property, else of the given property; null when none. */
async function propertyClientId(jobId: string | null, propertyId: string | null): Promise<string | null> {
  if (jobId) {
    const job = await db.job.findUnique({ where: { id: jobId }, select: { property: { select: { clientId: true } } } });
    return job?.property?.clientId ?? null;
  }
  if (!propertyId) return null;
  const property = await db.property.findUnique({ where: { id: propertyId }, select: { clientId: true } });
  return property?.clientId ?? null;
}

// Admin adds an extra payment for a cleaner (linked to a job or standalone).
export async function POST(req: NextRequest) {
  try {
    const session = await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    const body = createSchema.parse(await req.json());

    // Payees on this rail are cleaners AND QA inspectors (a QA credit /
    // correcting adjustment is written against the inspector, who self-invoices
    // on the same rail — see lib/cleaner/invoice.ts).
    const cleaner = await db.user.findFirst({
      where: { id: body.cleanerId, role: { in: [Role.CLEANER, Role.QA_INSPECTOR] } },
      select: { id: true },
    });
    if (!cleaner) return NextResponse.json({ error: "Payee not found." }, { status: 404 });

    // A correction must reference a real adjustment; carry its job/property
    // link forward by default so the new row lands on the same job's pay card.
    let correctionOf: { id: string; jobId: string | null; propertyId: string | null } | null = null;
    if (body.correctionOfId) {
      correctionOf = await db.cleanerPayAdjustment.findUnique({
        where: { id: body.correctionOfId },
        select: { id: true, jobId: true, propertyId: true },
      });
      if (!correctionOf) {
        return NextResponse.json({ error: "The adjustment being corrected was not found." }, { status: 404 });
      }
    }

    let jobId: string | null = null;
    let propertyId: string | null = body.propertyId?.trim() || null;
    if (body.jobNumber?.trim()) {
      const job = await db.job.findFirst({
        where: { jobNumber: body.jobNumber.trim() },
        select: { id: true, propertyId: true },
      });
      if (!job) return NextResponse.json({ error: `No job found with number ${body.jobNumber.trim()}.` }, { status: 404 });
      jobId = job.id;
      propertyId = job.propertyId ?? propertyId;
    }

    if (!jobId && correctionOf?.jobId) jobId = correctionOf.jobId;
    if (!propertyId && correctionOf?.propertyId) propertyId = correctionOf.propertyId;

    const approved = body.autoApprove !== false;
    // Signed at the row level: a deduction is stored negative (canonical rule
    // in lib/finance/pay-adjustments.ts — nothing downstream may re-sign it).
    const signedAmount = body.direction === "DEDUCTION" ? -Math.abs(body.amount) : Math.abs(body.amount);
    const category = body.category ?? "SERVICE";

    // Client billing for an approved addition: the office's choice, else the
    // organisation default an approval uses. Deductions are never billed.
    let billToClient = false;
    let clientAmount: number | null = null;
    if (approved && signedAmount > 0) {
      const clientId = await propertyClientId(jobId, propertyId);
      const settings = await getAppSettings();
      billToClient = Boolean(clientId) && (body.billToClient ?? defaultBillToClient({
        settingOn: settings.invoicing?.payRequestsBillClientByDefault === true,
        jobId,
        category,
        propertyHasClient: Boolean(clientId),
      }));
      if (billToClient) clientAmount = roundCents(body.clientAmount ?? signedAmount);
    }
    const clientDecided = approved && signedAmount > 0 && body.billToClient !== undefined;

    const { created, clientBilling } = await db.$transaction(async (tx) => {
      const row = await tx.cleanerPayAdjustment.create({
        data: {
          cleanerId: body.cleanerId,
          jobId,
          propertyId,
          scope: jobId ? "JOB" : "STANDALONE",
          title: body.title.trim(),
          type: body.type ?? PayAdjustmentType.FIXED,
          requestedAmount: signedAmount,
          approvedAmount: approved ? signedAmount : null,
          status: approved ? PayAdjustmentStatus.APPROVED : PayAdjustmentStatus.PENDING,
          adminNote: body.note?.trim() || null,
          cleanerNote: "Added by admin.",
          reviewedById: approved ? session.user.id : null,
          reviewedAt: approved ? new Date() : null,
          category,
          taxable: isTaxableCategory(body.category),
          // Only an approved addition carries a client billing choice; a pending
          // row is written exactly as before and decided at approval.
          ...(approved && signedAmount > 0 ? { billToClient, clientAmount } : {}),
          ...(clientDecided ? { clientBillingDecidedAt: new Date(), clientBillingDecidedById: session.user.id } : {}),
          ...(correctionOf
            ? { source: "ADMIN_CORRECTION", sourceKey: `correction:${correctionOf.id}` }
            : {}),
        },
      });
      // A new row has no client approval of its own, so consent is NOT_ASKED.
      const outcome = billToClient ? await reconcilePayRequestClientBilling(tx, row.id, "NOT_ASKED") : null;
      return { created: row, clientBilling: outcome };
    });

    await db.auditLog.create({
      data: {
        userId: session.user.id,
        jobId: jobId ?? undefined,
        action: "PAY_ADJUSTMENT_ADMIN_CREATED",
        entity: "CleanerPayAdjustment",
        entityId: created.id,
        after: {
          amount: signedAmount,
          direction: body.direction,
          approved,
          jobId,
          cleanerId: body.cleanerId,
          correctionOfId: correctionOf?.id ?? null,
          billToClient,
          clientAmount,
        } as any,
      },
    });

    return NextResponse.json({ ok: true, id: created.id, clientBilling }, { status: 201 });
  } catch (err: any) {
    const status = err.message === "UNAUTHORIZED" ? 401 : err.message === "FORBIDDEN" ? 403 : 400;
    return NextResponse.json({ error: err.message ?? "Could not add payment." }, { status });
  }
}

const LIST_LINE_SELECT = {
  id: true,
  jobId: true,
  invoiceId: true,
  invoice: {
    select: { invoiceNumber: true, status: true, kind: true, metadata: true, xeroInvoiceId: true, paidAt: true, paidAmount: true },
  },
} as const;

/**
 * Every request the office can see, with what the list needs to track it:
 * the job number, where the client billing stands (`clientBilling`) and the
 * bill-to-client default an approval would start from. `?jobId=` narrows the
 * list to one job (the admin job page).
 */
export async function GET(req: NextRequest) {
  try {
    await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    const { searchParams } = new URL(req.url);
    const statusRaw = searchParams.get("status");
    const status = statusRaw && Object.values(PayAdjustmentStatus).includes(statusRaw as PayAdjustmentStatus)
      ? (statusRaw as PayAdjustmentStatus)
      : undefined;
    const jobId = searchParams.get("jobId")?.trim() || undefined;

    const rows = await db.cleanerPayAdjustment.findMany({
      where: { ...(status ? { status } : {}), ...(jobId ? { jobId } : {}) },
      include: {
        cleaner: { select: { id: true, name: true, email: true } },
        reviewedBy: { select: { id: true, name: true, email: true } },
        job: {
          select: {
            id: true,
            jobNumber: true,
            jobType: true,
            scheduledDate: true,
            property: { select: { id: true, name: true, suburb: true, clientId: true } },
          },
        },
        property: {
          select: {
            id: true,
            name: true,
            suburb: true,
            clientId: true,
            client: { select: { email: true } },
          },
        },
        clientInvoiceLine: { select: LIST_LINE_SELECT },
      },
      orderBy: [{ status: "asc" }, { requestedAt: "desc" }],
    });

    const [approvals, settings] = await Promise.all([listClientApprovals(), getAppSettings()]);
    const latestByRequest = latestApprovalByPayRequest(approvals);
    const billDefaultOn = settings.invoicing?.payRequestsBillClientByDefault === true;

    return NextResponse.json(
      rows.map(({ clientInvoiceLine, ...row }) => {
        const clientApproval = latestByRequest.get(row.id) ?? null;
        const clientId = row.job?.property?.clientId ?? row.property?.clientId ?? null;
        const clientBilling = summarizeExtraBilling({
          status: row.status,
          jobId: row.jobId,
          billToClient: row.billToClient,
          clientAmount: row.clientAmount,
          consent: clientConsentState(clientApproval),
          propertyHasClient: Boolean(clientId),
          line: clientInvoiceLine
            ? {
                invoiceId: clientInvoiceLine.invoiceId,
                invoiceNumber: clientInvoiceLine.invoice.invoiceNumber,
                invoiceStatus: clientInvoiceLine.invoice.status,
                contentEditable: invoiceContentLock(clientInvoiceLine.invoice).editable,
                folded: Boolean(clientInvoiceLine.jobId),
              }
            : null,
        });
        return {
          ...row,
          ...normalizePayAdjustmentAmounts(row, clientApproval),
          clientApproval,
          clientBilling,
          clientBillingDefault: row.clientBillingDecidedAt
            ? row.billToClient
            : defaultBillToClient({ settingOn: billDefaultOn, jobId: row.jobId, category: row.category, propertyHasClient: Boolean(clientId) }),
          attachmentUrls: Array.isArray(row.attachmentKeys)
            ? row.attachmentKeys
                .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
                .map((key) => ({ key, url: publicUrl(key) }))
            : [],
        };
      })
    );
  } catch (err: any) {
    const status = err.message === "UNAUTHORIZED" ? 401 : err.message === "FORBIDDEN" ? 403 : 400;
    return NextResponse.json({ error: err.message }, { status });
  }
}

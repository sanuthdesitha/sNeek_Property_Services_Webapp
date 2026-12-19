/**
 * Email a client invoice and stamp it sent — moved verbatim out of
 * `app/api/admin/invoices/[id]/send/route.ts` so the single Send/Re-send action
 * and the bulk route share one implementation: the started-work review, the
 * VOID/PAID refusals, the PART_PAID status hold and the notification record.
 * A provider failure is reported as a refusal (502), never as sent.
 */
import { ClientInvoiceStatus, NotificationChannel, NotificationStatus, type Prisma } from "@prisma/client";
import { getClientInvoice, renderClientInvoicePdf } from "@/lib/billing/client-invoices";
import { getAppSettings } from "@/lib/settings";
import { resolveClientDeliveryRecipients } from "@/lib/commercial/delivery-profiles";
import { renderEmailTemplate } from "@/lib/email-templates";
import { sendEmailDetailed } from "@/lib/notifications/email";
import { safeguardRefusalBody, type SafeguardOverride } from "@/lib/notifications/safeguards/override";
import { db } from "@/lib/db";
import { assertStartedWorkReviewed } from "@/lib/billing/started-work-reconciliation";
import { actionResult, type InvoiceActionResult } from "./invoice-action-result";
import { emptyInvoiceRefusal } from "./client-invoice-guards";
import { creditNoteTotalRefusal } from "./client-invoice-adjustments";
import { creditLimitFor } from "./client-invoice-patch-rules";
import { recordInvoiceAudit } from "./client-invoice-audit";
import { termsSnapshotFor } from "./invoice-terms";
import { refreshCreditCoverage } from "./invoice-job-release";
import { approvalRuleRefusal } from "./client-invoice-approval-rules";
import { clientPaymentPageUrl, paymentLinkAvailability, paymentLinkHtml } from "./invoice-payment-link";
import { pushClientInvoiceToXeroOnce } from "./client-invoice-xero";

/**
 * Stamp a successful send under the row lock. `sentAt` is the FIRST time the
 * document went to the client: "Invoiced this month" and the issued record read
 * it, so a re-send never moves it. Re-sends are kept in metadata.resentAt[]
 * (and each has its own History row). The first send also snapshots the
 * payment terms, and a credit note being issued refreshes whether its invoice
 * is now fully credited. Returns true for a re-send.
 */
async function recordSent(invoiceId: string, keepsStatus: boolean, actorId: string | null): Promise<boolean> {
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "ClientInvoice" WHERE "id" = ${invoiceId} FOR UPDATE`;
    const current = await tx.clientInvoice.findUniqueOrThrow({
      where: { id: invoiceId },
      select: { clientId: true, status: true, kind: true, creditsInvoiceId: true, sentAt: true, paymentTermsDays: true, metadata: true },
    });
    const now = new Date();
    const resend = current.sentAt !== null;
    const metadata = (current.metadata && typeof current.metadata === "object" && !Array.isArray(current.metadata) ? current.metadata : {}) as Record<string, unknown>;
    const resentAt = Array.isArray(metadata.resentAt) ? (metadata.resentAt as unknown[]) : [];
    const nextStatus = keepsStatus ? current.status : ClientInvoiceStatus.SENT;
    const termsSnapshot = await termsSnapshotFor(tx, current, nextStatus);
    await tx.clientInvoice.update({
      where: { id: invoiceId },
      data: {
        ...(keepsStatus ? {} : { status: ClientInvoiceStatus.SENT }),
        ...(resend ? { metadata: { ...metadata, resentAt: [...resentAt, now.toISOString()].slice(-50) } as Prisma.InputJsonValue } : { sentAt: now }),
        ...(termsSnapshot !== undefined ? { paymentTermsDays: termsSnapshot } : {}),
      },
    });
    if (current.kind === "CREDIT_NOTE" && current.creditsInvoiceId && current.status !== nextStatus && actorId) {
      await refreshCreditCoverage(tx, { invoiceId: current.creditsInvoiceId, actorId });
    }
    return resend;
  });
}

/** The client portal's page for one invoice (also used for credit notes). */
export function clientInvoiceUrl(origin: string, invoiceId: string): string {
  return `${origin}/v2/client/finance/invoices/${encodeURIComponent(invoiceId)}`;
}

export async function sendClientInvoice(input: {
  invoiceId: string;
  /** Explicit recipient; blank uses the client's delivery profile. */
  to?: unknown;
  /** Origin used for the link in the email body. */
  origin: string;
  /** Who sent it, for the invoice's History. */
  actorId?: string | null;
  /** Wave D send options. Defaults are today's behaviour: no link, no push. */
  options?: SendOptions;
  /** Manual send only: what the sender may do when a safeguard stops it. */
  manual?: ManualSendContext;
}): Promise<InvoiceActionResult> {
  const result = await sendOnce(input);
  if (result.status >= 400 || !input.options?.pushToXero) return result;
  // After a successful send only. A push failure never fails or rolls back
  // the send: it is reported beside it and recorded in History.
  const push = await pushAfterSend(input.invoiceId, input.actorId ?? null);
  return actionResult({ ...result.body, xeroPush: push });
}

export type SendOptions = { includePaymentLink?: boolean; pushToXero?: boolean };

/**
 * A single send pressed by a person. `canOverride`: they may be offered
 * "Send anyway" when a safeguard stops it; `override`: they confirmed it.
 * `previewSkipped`: they sent without the invoice preview having loaded.
 */
export type ManualSendContext = { canOverride: boolean; override?: SafeguardOverride | null; previewSkipped?: boolean };

export type XeroPushAfterSend = { outcome: "pushed" | "already-pushed" | "failed"; error?: string };

async function pushAfterSend(invoiceId: string, actorId: string | null): Promise<XeroPushAfterSend> {
  let outcome: XeroPushAfterSend;
  try {
    const pushed = await pushClientInvoiceToXeroOnce(invoiceId, actorId);
    const body = pushed.body as { alreadyPushed?: boolean; error?: string };
    outcome = pushed.status >= 400
      ? { outcome: "failed", error: body.error ?? "The Xero push was refused." }
      : { outcome: body.alreadyPushed ? "already-pushed" : "pushed" };
  } catch (error) {
    outcome = { outcome: "failed", error: error instanceof Error && error.message ? error.message : "The Xero push failed." };
  }
  await recordInvoiceAudit({
    actorId,
    invoiceId,
    action: "CLIENT_INVOICE_SEND_OPTIONS",
    after: { xeroPush: outcome.outcome, ...(outcome.error ? { xeroError: outcome.error } : {}) },
  });
  return outcome;
}

async function sendOnce(input: {
  invoiceId: string;
  to?: unknown;
  origin: string;
  actorId?: string | null;
  options?: SendOptions;
  manual?: ManualSendContext;
}): Promise<InvoiceActionResult> {
  try {
    const [invoice, settings] = await Promise.all([getClientInvoice(input.invoiceId), getAppSettings()]);
    if (!invoice) {
      return actionResult({ error: "Invoice not found." }, 404);
    }

    await assertStartedWorkReviewed(invoice, db);

    // PAID and VOID are terminal, and this route was ignoring that — it set
    // SENT unconditionally. So sending a voided invoice moved it back to SENT,
    // putting a cancelled document back into the client's outstanding balance
    // and into the receivables figure. Emailing a PAID one does the same in
    // reverse: the payment stamps survive on a row the rest of the system now
    // reads as unpaid.
    if (
      invoice.status === ClientInvoiceStatus.VOID ||
      invoice.status === ClientInvoiceStatus.PAID
    ) {
      return actionResult(
        {
          error:
            invoice.status === ClientInvoiceStatus.VOID
              ? "This invoice is void. Generate a replacement rather than sending it again."
              : "This invoice is already paid. Sending it again would reopen it as unpaid.",
        }, 409);
    }

    // Chasing a PARTLY PAID invoice by emailing it again is routine, so the
    // send is allowed — but the status must NOT move. Writing SENT here would
    // discard the fact that money has already come in against it, which is
    // exactly what the graph refuses when it says PART_PAID cannot go back to
    // SENT. `sentAt` stays the FIRST send (see recordSent below).
    const keepsStatus = invoice.status === ClientInvoiceStatus.PART_PAID;

    const empty = emptyInvoiceRefusal(invoice);
    if (empty) return actionResult({ error: empty }, 409);
    let paymentLink: string | null = null;
    if (input.options?.includePaymentLink) {
      const availability = await paymentLinkAvailability(invoice.kind);
      if (!availability.available) return actionResult({ error: `Payment link not available: ${availability.reason}` }, 409);
      paymentLink = clientPaymentPageUrl(input.origin);
    }
    // Sending a draft credit note issues it, so the credit limit applies here
    // exactly as it does to approving one (under the original's row lock).
    if (invoice.kind === "CREDIT_NOTE" && invoice.status === ClientInvoiceStatus.DRAFT) {
      const refusal = await db.$transaction(async (tx) => {
        const limit = await creditLimitFor(tx, invoice);
        if (!limit) return "The invoice this credit note credits could not be found.";
        return creditNoteTotalRefusal({
          total: invoice.totalAmount,
          remaining: limit.remaining,
          originalNumber: limit.originalNumber,
          requireCredit: true,
        });
      });
      if (refusal) return actionResult({ error: refusal }, 409);
    }
    // Sending a DRAFT issues it without an approve step, so the Wave D approval
    // rules (rates, double billing, totals) apply here exactly as on approve.
    if (invoice.status === ClientInvoiceStatus.DRAFT) {
      const refusal = await db.$transaction((tx) => approvalRuleRefusal(invoice, tx));
      if (refusal) return actionResult({ error: refusal }, 409);
    }

    const explicitTo = typeof input.to === "string" ? input.to.trim() : "";
    const recipients = explicitTo
      ? [explicitTo]
      : await resolveClientDeliveryRecipients({
          clientId: invoice.clientId,
          fallbackEmail: invoice.client.email ?? null,
          kind: "invoice",
        });
    if (!recipients.length) {
      return actionResult({ error: "No invoice recipient email found." }, 400);
    }

    const pdf = await renderClientInvoicePdf(invoice, settings.companyName || "sNeek Property Services", settings.logoUrl || settings.reportLogoUrl, settings.invoicing);
    const template = renderEmailTemplate(settings, "clientInvoiceIssued", {
      clientName: invoice.client.name,
      invoiceNumber: invoice.invoiceNumber,
      totalAmount: invoice.totalAmount.toFixed(2),
      actionLabel: invoice.kind === "CREDIT_NOTE" ? "View credit note" : "View invoice",
      // The client-facing invoice page in the client portal, never an admin page.
      actionUrl: clientInvoiceUrl(input.origin, invoice.id),
    });

    const result = await sendEmailDetailed({
      to: recipients,
      subject: template.subject,
      html: paymentLink ? `${template.html}${paymentLinkHtml(paymentLink)}` : template.html,
      attachments: [
        {
          filename: `${invoice.invoiceNumber.toLowerCase()}.pdf`,
          content: pdf,
        },
      ],
      // A finance document the admin explicitly sent — a stale suppression
      // must not silently eat an invoice.
      transactional: true,
      // Sent by a person (single or bulk send): the client's switches do not stop it.
      safeguard: { typeKey: "client.documents", officeDecision: true, override: input.manual?.override ?? null },
    });
    if (!result.ok) {
      const safeguardReason = result.suppressed?.reason ?? null;
      await recordInvoiceAudit({
        actorId: input.actorId,
        invoiceId: invoice.id,
        action: "CLIENT_INVOICE_SENT",
        after: {
          outcome: safeguardReason ? "not-sent" : "failed",
          error: result.error ?? "Email provider failed.",
          recipientCount: recipients.length,
          ...(safeguardReason ? { safeguardReason } : {}),
        },
      });
      // A safeguard stopped it: say which, and whether this person may send it anyway.
      if (safeguardReason) return actionResult(safeguardRefusalBody(safeguardReason, input.manual?.canOverride === true), 409);
      return actionResult({ error: result.error ?? "Email provider failed." }, 502);
    }

    const resend = await recordSent(invoice.id, keepsStatus, input.actorId ?? null);

    await db.notification.create({
      data: {
        channel: NotificationChannel.EMAIL,
        subject: template.subject,
        body: `Invoice ${invoice.invoiceNumber} sent to ${recipients.join(", ")}`,
        status: NotificationStatus.SENT,
        sentAt: new Date(),
      },
    });

    // Who and when, the outcome and how many recipients; never the addresses'
    // contents or the email body.
    await recordInvoiceAudit({
      actorId: input.actorId,
      invoiceId: invoice.id,
      action: "CLIENT_INVOICE_SENT",
      after: {
        outcome: "sent",
        recipientCount: recipients.length,
        status: keepsStatus ? invoice.status : ClientInvoiceStatus.SENT,
        resend,
        ...(input.manual?.override ? { safeguardOverridden: input.manual.override.reasons } : {}),
        ...(input.manual?.previewSkipped ? { previewSkipped: true } : {}),
      },
    });
    if (paymentLink) {
      await recordInvoiceAudit({ actorId: input.actorId, invoiceId: invoice.id, action: "CLIENT_INVOICE_SEND_OPTIONS", after: { paymentLink: "included" } });
    }

    return actionResult({ ok: true, paymentLink: paymentLink ? "included" : "none" });
  } catch (err: unknown) {
    const message = err instanceof Error && err.message ? err.message : "Could not send invoice.";
    return actionResult({ error: message }, 400);
  }
}

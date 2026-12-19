"use client";

/**
 * Send (or re-send) one invoice: review the exact PDF, choose the recipient,
 * confirm. Same request and the same "I've reviewed" gate as before. Re-send is
 * offered for SENT and PART_PAID invoices; the server keeps a part-paid
 * invoice's status and only restamps when it was sent.
 */
import { useState } from "react";
import Link from "next/link";
import { toast } from "@/hooks/use-toast";
import { EButton } from "@/components/v2/ui/primitives";
import { EField, EInput, EModal, ESwitch } from "@/components/v2/admin/estate-kit";
import type { InvoiceRow } from "./invoice-model";
import { pdfHref, sendInvoiceRequest, type SendRequestOptions } from "./invoice-requests";
import { useFramedPreview } from "@/hooks/use-framed-preview";
import { FramedPreviewFrame } from "@/components/v2/ui/framed-preview";
import { EConfirmDialog } from "@/components/v2/ui/confirm-dialog";

/** What the send did beyond the email, in words (the push never undoes the send). */
export function sendOutcomeDescription(body: { paymentLink?: string; xeroPush?: { outcome: string; error?: string } }): string | undefined {
  const parts: string[] = [];
  if (body.paymentLink === "included") parts.push("Payment link included.");
  if (body.xeroPush?.outcome === "pushed") parts.push("Pushed to Xero.");
  if (body.xeroPush?.outcome === "already-pushed") parts.push("Already in Xero.");
  if (body.xeroPush?.outcome === "failed") parts.push(`Sent, but the push to Xero failed: ${body.xeroPush.error ?? "no reason given"}. Use Retry Xero.`);
  return parts.length ? parts.join(" ") : undefined;
}

export function SendInvoiceDialog({
  invoice,
  resend,
  initialTo,
  options,
  onClose,
  onDone,
}: {
  invoice: InvoiceRow;
  resend: boolean;
  /** Recipient typed on the editor page's Send card; defaults to the client email. */
  initialTo?: string;
  /** Options chosen on the editor page's Send card; none = today's behaviour. */
  options?: SendRequestOptions;
  onClose: () => void;
  onDone: () => void;
}) {
  const [email, setEmail] = useState(initialTo ?? invoice.client.email ?? "");
  const [reviewed, setReviewed] = useState(false);
  const [sending, setSending] = useState(false);
  // Fetched, not framed directly: the app refuses to be framed (2026-12-19).
  const { preview, retry } = useFramedPreview(pdfHref(invoice.id), "pdf");
  const previewShown = preview.state === "ready";
  // Without a loaded preview the sender may still send, after confirming it (recorded).
  const [askSkipPreview, setAskSkipPreview] = useState(false);

  function requestSend() {
    if (previewShown) void submit(false);
    else setAskSkipPreview(true);
  }

  async function submit(previewSkipped: boolean) {
    setSending(true);
    try {
      const result = await sendInvoiceRequest(invoice.id, email, options, { previewSkipped });
      if (!result.ok) {
        toast({ title: "Send failed", description: result.body.error, variant: "destructive" });
        return;
      }
      const pushFailed = result.body.xeroPush?.outcome === "failed";
      toast({ title: resend ? "Invoice re-sent" : "Invoice sent", description: sendOutcomeDescription(result.body), variant: pushFailed ? "destructive" : undefined });
      onDone();
      onClose();
    } catch {
      toast({ title: "Could not reach the server", variant: "destructive" });
    } finally {
      setSending(false);
    }
  }

  return (
    <EModal
      open
      onClose={() => {
        if (!sending) onClose();
      }}
      eyebrow="Commercial"
      title={`${resend ? "Re-send" : "Send"} ${invoice.invoiceNumber}`}
      wide
    >
      <div className="space-y-4">
        <p className="text-[0.875rem] text-[hsl(var(--e-text-secondary))]">
          {resend
            ? "Review the exact PDF the client will receive. Re-sending emails it again now. A part-paid invoice keeps its part-paid status."
            : "Review the exact PDF the client will receive. Sending emails them immediately and marks the invoice as Sent — this can't be undone."}
        </p>
        <div className="overflow-hidden rounded-[var(--e-radius)] border border-[hsl(var(--e-border))]">
          <FramedPreviewFrame preview={preview} title="Invoice preview" href={pdfHref(invoice.id)} onRetry={retry} className="h-[46vh] w-full" />
        </div>
        <fieldset disabled={sending} className="space-y-4">
          <EField
            label="Send to email"
            hint={
              <>
                Leave blank to use the client&apos;s delivery profile.{" "}
                {/* Delivery profiles (2026-11-16): who gets this client's invoices. */}
                <Link href={`/v2/admin/delivery-profiles?client=${encodeURIComponent(invoice.client.id)}`} className="font-medium underline underline-offset-2">
                  Change recipients
                </Link>
              </>
            }
          >
            <EInput
              type="email"
              aria-label="Send to email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder={invoice.client.email ?? undefined}
            />
          </EField>
          <ESwitch
            checked={reviewed}
            onCheckedChange={setReviewed}
            label="I've reviewed the invoice above and confirm it's correct to send."
          />
          {!previewShown ? (
            <p className="text-[0.75rem] text-[hsl(var(--e-text-secondary))]">
              {preview.state === "failed"
                ? "The preview did not load. You can still send: you'll be asked to confirm, and it is recorded."
                : "The preview is loading. Sending before it shows asks you to confirm."}
            </p>
          ) : null}
        </fieldset>
        <EButton className="w-full" variant="gold" onClick={requestSend} disabled={sending || !reviewed}>
          {sending ? "Sending…" : resend ? "Re-send invoice to client" : "Send invoice to client"}
        </EButton>
        {options?.includePaymentLink || options?.pushToXero ? (
          <p className="text-[0.75rem] text-[hsl(var(--e-text-secondary))]">
            {[options.includePaymentLink ? "The email includes a payment link." : null, options.pushToXero ? "After sending, the invoice is pushed to Xero." : null].filter(Boolean).join(" ")}
          </p>
        ) : null}
        <p className="text-[0.75rem] text-[hsl(var(--e-text-faint))]">
          A successful send means the email provider accepted the message. It does not prove delivery.
        </p>
      </div>
      <EConfirmDialog
        open={askSkipPreview}
        onClose={() => setAskSkipPreview(false)}
        tier="ordinary"
        title="Send anyway?"
        description={`The invoice preview has not loaded${preview.state === "failed" ? ` (${preview.message})` : ""}. Send ${invoice.invoiceNumber} without seeing it? This is recorded in the invoice history.`}
        confirmLabel="Send anyway"
        cancelLabel="Not now"
        onConfirm={() => {
          setAskSkipPreview(false);
          void submit(true);
        }}
      />
    </EModal>
  );
}

/**
 * "To pay" (board "Client · invoices", approved 2026-12-20): what is still owed
 * across issued invoices, the invoice to pay first and what it is made of.
 * Server-renderable. Amounts are the server's; nothing is added up here.
 */
import Link from "next/link";
import { EBadge, EButton, ECard, EEyebrow } from "@/components/v2/ui/primitives";
import type { ClientMoneyToPay } from "@/lib/billing/client-portal-money";
import type { ClientInvoiceBreakdown } from "@/lib/billing/client-invoice-breakdown";
import { InvoiceBreakdownList } from "@/components/v2/client/money/invoice-breakdown";
import { dueLabel, formatAud, linesLabel, moneyBadge, periodLabel } from "@/components/v2/client/money/money-format";

export interface ToPayCardProps {
  toPay: ClientMoneyToPay;
  /** The primary invoice's parts; null when not read or not available. */
  breakdown?: ClientInvoiceBreakdown | null;
  /** Only the account holder downloads the PDF (the PDF route's own rule). */
  canDownload?: boolean;
  /** Where "Ask about this invoice" goes; null hides it. */
  askHref?: string | null;
}

function owingSentence(toPay: ClientMoneyToPay): string {
  const count = `${toPay.outstandingCount} invoice${toPay.outstandingCount === 1 ? "" : "s"} to pay`;
  const overdue = toPay.overdueCount ?? 0;
  if (overdue === 0) return `${count}.`;
  return `${count}. ${formatAud(toPay.overdueTotal ?? 0)} is overdue.`;
}

export function ToPayCard({ toPay, breakdown = null, canDownload = false, askHref = null }: ToPayCardProps) {
  const primary = toPay.primary;
  if (!primary) {
    return (
      <ECard className="p-4">
        <EEyebrow>To pay</EEyebrow>
        <p className="mt-1.5 text-[0.9375rem] font-[550]">Nothing to pay right now</p>
        <p className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">No issued invoice has an amount owing.</p>
      </ECard>
    );
  }
  const badge = moneyBadge(primary);
  const detail = [primary.invoiceNumber, periodLabel(primary), linesLabel(primary)].filter(Boolean).join(" · ");
  const invoiceHref = `/v2/client/finance/invoices/${primary.id}`;
  const parts = breakdown && breakdown.invoiceId === primary.id ? breakdown : null;
  return (
    <ECard className="p-4">
      <EEyebrow>To pay now</EEyebrow>
      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
        <span className="e-numeral text-[1.875rem] leading-none">{formatAud(toPay.total)}</span>
        <EBadge tone={badge.tone === "danger" ? "danger" : "warning"} soft>{dueLabel(primary)}</EBadge>
      </div>
      <p className="mt-1.5 text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">{owingSentence(toPay)}</p>

      <div className="mt-3 border-t border-[hsl(var(--e-border))] pt-3">
        <p className="text-[0.8125rem]">
          <span className="text-[hsl(var(--e-muted-foreground))]">Pay first: </span>
          <Link href={invoiceHref} className="font-[600] underline-offset-2 hover:underline">{detail}</Link>
          {toPay.outstandingCount > 1 ? <span className="text-[hsl(var(--e-muted-foreground))]"> · {formatAud(primary.owing)} owing</span> : null}
        </p>
        {parts ? <div className="mt-1"><InvoiceBreakdownList breakdown={parts} label={`What ${primary.invoiceNumber} is made of`} /></div> : null}
        <div className="mt-3 flex flex-wrap gap-2">
          {canDownload ? (
            <EButton asChild size="sm" variant="outline">
              <a href={`/api/client/invoices/${encodeURIComponent(primary.id)}/pdf`}>Download PDF</a>
            </EButton>
          ) : null}
          <EButton asChild size="sm" variant="ghost">
            <Link href={invoiceHref}>
              {parts && parts.cleans > 0 ? `See the ${parts.cleans} clean${parts.cleans === 1 ? "" : "s"} on this invoice` : "Open this invoice"}
            </Link>
          </EButton>
          {askHref ? (
            <EButton asChild size="sm" variant="ghost">
              <Link href={askHref}>Ask about this invoice</Link>
            </EButton>
          ) : null}
        </div>
      </div>
    </ECard>
  );
}

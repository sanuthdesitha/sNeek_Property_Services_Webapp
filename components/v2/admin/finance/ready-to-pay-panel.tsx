/**
 * "Ready to pay" under the pay runs (2026-12-20, board "Admin pay runs"):
 * cleaner invoices the office approved that are not recorded as paid, oldest
 * first. Read-only: payment is recorded on each invoice. Pay runs are built
 * from job time, not from these invoices, and the panel says so.
 */
import Link from "next/link";
import { ECard } from "@/components/v2/ui/primitives";
import { EToneNotice } from "@/components/v2/ui/tone-band";
import { aud } from "@/components/v2/admin/pay-records/format";
import { CLEANER_INVOICE_STATUS_LABEL } from "@/lib/cleaner/invoice-transitions";
import type { CleanerInvoiceToPay } from "@/lib/finance/money-today";
import type { CountAndAmount } from "@/lib/finance/money-today-rules";

type ReadyToPayData = { rows: CleanerInvoiceToPay[]; total: CountAndAmount; toCheck: number } | "failed";

const LIST_HREF = "/v2/admin/finance?tab=cleaner-invoices&view=submitted";

function period(row: CleanerInvoiceToPay): string {
  const day = (iso: string) => new Date(iso).toLocaleDateString("en-AU", { day: "numeric", month: "short", timeZone: "UTC" });
  return `${day(row.periodStart)} to ${day(row.periodEnd)}`;
}

function statusLabel(status: string): string {
  return (CLEANER_INVOICE_STATUS_LABEL as Record<string, string>)[status] ?? status;
}

export function ReadyToPayPanel({ data }: { data: ReadyToPayData }) {
  if (data === "failed") {
    return (
      <EToneNotice tone="problem" title="Approved cleaner invoices could not be read">
        The list of approved cleaner invoices is not shown. Reload the page, or open Cleaner invoices to see them.
      </EToneNotice>
    );
  }
  const more = data.total.count - data.rows.length;
  return (
    <section aria-labelledby="ready-to-pay-title" className="space-y-3">
      <div>
        <h3 id="ready-to-pay-title" className="e-display-sm">Ready to pay</h3>
        <p className="text-[0.8125rem] text-[hsl(var(--e-text-secondary))]">
          Cleaner invoices you approved that are not recorded as paid. A pay run is built from job time and does not read these
          invoices, so check a cleaner is not paid for the same job both ways.
        </p>
      </div>
      <ECard className="overflow-hidden p-0">
        {data.rows.length === 0 ? (
          <p className="px-4 py-6 text-[0.875rem] text-[hsl(var(--e-text-secondary))]">No approved cleaner invoice is waiting to be paid.</p>
        ) : (
          <ul aria-labelledby="ready-to-pay-title" className="divide-y divide-[hsl(var(--e-border))]">
            {data.rows.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3">
                <div className="min-w-0">
                  <Link
                    href={`/v2/admin/finance/cleaner-invoices/${row.id}`}
                    className="text-[0.875rem] font-[600] text-[hsl(var(--e-foreground))] underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--e-ring))]"
                  >
                    {row.cleanerName}
                  </Link>
                  <p className="text-[0.75rem] text-[hsl(var(--e-text-secondary))]">
                    {row.invoiceNumber ?? "No invoice number"} · {period(row)} · {statusLabel(row.status)}
                  </p>
                </div>
                <span className="e-tnum shrink-0 text-[0.9375rem] font-[600]">{aud(row.totalAmount)}</span>
              </li>
            ))}
            <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 bg-[hsl(var(--e-surface-raised))] px-4 py-3">
              <span className="text-[0.875rem] font-[600]">
                {data.total.count} {data.total.count === 1 ? "invoice" : "invoices"} to pay
                {more > 0 ? (
                  <>
                    {" "}
                    · <Link href={`${LIST_HREF}&status=APPROVED`} className="font-[500] text-[hsl(var(--e-primary))] underline-offset-2 hover:underline">see all</Link>
                  </>
                ) : null}
              </span>
              <span className="e-numeral e-tnum text-[1.0625rem]">{aud(data.total.amount)}</span>
            </li>
          </ul>
        )}
      </ECard>
      {data.toCheck > 0 ? (
        <p className="text-[0.8125rem] text-[hsl(var(--e-text-secondary))]">
          {data.toCheck} {data.toCheck === 1 ? "invoice is" : "invoices are"} still to check. {data.toCheck === 1 ? "It is" : "They are"} not paid until
          approved.{" "}
          <Link href={`${LIST_HREF}&status=SUBMITTED`} className="text-[hsl(var(--e-primary))] underline-offset-2 hover:underline">
            Check invoices
          </Link>
        </p>
      ) : null}
    </section>
  );
}

/**
 * What an invoice is made of, by property (board "Client · invoices", approved
 * 2026-12-20). Server-renderable. Every figure is stored on the invoice and
 * grouped on the server (lib/billing/client-invoice-breakdown-rules.ts).
 */
import Link from "next/link";
import type { InvoiceBreakdown } from "@/lib/billing/client-invoice-breakdown-rules";
import { groupCountLabel } from "@/lib/billing/client-invoice-breakdown-rules";
import type { InvoiceClean } from "@/lib/billing/client-invoice-breakdown";
import { shortCalendarDay } from "@/lib/billing/client-portal-money";
import { formatAud } from "@/components/v2/client/money/money-format";

const ROW = "flex items-baseline justify-between gap-3 py-2 text-[0.8125rem]";

export function InvoiceBreakdownList({ breakdown, label }: { breakdown: InvoiceBreakdown; label: string }) {
  return (
    <dl aria-label={label} className="divide-y divide-[hsl(var(--e-border))]">
      {breakdown.groups ? (
        breakdown.groups.map((group) => (
          <div key={group.key} className={ROW}>
            <dt className="min-w-0">
              <span className="font-[550]">{group.label}</span>
              {groupCountLabel(group) ? <span className="text-[hsl(var(--e-muted-foreground))]"> · {groupCountLabel(group)}</span> : null}
            </dt>
            <dd className="e-tnum shrink-0">{formatAud(group.amount)}</dd>
          </div>
        ))
      ) : (
        <div className={ROW}>
          <dt className="text-[hsl(var(--e-muted-foreground))]">The line by line detail is on the invoice PDF.</dt>
          <dd />
        </div>
      )}
      {breakdown.gst !== null ? (
        <div className={ROW}>
          <dt className="text-[hsl(var(--e-muted-foreground))]">GST</dt>
          <dd className="e-tnum shrink-0">{formatAud(breakdown.gst)}</dd>
        </div>
      ) : null}
      <div className={`${ROW} font-[600]`}>
        <dt>{breakdown.gst !== null ? "Total, GST included" : "Total"}</dt>
        <dd className="e-tnum shrink-0">{formatAud(breakdown.total)}</dd>
      </div>
    </dl>
  );
}

/** The cleans an invoice bills. Each links to the clean's own page (report and photos) when the portal shows jobs. */
export function InvoiceCleanList({ cleans, linkToJobs }: { cleans: readonly InvoiceClean[]; linkToJobs: boolean }) {
  if (cleans.length === 0) return null;
  return (
    <ul aria-label="Cleans on this invoice" className="divide-y divide-[hsl(var(--e-border))]">
      {cleans.map((clean) => (
        <li key={clean.jobId} className="flex min-h-11 items-center justify-between gap-3 py-2 text-[0.8125rem]">
          <span className="min-w-0">
            <span className="font-[550]">{clean.propertyName}</span>
            <span className="text-[hsl(var(--e-muted-foreground))]"> · {shortCalendarDay(clean.day)}</span>
          </span>
          {linkToJobs ? (
            <Link
              href={`/v2/client/jobs/${encodeURIComponent(clean.jobId)}`}
              aria-label={`See the clean at ${clean.propertyName} on ${shortCalendarDay(clean.day)}`}
              className="inline-flex min-h-11 shrink-0 items-center font-[600] text-[hsl(var(--e-primary))] underline-offset-2 hover:underline"
            >
              See clean
            </Link>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

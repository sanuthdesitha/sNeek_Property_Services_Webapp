import { requireSession } from "@/lib/auth/session";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { getPortalInvoiceSummary } from "@/lib/billing/portal-invoice-summary";
import { getClientInvoiceBreakdown } from "@/lib/billing/client-invoice-breakdown";
import { InvoiceBreakdownList, InvoiceCleanList } from "@/components/v2/client/money/invoice-breakdown";

const date = (value: Date | null) => value
  ? new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", dateStyle: "medium" }).format(value)
  : "Not specified";

export async function InvoiceSummaryPage({ id, portal }: { id: string; portal: "admin" | "client" }) {
  let invoice;
  try {
    invoice = await getPortalInvoiceSummary(id, portal);
  } catch (error) {
    if (error instanceof Error && error.message === "UNAUTHORIZED") redirect("/v2/login");
    if (error instanceof Error && error.message === "FORBIDDEN") notFound();
    throw error;
  }
  if (!invoice) notFound();
  const allowClientDownload = portal === "client" && (await requireSession()).user.role === "CLIENT" && ["APPROVED", "SENT", "PART_PAID", "PARTIALLY_PAID", "PAID"].includes(invoice.status);
  // The client's own view shows what the invoice is made of and the cleans it bills.
  // A failed read leaves the summary as it was.
  const breakdown = portal === "client" && invoice.clientId
    ? await getClientInvoiceBreakdown(invoice.clientId, invoice.id).catch(() => null)
    : null;
  const period = invoice.periodStart || invoice.periodEnd
    ? `${date(invoice.periodStart)} - ${date(invoice.periodEnd)}`
    : "Not specified";
  const href = portal === "admin" ? "/v2/admin/finance?tab=invoices" : "/v2/client/finance";
  return <div className="space-y-6">
    <Link href={href} className="inline-flex min-h-11 items-center gap-2 rounded px-2 text-sm focus-visible:outline focus-visible:outline-2">
      <ArrowLeft className="h-4 w-4" aria-hidden="true" />Invoices
    </Link>
    <header className="border-b border-[hsl(var(--e-border))] pb-4">
      <p className="mb-2 text-xs font-medium">{invoice.kind === "CREDIT_NOTE" ? "Credit note" : "Invoice"}</p>
      <h1 className="break-words text-2xl font-semibold">{invoice.invoiceNumber}</h1>
      {invoice.kind === "CREDIT_NOTE" && invoice.creditsInvoice ? (
        <p className="mt-1 text-sm">Credits invoice {invoice.creditsInvoice.invoiceNumber}</p>
      ) : null}
      <p className="mt-2 text-sm">{invoice.status.replace(/_/g, " ")}</p>
    </header>
    {allowClientDownload ? <section className="space-y-3 rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] bg-[hsl(var(--e-surface))] p-4 sm:p-6 text-sm text-[hsl(var(--e-foreground))]"><h2 className="font-semibold">Your invoice document</h2><a className="inline-flex min-h-11 items-center justify-center rounded-[var(--e-radius)] bg-[hsl(var(--e-accent-portal))] px-4 py-2 font-medium text-[hsl(var(--e-accent-portal-foreground))] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2" href={`/api/client/invoices/${encodeURIComponent(invoice.id)}/pdf`}>Download invoice PDF</a><p className="max-w-2xl leading-relaxed text-[hsl(var(--e-muted-foreground))]">You can upload this PDF as a bill in your own Xero account and review its details there. This download does not connect to or import into your Xero account.</p><a className="inline-flex min-h-11 items-center underline" href="https://central.xero.com/s/article/Upload-bills-into-Xero" target="_blank" rel="noopener noreferrer">Xero: upload bills</a></section> : null}
    <dl className="grid grid-cols-1 gap-x-8 gap-y-6 sm:grid-cols-2">
      <div><dt className="text-sm text-[hsl(var(--e-muted-foreground))]">{invoice.kind === "CREDIT_NOTE" ? "Credit total" : "Invoice total"}</dt><dd className="mt-1 text-xl font-semibold">{new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(Number(invoice.totalAmount))}</dd></div>
      <div><dt className="text-sm text-[hsl(var(--e-muted-foreground))]">Service period</dt><dd className="mt-1 text-sm">{period}</dd></div>
      <div><dt className="text-sm text-[hsl(var(--e-muted-foreground))]">Created</dt><dd className="mt-1 text-sm">{date(invoice.createdAt)}</dd></div>
      <div><dt className="text-sm text-[hsl(var(--e-muted-foreground))]">Sent</dt><dd className="mt-1 text-sm">{invoice.sentAt ? date(invoice.sentAt) : "Not sent"}</dd></div>
    </dl>
    {breakdown ? (
      <section aria-labelledby="invoice-parts" className="rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] bg-[hsl(var(--e-surface))] p-4 sm:p-6">
        <h2 id="invoice-parts" className="text-sm font-semibold">What this {invoice.kind === "CREDIT_NOTE" ? "credit note" : "invoice"} is made of</h2>
        <div className="mt-2"><InvoiceBreakdownList breakdown={breakdown} label="Invoice parts" /></div>
      </section>
    ) : null}
    {breakdown && breakdown.cleanList.length > 0 ? (
      <section aria-labelledby="invoice-cleans" className="rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] bg-[hsl(var(--e-surface))] p-4 sm:p-6">
        <h2 id="invoice-cleans" className="text-sm font-semibold">Cleans on this invoice</h2>
        {invoice.showJobLinks ? <p className="mt-1 text-sm text-[hsl(var(--e-muted-foreground))]">Open a clean to see its report and photos.</p> : null}
        <div className="mt-2"><InvoiceCleanList cleans={breakdown.cleanList} linkToJobs={invoice.showJobLinks === true} /></div>
      </section>
    ) : null}
  </div>;
}

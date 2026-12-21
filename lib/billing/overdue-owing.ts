/**
 * What is still owing on the overdue client invoices.
 *
 * One read for the Today tab and the client-invoice figures, so both show the
 * same amount. "Overdue" is the list's own rule (`overdueWhere`: sent or
 * part-paid, past the due day printed on the PDF, not fully credited); the
 * amount is `summarizeReceivables` (total less payments and approved or sent
 * credit notes). Nothing is recomputed in a component.
 */
import { db } from "@/lib/db";
import { creditedAmountOf, REDUCING_CREDIT_NOTES_SELECT, summarizeReceivables } from "@/lib/finance/receivables";
import { overdueWhere } from "./client-invoice-list";

type ClientInvoiceListContext = Parameters<typeof overdueWhere>[0];

export type OverdueOwing = { count: number; amount: number };

export async function getOverdueOwing(context: ClientInvoiceListContext): Promise<OverdueOwing> {
  const rows = await db.clientInvoice.findMany({
    where: overdueWhere(context),
    select: { totalAmount: true, paidAmount: true, creditNotes: REDUCING_CREDIT_NOTES_SELECT },
  });
  const summary = summarizeReceivables(
    rows.map((row) => ({ totalAmount: row.totalAmount, paidAmount: row.paidAmount, creditedAmount: creditedAmountOf(row.creditNotes) })),
  );
  return { count: summary.outstandingCount, amount: summary.outstandingAud };
}

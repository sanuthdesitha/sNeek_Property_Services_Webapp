import "server-only";
/**
 * Reads one issued invoice's lines for the client's own view and groups them
 * (lib/billing/client-invoice-breakdown-rules.ts).
 *
 * The caller has already decided the client may see this invoice (the portal
 * finance overview or `getPortalInvoiceSummary`, which apply the client and
 * property scope). This read still filters by the client and never returns a
 * draft or void invoice, so a wrong id returns null rather than someone else's
 * lines.
 */
import { ClientInvoiceStatus } from "@prisma/client";
import { db } from "@/lib/db";
import { buildInvoiceBreakdown, type InvoiceBreakdown } from "./client-invoice-breakdown-rules";

export interface InvoiceClean {
  jobId: string;
  propertyName: string;
  /** The stored calendar day of the clean, "2026-12-03". */
  day: string;
}

export interface ClientInvoiceBreakdown extends InvoiceBreakdown {
  invoiceId: string;
  cleanList: InvoiceClean[];
}

export async function getClientInvoiceBreakdown(clientId: string, invoiceId: string): Promise<ClientInvoiceBreakdown | null> {
  const invoice = await db.clientInvoice.findFirst({
    where: { id: invoiceId, clientId, status: { notIn: [ClientInvoiceStatus.DRAFT, ClientInvoiceStatus.VOID] } },
    select: {
      id: true,
      subtotal: true,
      gstAmount: true,
      totalAmount: true,
      gstEnabled: true,
      lines: {
        select: {
          jobId: true,
          lineTotal: true,
          category: true,
          propertyId: true,
          job: { select: { id: true, scheduledDate: true, property: { select: { id: true, name: true } } } },
        },
        orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      },
    },
  });
  if (!invoice) return null;

  // A manual line names its property by id only; read those names once.
  const manualPropertyIds = Array.from(
    new Set(invoice.lines.flatMap((line) => (!line.job && line.propertyId ? [line.propertyId] : []))),
  );
  const manualProperties = manualPropertyIds.length
    ? await db.property.findMany({ where: { id: { in: manualPropertyIds }, clientId }, select: { id: true, name: true } })
    : [];
  const manualNames = new Map(manualProperties.map((property) => [property.id, property.name]));

  const breakdown = buildInvoiceBreakdown(
    invoice.lines.map((line) => {
      const propertyId = line.job?.property.id ?? (line.propertyId && manualNames.has(line.propertyId) ? line.propertyId : null);
      return {
        jobId: line.jobId,
        lineTotal: line.lineTotal,
        category: line.category,
        propertyId,
        propertyName: line.job?.property.name ?? (propertyId ? manualNames.get(propertyId) ?? null : null),
      };
    }),
    invoice,
  );

  const cleans = new Map<string, InvoiceClean>();
  for (const line of invoice.lines) {
    if (!line.job || cleans.has(line.job.id)) continue;
    cleans.set(line.job.id, {
      jobId: line.job.id,
      propertyName: line.job.property.name,
      day: line.job.scheduledDate.toISOString().slice(0, 10),
    });
  }
  const cleanList = Array.from(cleans.values()).sort((a, b) => a.day.localeCompare(b.day) || a.propertyName.localeCompare(b.propertyName));
  return { ...breakdown, invoiceId: invoice.id, cleanList };
}

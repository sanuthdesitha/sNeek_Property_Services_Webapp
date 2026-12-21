import Link from "next/link";
import { Role } from "@prisma/client";
import { laundryTaskScope } from "@/lib/laundry/teams";
import { requireRole } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { getAppSettings } from "@/lib/settings";
import { isLaundryModuleEnabled } from "@/lib/portal-access";
import { InvoicesPanel } from "@/components/v2/laundry/invoices-panel";
import { LaundryInvoiceSend } from "@/components/v2/laundry/laundry-invoice-send";
import { LaundryPdfDisclosure } from "@/components/v2/laundry/laundry-pdf-disclosure";
import { EAlert, EPageHeader } from "@/components/v2/ui/primitives";

export const metadata = { title: "Invoices · Estate laundry" };
export const dynamic = "force-dynamic";

/**
 * The laundry team sends its invoice to the office here (2026-12-21, board
 * "Laundry invoices"); the earlier PDF tool sits under it. Office viewers keep
 * the PDF tool and are pointed to Invoices and payments › Laundry invoices.
 */
export default async function LaundryInvoicesRoutePage() {
  const session = await requireRole([Role.LAUNDRY, Role.ADMIN, Role.OPS_MANAGER]);
  // The property picker lists only properties this viewer serves.
  const scope = await laundryTaskScope(session.user);
  const isSender = session.user.role === Role.LAUNDRY;
  const canSend = isSender && isLaundryModuleEnabled(await getAppSettings(), "invoices");

  const properties = await db.property
    .findMany({
      where: { laundryTasks: { some: {} }, isActive: true, ...(scope.propertyId ? { id: scope.propertyId } : {}) },
      select: { id: true, name: true, suburb: true },
      orderBy: [{ name: "asc" }],
      take: 1000,
    })
    .catch(() => [] as Array<{ id: string; name: string; suburb: string }>);

  return (
    <div className="space-y-6">
      <EPageHeader
        eyebrow="Billing"
        title="Invoices"
        description={isSender ? "Check the period, then send your invoice to the office." : "Generate and review laundry invoices by property."}
      />
      {canSend ? (
        <>
          {session.impersonation ? (
            <EAlert tone="info" title="You are testing as this person">
              You can look at the invoice, but only they can send it.
            </EAlert>
          ) : null}
          <LaundryInvoiceSend />
          <LaundryPdfDisclosure properties={properties} />
        </>
      ) : isSender ? (
        <EAlert tone="info" title="Invoices are switched off">Ask the office if you need to send an invoice.</EAlert>
      ) : (
        <>
          <EAlert tone="info" title="The laundry team sends its invoices from here">
            Check and approve them in{" "}
            <Link className="font-[600] underline" href="/v2/admin/finance?tab=laundry-invoices">
              Invoices and payments › Laundry invoices
            </Link>
            .
          </EAlert>
          <InvoicesPanel properties={properties} />
        </>
      )}
    </div>
  );
}

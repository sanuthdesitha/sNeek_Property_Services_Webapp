/**
 * "Cleaners have not sent an invoice" on the Today tab. Its read builds every
 * payee's forecast, so it streams on its own: the rest of the tab does not
 * wait for it, and a failure here says so in its own row.
 */
import * as React from "react";
import { getNotSentCleaners } from "@/lib/finance/money-today";
import { MONEY_BASE } from "@/lib/finance/money-today-rules";
import { aud } from "@/components/v2/admin/pay-records/format";
import { QueueRow } from "./money-today";

function dayMonth(isoDate: string): string {
  const [, month, day] = isoDate.split("-").map(Number);
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${day} ${names[month - 1] ?? ""}`.trim();
}

function StatusRow({ children, alert = false }: { children: React.ReactNode; alert?: boolean }) {
  return (
    <li role={alert ? "alert" : "status"} className="px-4 py-3.5 text-[0.8125rem] text-[hsl(var(--e-text-secondary))]">
      {children}
    </li>
  );
}

async function NotSentRowBody() {
  const notSent = await getNotSentCleaners().catch((error) => {
    console.error("[money-today] cleaners without an invoice could not be read", error);
    return null;
  });
  if (notSent === null) {
    return <StatusRow alert>Who has not sent an invoice could not be checked. Open Cleaner invoices, Predicted, to see.</StatusRow>;
  }
  if (notSent.count === 0) return null;
  return (
    <QueueRow
      row={{
        count: notSent.count,
        title: notSent.count === 1 ? "Cleaner has not sent an invoice" : "Cleaners have not sent an invoice",
        detail: `${dayMonth(notSent.start)} to ${dayMonth(notSent.end)}. They have jobs in the period and no invoice for it.`,
        amount: notSent.expectedAmount,
        action: "See who",
        href: `${MONEY_BASE}?tab=cleaner-invoices&view=predicted`,
      }}
      amountText={`About ${aud(notSent.expectedAmount)}`}
    />
  );
}

export function NotSentRow() {
  return (
    <React.Suspense fallback={<StatusRow>Checking who has not sent an invoice…</StatusRow>}>
      <NotSentRowBody />
    </React.Suspense>
  );
}

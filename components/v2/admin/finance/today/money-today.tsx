/**
 * The "Today" tab of Invoices and payments (2026-12-20, board "Admin invoices
 * and payments, today"): what needs the office, then money in and money out.
 * Server component. Every figure is read and summed by lib/finance/money-today;
 * nothing is computed here. Each queue row is one link to the list already
 * filtered, so nothing is sent or approved from this screen.
 */
import * as React from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { EButton, ECard, EEyebrow } from "@/components/v2/ui/primitives";
import { EToneNotice } from "@/components/v2/ui/tone-band";
import { aud } from "@/components/v2/admin/pay-records/format";
import type { MoneyToday } from "@/lib/finance/money-today";
import {
  failedMoneyParts,
  MONEY_BASE,
  moneyTodayRows,
  type CleanerMoneyToday,
  type ClientMoneyToday,
  type MoneyTodayRow,
} from "@/lib/finance/money-today-rules";

function invoices(count: number): string {
  return `${count} ${count === 1 ? "invoice" : "invoices"}`;
}

export function QueueRow({ row, amountText }: { row: Omit<MoneyTodayRow, "key">; amountText?: string }) {
  const amount = amountText ?? (row.amount === null ? null : aud(row.amount));
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3.5">
      <span aria-hidden className="e-numeral w-9 shrink-0 text-center text-[1.375rem] text-[hsl(var(--e-foreground))]">
        {row.count}
      </span>
      <div className="min-w-0 flex-1 basis-[12rem]">
        <p className="text-[0.9375rem] font-[600] text-[hsl(var(--e-foreground))]">
          <span className="sr-only">{row.count} </span>
          {row.title}
        </p>
        <p className="text-[0.8125rem] text-[hsl(var(--e-text-secondary))]">{row.detail}</p>
      </div>
      <div className="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-3">
        {amount ? <span className="e-numeral e-tnum text-[1rem] text-[hsl(var(--e-foreground))]">{amount}</span> : null}
        <EButton asChild size="sm" variant="outline">
          <Link href={row.href}>
            {row.action} <ChevronRight aria-hidden className="h-3.5 w-3.5" />
          </Link>
        </EButton>
      </div>
    </li>
  );
}

function MoneyLine({ label, note, amount, href }: { label: string; note: string; amount: number; href: string }) {
  return (
    <li className="flex items-center justify-between gap-3 py-2.5">
      <div className="min-w-0">
        <Link
          href={href}
          className="text-[0.875rem] font-[550] text-[hsl(var(--e-foreground))] underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--e-ring))]"
        >
          {label}
        </Link>
        <p className="text-[0.75rem] text-[hsl(var(--e-text-secondary))]">{note}</p>
      </div>
      <span className="e-tnum shrink-0 text-[0.9375rem] font-[600] text-[hsl(var(--e-foreground))]">{aud(amount)}</span>
    </li>
  );
}

function MoneyCard({
  eyebrow,
  headline,
  headlineNote,
  children,
  footer,
}: {
  eyebrow: string;
  headline: string;
  headlineNote: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <ECard className="p-4 sm:p-5">
      <EEyebrow>{eyebrow}</EEyebrow>
      <p className="mt-1.5 flex flex-wrap items-baseline gap-x-2">
        <span className="e-numeral text-[1.75rem] text-[hsl(var(--e-foreground))]">{headline}</span>
        <span className="text-[0.875rem] text-[hsl(var(--e-text-secondary))]">{headlineNote}</span>
      </p>
      <ul className="mt-2 divide-y divide-[hsl(var(--e-border))]">{children}</ul>
      {footer ? <div className="mt-3">{footer}</div> : null}
    </ECard>
  );
}

function monthName(monthStart: string): string {
  const month = Number(monthStart.slice(5, 7));
  return ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"][month - 1] ?? "this month";
}

function MoneyIn({ clients }: { clients: ClientMoneyToday }) {
  return (
    <MoneyCard eyebrow="Money in · clients" headline={aud(clients.owed.amount)} headlineNote="owed">
      <MoneyLine label="Sent, not due yet" note={invoices(clients.notDue.count)} amount={clients.notDue.amount} href={`${MONEY_BASE}?tab=invoices&status=SENT`} />
      <MoneyLine label="Overdue" note={invoices(clients.overdue.count)} amount={clients.overdue.amount} href={`${MONEY_BASE}?tab=invoices&status=overdue`} />
      <MoneyLine
        label={`Paid in ${monthName(clients.paidThisMonth.monthStart)}`}
        note={`${invoices(clients.paidThisMonth.count)}, as recorded here`}
        amount={clients.paidThisMonth.amount}
        href={`${MONEY_BASE}?tab=invoices&status=PAID`}
      />
    </MoneyCard>
  );
}

function MoneyOut({ cleaners, canOpenPayRuns }: { cleaners: CleanerMoneyToday; canOpenPayRuns: boolean }) {
  return (
    <MoneyCard
      eyebrow="Money out · cleaners"
      headline={aud(cleaners.toPay.amount)}
      headlineNote="to pay"
      footer={
        canOpenPayRuns ? (
          <EButton asChild size="sm" variant="outline">
            <Link href={`${MONEY_BASE}?tab=payroll`}>Open pay runs</Link>
          </EButton>
        ) : null
      }
    >
      <MoneyLine
        label="Cleaner invoices approved"
        note={`${invoices(cleaners.toPay.count)}, not recorded as paid`}
        amount={cleaners.toPay.amount}
        href={`${MONEY_BASE}?tab=cleaner-invoices&view=submitted&status=APPROVED`}
      />
      <MoneyLine
        label="Waiting for your check"
        note={`${cleaners.toCheck.count} cleaner ${cleaners.toCheck.count === 1 ? "invoice" : "invoices"}, not in the amount to pay`}
        amount={cleaners.toCheck.amount}
        href={`${MONEY_BASE}?tab=cleaner-invoices&view=submitted&status=SUBMITTED`}
      />
    </MoneyCard>
  );
}

/**
 * "Laundry invoices to check" (2026-12-21). Null when the viewer may not see
 * laundry invoices; "failed" when the count could not be read.
 */
export type LaundryTodayPart = { state: "ok"; count: number; amount: number } | { state: "failed" } | null;

export function laundryTodayRow(part: LaundryTodayPart): Omit<MoneyTodayRow, "key"> | null {
  if (!part || part.state !== "ok" || part.count === 0) return null;
  return {
    count: part.count,
    title: part.count === 1 ? "Laundry invoice to check" : "Laundry invoices to check",
    detail: "Sent by the laundry team from its portal. Check each against the returns we recorded.",
    amount: part.amount,
    action: "Check",
    href: "/v2/admin/finance?tab=laundry-invoices&stage=SUBMITTED",
  };
}

export function MoneyTodayView({
  today,
  canOpenPayRuns,
  notSent,
  laundry = null,
}: {
  today: MoneyToday;
  canOpenPayRuns: boolean;
  /** The streamed "have not sent an invoice" row, or null when the viewer may not see cleaner invoices. */
  notSent: React.ReactNode;
  laundry?: LaundryTodayPart;
}) {
  const rows = moneyTodayRows(today);
  const laundryRow = laundryTodayRow(laundry);
  const failed = [...failedMoneyParts(today), ...(laundry?.state === "failed" ? ["laundry invoices"] : [])];
  return (
    <div className="space-y-5">
      {failed.length > 0 ? (
        <EToneNotice tone="problem" title="Some figures could not be read">
          The {failed.join(" and ")} figures could not be read, so they are left out. Nothing is shown as zero. Reload the page to try again.
        </EToneNotice>
      ) : null}

      <section aria-labelledby="money-today-queue">
        <h3 id="money-today-queue" className="e-display-sm">Needs you today</h3>
        <p className="mb-3 text-[0.8125rem] text-[hsl(var(--e-text-secondary))]">
          Most urgent first. Each row opens the list already filtered.
        </p>
        <ECard className="overflow-hidden p-0">
          <ul aria-labelledby="money-today-queue" className="divide-y divide-[hsl(var(--e-border))]">
            {rows.map((row) => (
              <QueueRow key={row.key} row={row} />
            ))}
            {laundryRow ? <QueueRow row={laundryRow} /> : null}
            {notSent}
            {rows.length === 0 && !laundryRow ? (
              <li className="px-4 py-3.5 text-[0.875rem] text-[hsl(var(--e-text-secondary))]">
                {failed.length > 0
                  ? "Nothing is waiting in the figures that could be read."
                  : "No invoice, payment or pay change is waiting for you."}
              </li>
            ) : null}
          </ul>
        </ECard>
      </section>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {today.clients.state === "ok" ? <MoneyIn clients={today.clients.value} /> : null}
        {today.cleaners.state === "ok" ? <MoneyOut cleaners={today.cleaners.value} canOpenPayRuns={canOpenPayRuns} /> : null}
      </div>
    </div>
  );
}

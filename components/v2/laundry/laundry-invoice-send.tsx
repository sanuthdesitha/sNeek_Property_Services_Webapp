"use client";

/**
 * Laundry portal › Invoices: the laundry team's invoice to the office (board
 * "Laundry invoices", approved 2026-12-21).
 *
 * The invoice is made from our records: every run returned in the period at
 * the price recorded at drop-off. The team checks the period and sends; the
 * server works the runs out again and refuses if they changed. A failed send
 * keeps its request key, so "Send" again never makes a second invoice.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { ECard, EButton, EAlert } from "@/components/v2/ui/primitives";
import { EPill, type EPillTone } from "@/components/v2/ui/pill";
import { EInput } from "@/components/v2/admin/estate-kit";
import type { LaundryInvoiceDraft, SentLaundryInvoice } from "@/lib/laundry/laundry-invoices";
import { LAUNDRY_INVOICE_STAGE_LABEL, type LaundryInvoiceStage } from "@/lib/laundry/laundry-invoice-rules";
import { bagWords, laundryDayRange, laundryMoney } from "./laundry-day-range";

type Period = { startDay: string; endDay: string };

type LoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; draft: LaundryInvoiceDraft };

type SendState =
  | { status: "idle" }
  | { status: "confirm" }
  | { status: "sending" }
  | { status: "failed"; message: string; changed: boolean }
  | { status: "sent"; invoice: SentLaundryInvoice };

const LOAD_FAILED = "Your invoice could not be loaded.";
const SEND_FAILED = "The invoice was not sent. Nothing was saved; try again.";

export const STAGE_TONE: Record<LaundryInvoiceStage, EPillTone> = {
  SUBMITTED: "info",
  APPROVED: "gold",
  RETURNED: "warn",
  PAID: "ok",
};

function newRequestKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `ln-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function returnWords(count: number): string {
  return `${count} return${count === 1 ? "" : "s"}`;
}

function pickupWords(count: number): string {
  return `${count} pickup${count === 1 ? "" : "s"}`;
}

function PeriodEditor({
  period,
  today,
  disabled,
  onApply,
  onCancel,
}: {
  period: Period;
  today: string;
  disabled: boolean;
  onApply: (next: Period) => void;
  onCancel: () => void;
}) {
  const [startDay, setStartDay] = useState(period.startDay);
  const [endDay, setEndDay] = useState(period.endDay);
  return (
    <form
      className="flex flex-wrap items-end gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        onApply({ startDay, endDay });
      }}
    >
      <label className="grid gap-1 text-[0.75rem] font-[600] text-[hsl(var(--e-text-secondary))]">
        From
        <EInput type="date" value={startDay} max={today} disabled={disabled} onChange={(event) => setStartDay(event.target.value)} required />
      </label>
      <label className="grid gap-1 text-[0.75rem] font-[600] text-[hsl(var(--e-text-secondary))]">
        To
        <EInput type="date" value={endDay} max={today} disabled={disabled} onChange={(event) => setEndDay(event.target.value)} required />
      </label>
      <EButton type="submit" size="sm" disabled={disabled}>Show this period</EButton>
      <EButton type="button" size="sm" variant="ghost" disabled={disabled} onClick={onCancel}>Cancel</EButton>
    </form>
  );
}

function SentList({ sent }: { sent: SentLaundryInvoice[] }) {
  return (
    <section aria-labelledby="laundry-sent-heading" className="space-y-2">
      <h2 id="laundry-sent-heading" className="e-display-sm">Sent invoices</h2>
      {sent.length === 0 ? (
        <p className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">You have not sent an invoice from here yet.</p>
      ) : (
        <ECard className="overflow-hidden">
          <ul className="divide-y divide-[hsl(var(--e-border))]">
            {sent.map((invoice) => (
              <li key={invoice.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 px-4 py-3">
                <div className="min-w-0">
                  <p className="text-[0.875rem] font-[600]">{invoice.invoiceNumber}</p>
                  <p className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">
                    {laundryDayRange(invoice.periodStartDay, invoice.periodEndDay)} · {returnWords(invoice.runCount)}
                  </p>
                  {invoice.status === "RETURNED" && invoice.returnNote ? (
                    <p className="mt-1 text-[0.8125rem]">
                      <span className="font-[600]">Office note:</span> {invoice.returnNote}
                    </p>
                  ) : null}
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-[0.875rem] font-[600] tabular-nums">{laundryMoney(invoice.totalAmount)}</span>
                  <EPill tone={STAGE_TONE[invoice.status]}>{LAUNDRY_INVOICE_STAGE_LABEL[invoice.status]}</EPill>
                </div>
              </li>
            ))}
          </ul>
        </ECard>
      )}
      <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
        A sent invoice is not edited. If the office sends one back, its returns go on your next invoice.
      </p>
    </section>
  );
}

export function LaundryInvoiceSend() {
  const [period, setPeriod] = useState<Period | null>(null);
  const [editing, setEditing] = useState(false);
  const [load, setLoad] = useState<LoadState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [send, setSend] = useState<SendState>({ status: "idle" });
  // One key per checked invoice: kept through a failed send, replaced when the invoice changes.
  const requestKey = useRef<string>(newRequestKey());

  useEffect(() => {
    const controller = new AbortController();
    setLoad({ status: "loading" });
    const query = period ? `?startDay=${encodeURIComponent(period.startDay)}&endDay=${encodeURIComponent(period.endDay)}` : "";
    (async () => {
      try {
        const response = await fetch(`/api/laundry/invoices${query}`, { cache: "no-store", signal: controller.signal });
        const body = (await response.json().catch(() => null)) as (LaundryInvoiceDraft & { error?: string }) | null;
        if (controller.signal.aborted) return;
        if (!response.ok || !body?.summary) {
          setLoad({ status: "error", message: body?.error ?? LOAD_FAILED });
          return;
        }
        requestKey.current = newRequestKey();
        setLoad({ status: "ready", draft: body });
      } catch {
        if (!controller.signal.aborted) setLoad({ status: "error", message: LOAD_FAILED });
      }
    })();
    return () => controller.abort();
  }, [period, attempt]);

  const reload = useCallback(() => {
    setSend({ status: "idle" });
    setAttempt((value) => value + 1);
  }, []);

  const busy = send.status === "sending";

  async function submit(draft: LaundryInvoiceDraft) {
    setSend({ status: "sending" });
    try {
      const response = await fetch("/api/laundry/invoices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          startDay: draft.startDay,
          endDay: draft.endDay,
          taskIds: draft.summary.billable.map((run) => run.taskId),
          expectedTotal: draft.summary.total,
          requestKey: requestKey.current,
        }),
      });
      const body = (await response.json().catch(() => null)) as { invoice?: SentLaundryInvoice; error?: string } | null;
      if (!response.ok || !body?.invoice) {
        setSend({ status: "failed", message: body?.error ?? SEND_FAILED, changed: response.status === 409 });
        return;
      }
      setSend({ status: "sent", invoice: body.invoice });
      setPeriod(null);
      setAttempt((value) => value + 1);
    } catch {
      setSend({ status: "failed", message: SEND_FAILED, changed: false });
    }
  }

  if (load.status === "loading" && !period) {
    return <p role="status" className="text-[0.875rem] text-[hsl(var(--e-muted-foreground))]">Loading your invoice…</p>;
  }

  const draft = load.status === "ready" ? load.draft : null;
  const summary = draft?.summary ?? null;

  return (
    <div className="space-y-6">
      {send.status === "sent" ? (
        <EAlert tone="success" title={`${send.invoice.invoiceNumber} sent to the office`}>
          {laundryMoney(send.invoice.totalAmount)} for {laundryDayRange(send.invoice.periodStartDay, send.invoice.periodEndDay)}. It is listed under Sent invoices.
        </EAlert>
      ) : null}

      <ECard className="space-y-4 p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-[0.75rem] font-[600] uppercase tracking-wide text-[hsl(var(--e-muted-foreground))]">Period</p>
            <p className="text-[1rem] font-[600]">
              {draft ? laundryDayRange(draft.startDay, draft.endDay, "long") : period ? laundryDayRange(period.startDay, period.endDay, "long") : "—"}
            </p>
          </div>
          {!editing ? (
            <EButton type="button" size="sm" variant="outline" disabled={busy || !draft} onClick={() => setEditing(true)}>
              Change
            </EButton>
          ) : null}
        </div>
        {editing && draft ? (
          <PeriodEditor
            period={{ startDay: draft.startDay, endDay: draft.endDay }}
            today={draft.todayKey}
            disabled={busy}
            onCancel={() => setEditing(false)}
            onApply={(next) => {
              setEditing(false);
              setSend({ status: "idle" });
              setPeriod(next);
            }}
          />
        ) : null}

        {load.status === "loading" ? (
          <p role="status" className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">Loading this period…</p>
        ) : null}
        {load.status === "error" ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-[0.8125rem] text-[hsl(var(--e-danger))]">
            <span>{load.message}</span>
            <EButton type="button" size="sm" variant="outline" onClick={reload}>Try again</EButton>
          </div>
        ) : null}

        {summary && load.status === "ready" ? (
          <>
            <div>
              <p className="text-[0.75rem] font-[600] uppercase tracking-wide text-[hsl(var(--e-muted-foreground))]">Returned in this period</p>
              <p className="text-[0.875rem] text-[hsl(var(--e-text-secondary))]">
                {returnWords(summary.billable.length)} · {bagWords(summary.bags, summary.runsWithoutBagCount)}
              </p>
            </div>
            {summary.groups.length === 0 ? (
              <p className="text-[0.875rem] text-[hsl(var(--e-muted-foreground))]">No returns with a price in this period, so there is nothing to invoice.</p>
            ) : (
              <ul aria-label="Returns by property" className="divide-y divide-[hsl(var(--e-border))] rounded-[var(--e-radius-md)] border border-[hsl(var(--e-border))]">
                {summary.groups.map((group) => (
                  <li key={group.propertyId} className="flex items-start justify-between gap-3 px-3 py-2.5">
                    <div className="min-w-0">
                      <p className="truncate text-[0.875rem] font-[600]">{group.propertyName}</p>
                      <p className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">
                        {bagWords(group.bags, group.runsWithoutBagCount)} · {returnWords(group.runs)}
                      </p>
                    </div>
                    <span className="text-[0.875rem] font-[600] tabular-nums">{laundryMoney(group.amount)}</span>
                  </li>
                ))}
              </ul>
            )}
            {summary.groups.length > 0 ? (
              <>
                <div className="flex items-center justify-between border-t border-[hsl(var(--e-border))] pt-3">
                  <span className="text-[0.875rem] font-[600]">Invoice total</span>
                  <span className="text-[1.125rem] font-[700] tabular-nums">{laundryMoney(summary.total)}</span>
                </div>
                <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
                  Each return is billed at the price recorded when it was dropped off.
                </p>
              </>
            ) : null}

            {summary.unpriced.length > 0 ? (
              <EAlert tone="warning" title={`${returnWords(summary.unpriced.length)} with no price recorded`}>
                {summary.unpriced.map((run) => run.propertyName).filter((name, index, all) => all.indexOf(name) === index).join(", ")}. These are not on this
                invoice. Ask the office to record the price, then they can go on a later invoice.
              </EAlert>
            ) : null}
            {draft && draft.notReturned.runs > 0 ? (
              <EAlert tone="info" title={`${pickupWords(draft.notReturned.runs)} not returned yet`}>
                {bagWords(draft.notReturned.bags, draft.notReturned.runsWithoutBagCount)} picked up in this period. They are added once marked returned.
              </EAlert>
            ) : null}

            {send.status === "failed" ? (
              <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-[0.8125rem] text-[hsl(var(--e-danger))]">
                <span>{send.message}</span>
                {send.changed ? (
                  <EButton type="button" size="sm" variant="outline" onClick={reload}>Check again</EButton>
                ) : null}
              </div>
            ) : null}

            {draft && summary.billable.length > 0 ? (
              send.status === "confirm" || send.status === "sending" || (send.status === "failed" && !send.changed) ? (
                <div className="space-y-3 rounded-[var(--e-radius-md)] border border-[hsl(var(--e-border-strong))] p-3">
                  <p className="text-[0.875rem]">
                    Send an invoice for <strong>{laundryMoney(summary.total)}</strong> covering {returnWords(summary.billable.length)} from{" "}
                    {laundryDayRange(draft.startDay, draft.endDay, "long")}? A sent invoice is not edited; the office can send it back.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <EButton type="button" disabled={busy} onClick={() => submit(draft)}>
                      {busy ? "Sending…" : send.status === "failed" ? "Send again" : "Send to the office"}
                    </EButton>
                    <EButton type="button" variant="ghost" disabled={busy} onClick={() => setSend({ status: "idle" })}>
                      Not yet
                    </EButton>
                  </div>
                </div>
              ) : send.status !== "failed" ? (
                <EButton type="button" className="w-full sm:w-auto" disabled={editing} onClick={() => setSend({ status: "confirm" })}>
                  Review and send
                </EButton>
              ) : null
            ) : null}
          </>
        ) : null}
      </ECard>

      {draft ? <SentList sent={draft.sent} /> : null}
    </div>
  );
}

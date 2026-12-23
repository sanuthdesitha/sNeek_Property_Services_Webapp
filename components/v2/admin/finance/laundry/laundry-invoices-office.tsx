"use client";

/**
 * Invoices and payments › Laundry invoices (board "Admin laundry invoices",
 * approved 2026-12-21).
 *
 * The laundry team sends each invoice from its portal. Here the office checks
 * each line against the run as recorded now, then approves it (asked to
 * confirm when something changed), sends it back with a note, or records the
 * payment. Approving and recording payment are for administrators.
 */
import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ECard, EButton, EAlert } from "@/components/v2/ui/primitives";
import { EPill } from "@/components/v2/ui/pill";
import { EChipTabs, EInput, ETableShell, ETextarea } from "@/components/v2/admin/estate-kit";
import { STAGE_TONE } from "@/components/v2/laundry/laundry-invoice-send";
import { tourTarget } from "@/lib/tutorials/targets";
import { bagWords, laundryDayRange, laundryMoney } from "@/components/v2/laundry/laundry-day-range";
import {
  LAUNDRY_INVOICE_STAGE_LABEL,
  LAUNDRY_LINE_DIFFERENCE_LABEL,
  type LaundryInvoiceAction,
} from "@/lib/laundry/laundry-invoice-rules";
import type {
  OfficeLaundryFigures,
  OfficeLaundryFilter,
  OfficeLaundryInvoiceDetail,
  OfficeLaundryInvoiceRow,
} from "@/lib/laundry/laundry-invoices";

type ListState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; figures: OfficeLaundryFigures; rows: OfficeLaundryInvoiceRow[] };

type DetailState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; invoice: OfficeLaundryInvoiceDetail };

type SaveState =
  | { status: "idle" }
  | { status: "saving"; action: LaundryInvoiceAction }
  | { status: "failed"; message: string; mismatchCount?: number };

const FILTER_LABEL: Record<OfficeLaundryFilter, string> = {
  SUBMITTED: "To check",
  APPROVED: "Approved",
  RETURNED: "Sent back",
  PAID: "Paid",
  ALL: "All",
};

const FILTER_ORDER: OfficeLaundryFilter[] = ["SUBMITTED", "APPROVED", "RETURNED", "PAID", "ALL"];

function sydneyToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

function sentOn(iso: string): string {
  return new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", day: "numeric", month: "short" }).format(new Date(iso));
}

function filterHref(filter: OfficeLaundryFilter): string {
  return `/v2/admin/finance?tab=laundry-invoices&stage=${filter}`;
}

function nextStepLabel(row: OfficeLaundryInvoiceRow, isAdmin: boolean): string {
  if (row.status === "SUBMITTED") return "Check";
  if (row.status === "APPROVED" && isAdmin) return "Record payment";
  return "View";
}

function Figure({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <ECard className="p-4">
      <p className="text-[0.6875rem] font-[600] uppercase tracking-[0.14em] text-[hsl(var(--e-muted-foreground))]">{label}</p>
      <p className="mt-1 text-[1.25rem] font-[700] tabular-nums">{value}</p>
      <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">{note}</p>
    </ECard>
  );
}

function invoiceWords(count: number): string {
  return `${count} invoice${count === 1 ? "" : "s"}`;
}

function Figures({ figures }: { figures: OfficeLaundryFigures }) {
  const month = new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", month: "long" }).format(new Date());
  return (
    <section aria-label="Laundry invoice figures" className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <Figure label="To check" value={laundryMoney(figures.toCheck.amount)} note={`${invoiceWords(figures.toCheck.count)} sent by the laundry`} />
      <Figure
        label="Approved, not paid"
        value={laundryMoney(figures.approvedNotPaid.amount)}
        note={`${invoiceWords(figures.approvedNotPaid.count)}. Approving does not pay`}
      />
      <Figure label="Sent back" value={String(figures.sentBack)} note="Waiting for the laundry to send a new one" />
      <Figure
        label={`Paid in ${month}`}
        value={laundryMoney(figures.paidThisMonth.amount)}
        note={`${invoiceWords(figures.paidThisMonth.count)}, as recorded here`}
      />
    </section>
  );
}

function InvoiceCheck({
  invoiceId,
  isAdmin,
  onChanged,
}: {
  invoiceId: string;
  isAdmin: boolean;
  onChanged: () => void;
}) {
  const [detail, setDetail] = useState<DetailState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [save, setSave] = useState<SaveState>({ status: "idle" });
  const [note, setNote] = useState("");
  const [confirmMismatch, setConfirmMismatch] = useState(false);
  const [paidDay, setPaidDay] = useState(sydneyToday);
  const [reference, setReference] = useState("");
  const headingId = useId();

  // A different invoice starts with empty drafts.
  useEffect(() => {
    setNote("");
    setConfirmMismatch(false);
    setPaidDay(sydneyToday());
    setReference("");
    setSave({ status: "idle" });
  }, [invoiceId]);

  useEffect(() => {
    const controller = new AbortController();
    setDetail({ status: "loading" });
    (async () => {
      try {
        const response = await fetch(`/api/admin/laundry-invoices/${encodeURIComponent(invoiceId)}`, { cache: "no-store", signal: controller.signal });
        const body = (await response.json().catch(() => null)) as (OfficeLaundryInvoiceDetail & { error?: string }) | null;
        if (controller.signal.aborted) return;
        if (!response.ok || !body?.lines) {
          setDetail({ status: "error", message: body?.error ?? "This invoice could not be loaded." });
          return;
        }
        setDetail({ status: "ready", invoice: body });
      } catch {
        if (!controller.signal.aborted) setDetail({ status: "error", message: "This invoice could not be loaded." });
      }
    })();
    return () => controller.abort();
  }, [invoiceId, attempt]);

  const saving = save.status === "saving";

  async function act(action: LaundryInvoiceAction, invoice: OfficeLaundryInvoiceDetail) {
    setSave({ status: "saving", action });
    try {
      const response = await fetch(`/api/admin/laundry-invoices/${encodeURIComponent(invoice.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          expectedStatus: invoice.status,
          ...(action === "return" ? { note } : {}),
          ...(action === "approve" ? { confirmMismatch } : {}),
          ...(action === "pay" ? { paidDay, reference } : {}),
        }),
      });
      const body = (await response.json().catch(() => null)) as { error?: string; mismatchCount?: number } | null;
      if (!response.ok) {
        // Drafts are kept so the office can fix and try again.
        setSave({ status: "failed", message: body?.error ?? "Nothing was changed. Try again.", mismatchCount: body?.mismatchCount });
        return;
      }
      setSave({ status: "idle" });
      setAttempt((value) => value + 1);
      onChanged();
    } catch {
      setSave({ status: "failed", message: "Nothing was changed. Try again." });
    }
  }

  if (detail.status === "loading") {
    return <p role="status" className="p-4 text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">Loading the invoice…</p>;
  }
  if (detail.status === "error") {
    return (
      <div role="alert" className="flex flex-wrap items-center justify-between gap-2 p-4 text-[0.8125rem] text-[hsl(var(--e-danger))]">
        <span>{detail.message}</span>
        <EButton type="button" size="sm" variant="outline" onClick={() => setAttempt((value) => value + 1)}>Try again</EButton>
      </div>
    );
  }

  const invoice = detail.invoice;
  const mismatched = invoice.lines.filter((line) => line.differences.length > 0);

  return (
    <section aria-labelledby={headingId} className="space-y-4 p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 id={headingId} className="e-display-sm">{invoice.invoiceNumber}</h3>
          <p className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">
            {invoice.senderName} · {laundryDayRange(invoice.periodStartDay, invoice.periodEndDay)} · sent {sentOn(invoice.submittedAt)}
          </p>
        </div>
        <EPill tone={STAGE_TONE[invoice.status]}>{LAUNDRY_INVOICE_STAGE_LABEL[invoice.status]}</EPill>
      </div>

      <ul aria-label="Returns on this invoice" className="divide-y divide-[hsl(var(--e-border))] rounded-[var(--e-radius-md)] border border-[hsl(var(--e-border))]">
        {invoice.lines.map((line) => (
          <li key={line.id} className="flex items-start justify-between gap-3 px-3 py-2.5">
            <div className="min-w-0">
              <p className="truncate text-[0.875rem] font-[600]">{line.propertyName}</p>
              <p className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">
                Returned {sentOn(line.droppedAt)} · {line.bagCount === null ? "no bag count" : `${line.bagCount} bag${line.bagCount === 1 ? "" : "s"}`}
              </p>
              {line.differences.length > 0 ? (
                <ul className="mt-1 space-y-0.5">
                  {line.differences.map((difference) => (
                    <li key={difference} className="text-[0.75rem] font-[600] text-[hsl(var(--e-band-attention-fg))]">
                      {LAUNDRY_LINE_DIFFERENCE_LABEL[difference]}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-1 text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">Matches our records</p>
              )}
            </div>
            <span className="text-[0.875rem] font-[600] tabular-nums">{laundryMoney(line.amount)}</span>
          </li>
        ))}
      </ul>
      <div className="flex items-center justify-between">
        <span className="text-[0.875rem] font-[600]">Invoice total · {bagWords(invoice.bagCount, invoice.runsWithoutBagCount)}</span>
        <span className="text-[1.125rem] font-[700] tabular-nums">{laundryMoney(invoice.totalAmount)}</span>
      </div>

      {mismatched.length > 0 ? (
        <EAlert tone="warning" title={`${mismatched.length} return${mismatched.length === 1 ? " does" : "s do"} not match our records now`}>
          Each is marked above. Check the run before approving, or send the invoice back with a note.
        </EAlert>
      ) : null}
      {invoice.status === "RETURNED" && invoice.returnNote ? (
        <EAlert tone="info" title="Sent back">{invoice.returnNote}</EAlert>
      ) : null}
      {invoice.status === "PAID" ? (
        <p className="text-[0.8125rem] text-[hsl(var(--e-text-secondary))]">
          Paid on {invoice.paidDay ? laundryDayRange(invoice.paidDay, invoice.paidDay, "long") : "a day not recorded"}
          {invoice.paymentReference ? ` · reference ${invoice.paymentReference}` : ""}
        </p>
      ) : null}
      {invoice.approvedWithMismatch && invoice.status !== "SUBMITTED" ? (
        <p className="text-[0.8125rem] text-[hsl(var(--e-text-secondary))]">Approved while some returns did not match.</p>
      ) : null}

      {invoice.status === "SUBMITTED" ? (
        <div className="space-y-3">
          <label className="grid gap-1 text-[0.75rem] font-[600] text-[hsl(var(--e-text-secondary))]">
            Note to the laundry (needed to send back)
            <ETextarea value={note} maxLength={1000} disabled={saving} onChange={(event) => setNote(event.target.value)} />
          </label>
          {isAdmin && mismatched.length > 0 ? (
            <label className="flex items-start gap-2 text-[0.8125rem]">
              <input type="checkbox" className="mt-0.5 h-4 w-4" checked={confirmMismatch} disabled={saving} onChange={(event) => setConfirmMismatch(event.target.checked)} />
              <span>Approve anyway: I checked the returns that do not match.</span>
            </label>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {isAdmin ? (
              <EButton type="button" disabled={saving || (mismatched.length > 0 && !confirmMismatch)} onClick={() => act("approve", invoice)}>
                {save.status === "saving" && save.action === "approve" ? "Approving…" : `Approve ${laundryMoney(invoice.totalAmount)}`}
              </EButton>
            ) : null}
            <EButton type="button" variant="outline" disabled={saving || note.trim().length < 3} onClick={() => act("return", invoice)}>
              {save.status === "saving" && save.action === "return" ? "Sending back…" : "Send back"}
            </EButton>
          </div>
          <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
            {isAdmin
              ? "Approving does not pay. Use Record payment once the transfer is made. Who approved, sent back or paid is kept on the invoice."
              : "An administrator approves laundry invoices. You can send one back with a note."}
          </p>
        </div>
      ) : null}

      {invoice.status === "APPROVED" && isAdmin ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-end gap-3">
            <label className="grid gap-1 text-[0.75rem] font-[600] text-[hsl(var(--e-text-secondary))]">
              Paid on
              <EInput type="date" value={paidDay} max={sydneyToday()} disabled={saving} onChange={(event) => setPaidDay(event.target.value)} />
            </label>
            <label className="grid min-w-[12rem] flex-1 gap-1 text-[0.75rem] font-[600] text-[hsl(var(--e-text-secondary))]">
              Payment reference (optional)
              <EInput value={reference} maxLength={120} disabled={saving} onChange={(event) => setReference(event.target.value)} />
            </label>
          </div>
          <EButton type="button" disabled={saving || !paidDay} onClick={() => act("pay", invoice)}>
            {save.status === "saving" ? "Recording…" : `Record payment of ${laundryMoney(invoice.totalAmount)}`}
          </EButton>
        </div>
      ) : null}

      {save.status === "failed" ? (
        <p role="alert" className="text-[0.8125rem] text-[hsl(var(--e-danger))]">{save.message}</p>
      ) : null}
    </section>
  );
}

export function LaundryInvoicesOffice({ filter, isAdmin }: { filter: OfficeLaundryFilter; isAdmin: boolean }) {
  const router = useRouter();
  const [list, setList] = useState<ListState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const checkRef = useRef<HTMLDivElement>(null);

  // The check opens under the list on narrower screens: bring it into view.
  useEffect(() => {
    if (selectedId) checkRef.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  }, [selectedId]);

  useEffect(() => {
    setSelectedId(null);
  }, [filter]);

  useEffect(() => {
    const controller = new AbortController();
    setList((current) => (current.status === "ready" ? current : { status: "loading" }));
    (async () => {
      try {
        const response = await fetch(`/api/admin/laundry-invoices?status=${filter}`, { cache: "no-store", signal: controller.signal });
        const body = (await response.json().catch(() => null)) as { figures?: OfficeLaundryFigures; rows?: OfficeLaundryInvoiceRow[]; error?: string } | null;
        if (controller.signal.aborted) return;
        if (!response.ok || !body?.figures || !Array.isArray(body.rows)) {
          setList({ status: "error", message: body?.error ?? "Laundry invoices could not be loaded." });
          return;
        }
        setList({ status: "ready", figures: body.figures, rows: body.rows });
      } catch {
        if (!controller.signal.aborted) setList({ status: "error", message: "Laundry invoices could not be loaded." });
      }
    })();
    return () => controller.abort();
  }, [filter, attempt]);

  return (
    <div {...tourTarget("admin.finance.laundry.list")} className="space-y-4">
      {list.status === "ready" ? <Figures figures={list.figures} /> : null}
      <div>
        <h3 className="e-display-sm">Laundry invoices</h3>
        <p className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">
          The laundry makes and sends each invoice from its own portal, from the returns we recorded. Check it, then approve it or send it back.
          A sent invoice is never edited; a correction is a new invoice.
        </p>
      </div>
      <EChipTabs
        tabs={FILTER_ORDER.map((key) => ({ key, label: FILTER_LABEL[key], href: filterHref(key), active: key === filter }))}
      />
      {list.status === "loading" ? (
        <p role="status" className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">Loading laundry invoices…</p>
      ) : null}
      {list.status === "error" ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-[0.8125rem] text-[hsl(var(--e-danger))]">
          <span>{list.message}</span>
          <EButton type="button" size="sm" variant="outline" onClick={() => setAttempt((value) => value + 1)}>Try again</EButton>
        </div>
      ) : null}
      {list.status === "ready" && list.rows.length === 0 ? (
        <p className="text-[0.875rem] text-[hsl(var(--e-muted-foreground))]">
          {filter === "SUBMITTED" ? "No laundry invoices are waiting to be checked." : "No laundry invoices here."}
        </p>
      ) : null}
      {list.status === "ready" && list.rows.length > 0 ? (
        <div className="grid gap-4 2xl:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
          <ECard className="min-w-0 overflow-hidden">
            <ETableShell
              phoneStack
              headers={[
                { label: "Invoice" },
                { label: "Laundry" },
                { label: "Period" },
                { label: "Bags", align: "right" },
                { label: "Stage" },
                { label: "Amount", align: "right" },
                { label: <span className="sr-only">Next step</span> },
              ]}
            >
              {list.rows.map((row) => (
                <tr key={row.id} aria-selected={row.id === selectedId} className={row.id === selectedId ? "bg-[hsl(var(--e-primary-soft))]" : undefined}>
                  <td className="px-4 py-3 font-[600]">{row.invoiceNumber}</td>
                  <td className="px-4 py-3">{row.senderName}</td>
                  <td className="px-4 py-3">{laundryDayRange(row.periodStartDay, row.periodEndDay)}</td>
                  <td className="px-4 py-3 text-right tabular-nums">
                    {row.bagCount}
                    {row.runsWithoutBagCount > 0 ? <span className="text-[hsl(var(--e-muted-foreground))]"> +{row.runsWithoutBagCount} not counted</span> : null}
                  </td>
                  <td className="px-4 py-3">
                    <EPill tone={STAGE_TONE[row.status]}>{LAUNDRY_INVOICE_STAGE_LABEL[row.status]}</EPill>
                  </td>
                  <td className="px-4 py-3 text-right font-[600] tabular-nums">{laundryMoney(row.totalAmount)}</td>
                  <td className="px-4 py-3 text-right">
                    <EButton type="button" size="sm" variant={row.status === "SUBMITTED" ? "primary" : "outline"} onClick={() => setSelectedId(row.id)}>
                      {nextStepLabel(row, isAdmin)}
                      <span className="sr-only"> {row.invoiceNumber}</span>
                    </EButton>
                  </td>
                </tr>
              ))}
            </ETableShell>
          </ECard>
          {selectedId ? (
            <div ref={checkRef} className="min-w-0">
              <ECard className="min-w-0">
                <InvoiceCheck
                  invoiceId={selectedId}
                  isAdmin={isAdmin}
                  onChanged={() => {
                    setAttempt((value) => value + 1);
                    // The tab count and the Today row are read by the page.
                    router.refresh();
                  }}
                />
              </ECard>
            </div>
          ) : (
            <ECard className="hidden p-4 text-[0.8125rem] text-[hsl(var(--e-muted-foreground))] 2xl:block">
              Choose an invoice to check it against our records.
            </ECard>
          )}
        </div>
      ) : null}
    </div>
  );
}

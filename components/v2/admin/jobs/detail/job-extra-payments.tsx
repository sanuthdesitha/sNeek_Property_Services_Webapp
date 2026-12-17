"use client";

/**
 * EXTRA PAYMENTS ON THIS JOB (owner request 2026-12-17): every extra payment a
 * cleaner sent with the job's "+" button, or the office added against the job,
 * with its status, amount and where the client billing stands, in words.
 *
 * Reads GET /api/admin/pay-adjustments?jobId= (the same list the Finance
 * page uses, so the billing sentence matches). Nothing is derived here: the
 * amounts and the billing summary arrive from the server and are only
 * formatted. "Full details" opens the shared pay request details, which holds
 * the decision, edit and client billing tools.
 *
 * Loading, failure and empty are separate states; a refresh keeps the last
 * good list and says it is refreshing. A job change cancels the old read.
 */
import * as React from "react";
import Link from "next/link";
import { EBadge, EButton } from "@/components/v2/ui/primitives";
import { PayRequestDetails } from "@/components/v2/shared/pay-request-details";
import type { ExtraBillingKey, ExtraBillingSummary } from "@/lib/pay-adjustments/billing-summary";

type ExtraPayStatus = "PENDING" | "APPROVED" | "REJECTED";

type JobExtraPayment = {
  id: string;
  title: string | null;
  status: ExtraPayStatus;
  requestedAmount: number | null;
  approvedAmount: number | null;
  requestedAt: string;
  cleaner: { id: string; name: string | null; email: string } | null;
  clientBilling?: ExtraBillingSummary;
};

type ExtraPaymentsState =
  | { kind: "loading" }
  | { kind: "error"; message: string; rows: JobExtraPayment[] | null }
  | { kind: "ready"; rows: JobExtraPayment[]; refreshing: boolean };

const STATUS_TONE: Record<ExtraPayStatus, "warning" | "success" | "danger"> = {
  PENDING: "warning",
  APPROVED: "success",
  REJECTED: "danger",
};

const STATUS_LABEL: Record<ExtraPayStatus, string> = {
  PENDING: "Waiting for decision",
  APPROVED: "Approved",
  REJECTED: "Declined",
};

const BILLING_TONE: Record<ExtraBillingKey, "success" | "info" | "warning" | "neutral"> = {
  ON_INVOICE: "success",
  ON_DRAFT: "info",
  WAITING: "info",
  NOT_CHARGED: "warning",
  NOT_APPROVED: "neutral",
};

const MUTED = "text-[hsl(var(--e-muted-foreground))]";

function formatAud(value: number | null): string | null {
  if (value == null || !Number.isFinite(Number(value))) return null;
  return new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(Number(value));
}

function shownAmount(row: JobExtraPayment): string {
  const amount = row.status === "APPROVED" ? row.approvedAmount ?? row.requestedAmount : row.requestedAmount;
  return formatAud(amount) ?? "Amount not recorded";
}

function useJobExtraPayments(jobId: string) {
  const [state, setState] = React.useState<ExtraPaymentsState>({ kind: "loading" });
  const [version, setVersion] = React.useState(0);

  React.useEffect(() => {
    const controller = new AbortController();
    setState((prev) => (prev.kind === "ready" ? { ...prev, refreshing: true } : { kind: "loading" }));
    (async () => {
      try {
        const res = await fetch(`/api/admin/pay-adjustments?jobId=${encodeURIComponent(jobId)}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const body: unknown = await res.json().catch(() => null);
        if (controller.signal.aborted) return;
        if (!res.ok || !Array.isArray(body)) {
          const message =
            body && typeof body === "object" && typeof (body as { error?: unknown }).error === "string"
              ? String((body as { error: string }).error)
              : "Extra payments could not be loaded.";
          setState((prev) => ({ kind: "error", message, rows: prev.kind === "ready" ? prev.rows : null }));
          return;
        }
        setState({ kind: "ready", rows: body as JobExtraPayment[], refreshing: false });
      } catch {
        if (controller.signal.aborted) return;
        setState((prev) => ({
          kind: "error",
          message: "Extra payments could not be loaded.",
          rows: prev.kind === "ready" ? prev.rows : null,
        }));
      }
    })();
    return () => controller.abort();
  }, [jobId, version]);

  const reload = React.useCallback(() => setVersion((value) => value + 1), []);
  return { state, reload };
}

function ExtraPaymentRow({ row, onChanged }: { row: JobExtraPayment; onChanged: () => void }) {
  const cleanerName = row.cleaner?.name?.trim() || row.cleaner?.email || "Cleaner";
  const billing = row.clientBilling;
  return (
    <li className="space-y-1 border-t border-[hsl(var(--e-border))] pt-2 first:border-t-0 first:pt-0">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-[550] [overflow-wrap:anywhere]">{row.title || "Extra payment"}</p>
          <p className={MUTED}>{cleanerName}</p>
        </div>
        <span className="shrink-0 font-[600] tabular-nums">{shownAmount(row)}</span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <EBadge tone={STATUS_TONE[row.status]} soft>{STATUS_LABEL[row.status]}</EBadge>
        {billing && billing.key !== "NOT_APPROVED" ? (
          <EBadge tone={BILLING_TONE[billing.key]} soft>{billing.label}</EBadge>
        ) : null}
      </div>
      {billing && billing.key !== "NOT_APPROVED" ? (
        <p className={`${MUTED} [overflow-wrap:anywhere]`}>
          {billing.sentence}
          {billing.invoiceId ? (
            <>
              {" "}
              <Link
                href={`/v2/admin/finance/invoices/${encodeURIComponent(billing.invoiceId)}`}
                className="text-[hsl(var(--e-accent-portal))] hover:underline"
              >
                Open invoice
              </Link>
            </>
          ) : null}
        </p>
      ) : null}
      <PayRequestDetails key={row.id} requestId={row.id} onChanged={onChanged} />
    </li>
  );
}

export function JobExtraPayments({ jobId }: { jobId: string }) {
  const { state, reload } = useJobExtraPayments(jobId);
  const rows = state.kind === "ready" ? state.rows : state.kind === "error" ? state.rows : null;

  return (
    <div className="space-y-2">
      {state.kind === "loading" ? (
        <p className={MUTED} role="status">Loading extra payments…</p>
      ) : null}
      {state.kind === "ready" && state.refreshing ? (
        <p className={MUTED} role="status">Refreshing…</p>
      ) : null}
      {state.kind === "error" ? (
        <div role="alert" className="space-y-1.5">
          <p className="text-[hsl(var(--e-danger))]">
            {state.message}
            {state.rows ? " Showing the last list that loaded." : ""}
          </p>
          <EButton size="sm" variant="outline" onClick={reload}>Try again</EButton>
        </div>
      ) : null}
      {rows && rows.length === 0 ? (
        <p className={MUTED}>No extra payments on this job.</p>
      ) : null}
      {rows && rows.length > 0 ? (
        <ul className="m-0 list-none space-y-2 p-0">
          {rows.map((row) => (
            <ExtraPaymentRow key={row.id} row={row} onChanged={reload} />
          ))}
        </ul>
      ) : null}
    </div>
  );
}

"use client";

/**
 * "Ready to bill by client" under the client-invoice figures (board "Client
 * invoices", approved 2026-12-20).
 *
 * A lazy disclosure: nothing is read until it is opened. The rows are the
 * existing per-client read (GET /api/admin/invoices?view=ready-to-bill,
 * lib/billing/ready-to-bill.ts): finished jobs on no live invoice, with the
 * charges of the jobs that have a rate. "Make invoice" opens the existing
 * new-invoice page with that client chosen; nothing is created here.
 */
import Link from "next/link";
import { useEffect, useId, useState } from "react";
import { ChevronDown } from "lucide-react";
import { ECard, EButton } from "@/components/v2/ui/primitives";
import { EPill } from "@/components/v2/ui/pill";
import { cn } from "@/lib/utils";
import { tourTarget } from "@/lib/tutorials/targets";
import type { ReadyToBillClient, ReadyToBillSummary } from "@/lib/billing/ready-to-bill";
import { money } from "./invoice-model";

type PanelState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; clients: ReadyToBillClient[] };

const LOAD_FAILED = "The clients to bill could not be loaded.";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function dayParts(day: string): { date: number; month: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return null;
  const month = Number(match[2]);
  const date = Number(match[3]);
  return month >= 1 && month <= 12 && date >= 1 && date <= 31 ? { date, month } : null;
}

/** "1 to 14 Dec", "28 Nov to 4 Dec", "14 Dec"; null when the days were not read. */
export function readyDayRange(first: string | null | undefined, last: string | null | undefined): string | null {
  const from = first ? dayParts(first) : null;
  const to = last ? dayParts(last) : null;
  if (!from || !to) return null;
  const end = `${to.date} ${MONTHS[to.month - 1]}`;
  if (first === last) return end;
  return from.month === to.month ? `${from.date} to ${end}` : `${from.date} ${MONTHS[from.month - 1]} to ${end}`;
}

function jobsWords(count: number): string {
  return `${count} finished job${count === 1 ? "" : "s"}`;
}

export function makeInvoiceHref(clientId: string): string {
  return `/v2/admin/finance/invoices/new?kind=jobs&clientId=${encodeURIComponent(clientId)}`;
}

function ClientRow({ client }: { client: ReadyToBillClient }) {
  const range = readyDayRange(client.firstDay, client.lastDay);
  const allUnrated = client.unratedJobs >= client.jobs;
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3">
      <div className="min-w-0">
        <p className="truncate text-[0.875rem] font-[600]">{client.clientName}</p>
        <p className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">
          {[jobsWords(client.jobs), range, allUnrated ? null : money(client.total)].filter(Boolean).join(" · ")}
        </p>
        {client.unratedJobs > 0 ? (
          <p className="mt-1">
            <EPill tone="warn">
              {client.unratedJobs} job{client.unratedJobs === 1 ? " has" : "s have"} no rate
            </EPill>
            <span className="ml-2 text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">Not in the amount. Set the rate when you make the invoice.</span>
          </p>
        ) : null}
      </div>
      <EButton asChild size="sm" variant="outline">
        <Link href={makeInvoiceHref(client.clientId)}>Make invoice</Link>
      </EButton>
    </li>
  );
}

export function ReadyToBillPanel({ reloadToken }: { reloadToken: number }) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<PanelState>({ status: "idle" });
  const [attempt, setAttempt] = useState(0);
  const regionId = useId();

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setState({ status: "loading" });
    (async () => {
      try {
        const response = await fetch("/api/admin/invoices?view=ready-to-bill", { cache: "no-store", signal: controller.signal });
        const body = (await response.json().catch(() => null)) as (ReadyToBillSummary & { error?: string }) | null;
        if (controller.signal.aborted) return;
        if (!response.ok || !Array.isArray(body?.byClient)) {
          setState({ status: "error", message: body?.error ?? LOAD_FAILED });
          return;
        }
        setState({ status: "ready", clients: body.byClient });
      } catch {
        if (!controller.signal.aborted) setState({ status: "error", message: LOAD_FAILED });
      }
    })();
    return () => controller.abort();
  }, [open, reloadToken, attempt]);

  return (
    <ECard {...tourTarget("admin.finance.invoices.ready")} className="overflow-hidden">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={regionId}
        onClick={() => setOpen((value) => !value)}
        className="flex min-h-11 w-full items-center justify-between gap-3 px-4 py-2.5 text-left text-[0.875rem] font-[600] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[hsl(var(--e-primary))]"
      >
        <span>Ready to bill, by client</span>
        <ChevronDown aria-hidden="true" className={cn("h-4 w-4 shrink-0 transition-transform", open && "rotate-180")} />
      </button>
      {open ? (
        <div id={regionId} className="border-t border-[hsl(var(--e-border))]">
          {state.status === "loading" || state.status === "idle" ? (
            <p role="status" className="px-4 py-3 text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">Loading the clients to bill…</p>
          ) : null}
          {state.status === "error" ? (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-[0.8125rem] text-[hsl(var(--e-danger))]">
              <span>{state.message}</span>
              <EButton type="button" size="sm" variant="outline" onClick={() => setAttempt((value) => value + 1)}>Try again</EButton>
            </div>
          ) : null}
          {state.status === "ready" && state.clients.length === 0 ? (
            <p className="px-4 py-3 text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">No finished jobs are waiting to be invoiced.</p>
          ) : null}
          {state.status === "ready" && state.clients.length > 0 ? (
            <ul aria-label="Clients with finished jobs to bill" className="divide-y divide-[hsl(var(--e-border))]">
              {state.clients.map((client) => <ClientRow key={client.clientId} client={client} />)}
            </ul>
          ) : null}
        </div>
      ) : null}
    </ECard>
  );
}

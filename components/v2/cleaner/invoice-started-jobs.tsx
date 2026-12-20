"use client";

/**
 * Started and paused jobs on the payee's new invoice (owner request
 * 2026-12-20; approved boards "Cleaner new invoice" and "Paused jobs popup").
 *
 * - Started jobs are on the invoice for the time recorded so far.
 * - Paused jobs are added only when the payee ticks them in the popup, which
 *   opens before a PDF is generated.
 * - Finishing the job and sending its form is compulsory, and that is said
 *   every time; it never stops the invoice being sent.
 *
 * No amount is added up here. Group totals come from the preview
 * (`workSummary`) and the popup's total is asked of the preview route.
 */
import { useEffect, useState } from "react";
import { EButton } from "@/components/v2/ui/primitives";
import { EModal } from "@/components/v2/admin/estate-kit";
import { ECheckbox } from "@/components/v2/cleaner/fields";
import { EToneNotice, ETonePill } from "@/components/v2/ui/tone-band";

export type InvoiceWorkGroup = "FINISHED" | "STARTED" | "PAUSED";

export type PausedJobChoice = {
  jobId: string;
  date: string;
  property: string;
  jobType: string;
  recordedHours: number;
  amount: number;
};

export type InvoiceWorkSummary = {
  finished: { count: number; amount: number };
  started: { count: number; amount: number };
  pausedAdded: { count: number; amount: number };
  pausedNotAdded: number;
};

function money(value: number): string {
  return `$${Number(value ?? 0).toFixed(2)}`;
}

function jobsWord(count: number): string {
  return `${count} job${count === 1 ? "" : "s"}`;
}

/** "1 h 20 min" from decimal hours. */
export function recordedTimeText(hours: number): string {
  const totalMinutes = Math.max(0, Math.round(Number(hours ?? 0) * 60));
  const wholeHours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (wholeHours === 0) return `${minutes} min`;
  return minutes === 0 ? `${wholeHours} h` : `${wholeHours} h ${minutes} min`;
}

/** The compulsory rule. Shown whenever any job in the period is unfinished. */
export function FinishJobsNotice() {
  return (
    <EToneNotice tone="attention" title="Finish every job and submit its form" role="note">
      This is compulsory. You can still send this invoice now. The office sees which jobs are not finished.
    </EToneNotice>
  );
}

export function WorkStatePill({ state }: { state: InvoiceWorkGroup }) {
  if (state === "FINISHED") return null;
  return <ETonePill tone="attention">{state === "PAUSED" ? "Paused, added by you" : "Started, not finished"}</ETonePill>;
}

const GROUP_TEXT: Record<InvoiceWorkGroup, { title: string; hint: string | null }> = {
  FINISHED: { title: "Finished", hint: null },
  STARTED: {
    title: "Started, not finished",
    hint: "Included because you started them. Paid for the time recorded so far. The rest is paid on a later invoice, once the job is finished.",
  },
  PAUSED: {
    title: "Paused, added by you",
    hint: "Paid for the time recorded so far. The rest is paid on a later invoice, once the job is finished.",
  },
};

export function JobGroupHeading({ group, count, amount }: { group: InvoiceWorkGroup; count: number; amount: number }) {
  const text = GROUP_TEXT[group];
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="text-[0.8125rem] font-[650] text-[hsl(var(--e-foreground))]">{text.title}</h3>
        <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
          {jobsWord(count)} · <span className="e-numeral">{money(amount)}</span>
        </p>
      </div>
      {text.hint ? <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">{text.hint}</p> : null}
    </div>
  );
}

/** Paused jobs that are not on the invoice, with the way to add them. */
export function PausedJobsCard({ count, onChoose, disabled }: { count: number; onChoose: () => void; disabled?: boolean }) {
  if (count === 0) return null;
  return (
    <div className="rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] bg-[hsl(var(--e-surface-raised))] p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="text-[0.8125rem] font-[650] text-[hsl(var(--e-foreground))]">Paused</h3>
        <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">{jobsWord(count)} · not added</p>
      </div>
      <p className="mt-1 text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
        Paused jobs are only added if you choose them. You are asked before you send.
      </p>
      <div className="mt-2.5">
        <EButton type="button" size="sm" variant="outline" onClick={onChoose} disabled={disabled}>
          Choose paused jobs
        </EButton>
      </div>
    </div>
  );
}

/** Finished / started / paused lines above the send buttons. */
export function WorkSummaryLines({ summary, total }: { summary: InvoiceWorkSummary; total: number }) {
  const lines: Array<{ label: string; value: string }> = [
    { label: "Finished jobs", value: money(summary.finished.amount) },
    { label: "Started, not finished", value: money(summary.started.amount) },
    { label: "Paused jobs added", value: summary.pausedAdded.count > 0 ? money(summary.pausedAdded.amount) : "None" },
  ];
  return (
    <dl className="space-y-1 rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] bg-[hsl(var(--e-surface-raised))] p-3 text-[0.8125rem]">
      {lines.map((line) => (
        <div key={line.label} className="flex items-baseline justify-between gap-3">
          <dt className="text-[hsl(var(--e-muted-foreground))]">{line.label}</dt>
          <dd className="e-numeral">{line.value}</dd>
        </div>
      ))}
      <div className="flex items-baseline justify-between gap-3 border-t border-[hsl(var(--e-border))] pt-1.5 font-[650]">
        <dt>Invoice total</dt>
        <dd className="e-numeral">{money(total)}</dd>
      </div>
    </dl>
  );
}

type TotalState =
  | { kind: "ready"; total: number }
  | { kind: "loading" }
  | { kind: "failed" };

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id));
}

/**
 * The paused-jobs popup. `payload` is the invoice request without the paused
 * choice; the total for the ticked jobs is asked of the preview route, and a
 * late answer for an earlier set of ticks is ignored.
 */
export function PausedJobsDialog({
  open,
  jobs,
  addedIds,
  currentTotal,
  payload,
  willGenerate,
  onConfirm,
  onClose,
}: {
  open: boolean;
  jobs: PausedJobChoice[];
  /** Paused jobs already on the invoice. */
  addedIds: string[];
  /** The invoice total with `addedIds`, from the preview on screen. */
  currentTotal: number;
  payload: Record<string, unknown>;
  /** True when a PDF is generated after this choice. */
  willGenerate: boolean;
  onConfirm: (jobIds: string[]) => void;
  onClose: () => void;
}) {
  const [ticked, setTicked] = useState<string[]>(addedIds);
  const [total, setTotal] = useState<TotalState>({ kind: "ready", total: currentTotal });

  // A fresh popup starts from what is on the invoice now.
  useEffect(() => {
    if (open) setTicked(addedIds);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (sameIds(ticked, addedIds)) {
      setTotal({ kind: "ready", total: currentTotal });
      return;
    }
    const controller = new AbortController();
    setTotal({ kind: "loading" });
    (async () => {
      try {
        const res = await fetch("/api/cleaner/invoice/preview", {
          method: "POST",
          // A read for the total, cancelled whenever the ticks change: it must
          // not show in the global progress bar as a task that failed.
          headers: { "Content-Type": "application/json", "x-progress-toast": "off" },
          body: JSON.stringify({ ...payload, includedPausedJobIds: ticked }),
          signal: controller.signal,
        });
        const body = await res.json().catch(() => null);
        if (controller.signal.aborted) return;
        const value = Number(body?.estimatedPay);
        setTotal(res.ok && Number.isFinite(value) ? { kind: "ready", total: value } : { kind: "failed" });
      } catch {
        if (!controller.signal.aborted) setTotal({ kind: "failed" });
      }
    })();
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, ticked]);

  function toggle(jobId: string) {
    setTicked((prev) => (prev.includes(jobId) ? prev.filter((id) => id !== jobId) : [...prev, jobId]));
  }

  const count = jobs.length;
  const primary =
    ticked.length === 0
      ? willGenerate ? "Continue without paused jobs" : "Add none"
      : `Add ${jobsWord(ticked.length)}${willGenerate ? " and continue" : ""}`;

  return (
    <EModal
      open={open}
      onClose={onClose}
      eyebrow="New invoice"
      title={count === 1 ? "1 job is paused" : `${count} jobs are paused`}
      size="md"
    >
      <div className="space-y-4">
        <p className="text-[0.875rem] text-[hsl(var(--e-muted-foreground))]">
          Tick the ones you want paid on this invoice. Leave the others for a later invoice.
        </p>
        <ul className="space-y-2">
          {jobs.map((job) => {
            const id = `paused-job-${job.jobId}`;
            return (
              <li key={job.jobId}>
                <label
                  htmlFor={id}
                  className="flex cursor-pointer items-start gap-3 rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] bg-[hsl(var(--e-surface))] p-3"
                >
                  <ECheckbox id={id} className="mt-0.5 shrink-0" checked={ticked.includes(job.jobId)} onChange={() => toggle(job.jobId)} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline justify-between gap-3">
                      <span className="min-w-0 break-words text-[0.875rem] font-[550]">{job.property}</span>
                      <span className="e-numeral shrink-0 text-[0.875rem]">{money(job.amount)}</span>
                    </span>
                    <span className="mt-0.5 block text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
                      {job.date} · paused after {recordedTimeText(job.recordedHours)}
                    </span>
                    <span className="mt-0.5 block text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">Not finished · form not sent</span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
        <EToneNotice tone="attention" title="You must still finish these jobs" role="note">
          Completing each job and submitting its form is compulsory. Adding a paused job here does not finish it.
        </EToneNotice>
        <div className="flex items-baseline justify-between gap-3 border-t border-[hsl(var(--e-border))] pt-3 text-[0.875rem] font-[650]">
          <span>Invoice total</span>
          <span className="e-numeral" aria-live="polite">
            {total.kind === "ready" ? money(total.total) : total.kind === "loading" ? "Working it out…" : "Not worked out"}
          </span>
        </div>
        {total.kind === "failed" ? (
          <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
            The total could not be worked out just now. You can still continue: the invoice shows the total before you send.
          </p>
        ) : null}
        <div className="grid gap-2 sm:grid-cols-2">
          <EButton type="button" variant="outline" onClick={onClose}>
            Back to the invoice
          </EButton>
          <EButton type="button" variant="gold" onClick={() => onConfirm(ticked)}>
            {primary}
          </EButton>
        </div>
      </div>
    </EModal>
  );
}

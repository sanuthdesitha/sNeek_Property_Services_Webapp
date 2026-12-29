"use client";

/**
 * Unfinished jobs on a cleaner invoice (board "Office review of a cleaner
 * invoice", 2026-12-20): the notice with the three decisions, the per-line
 * job, form and time cells, and "Hold job".
 *
 * "Hold job" takes an unfinished job off a Submitted invoice; the job goes back
 * to the cleaner for a later invoice. It is stored as an amendment and the
 * cleaner is told. "Approve finished jobs only" holds every unfinished job and
 * then approves. An approved invoice is not rewritten, so neither is offered
 * after approval. The server decides; its refusal is shown as given.
 */
import * as React from "react";
import { useToast } from "@/hooks/use-toast";
import { EButton } from "@/components/v2/ui/primitives";
import { EPill } from "@/components/v2/ui/pill";
import { EToneNotice } from "@/components/v2/ui/tone-band";
import { EConfirmModal } from "@/components/v2/admin/estate-kit";
import type { CleanerInvoiceReview } from "@/lib/cleaner/invoice-review";
import type { CleanerInvoiceLineView, CleanerLineWork } from "@/lib/cleaner/invoice-review-extras";
import { aud, plural } from "../../pay-records/format";

const STATE_LABEL: Record<CleanerLineWork["state"], string> = {
  FINISHED: "Finished",
  IN_PROGRESS: "In progress",
  PAUSED: "Paused",
  WAITING_APPROVAL: "Waiting for approval",
  OTHER: "Not finished",
};

/** "Paused · cleaner added", "Finished since it was sent", "In progress". */
export function workStateText(work: CleanerLineWork): string {
  if (work.state === "FINISHED") return work.partJob ? "Finished since it was sent" : "Finished";
  return work.addedByCleaner ? `${STATE_LABEL[work.state]} · cleaner added` : STATE_LABEL[work.state];
}

/** "Amount changed by the cleaner · office figure $120.00", or null when unchanged. */
export function changedAmountText(work: CleanerLineWork): string | null {
  if (typeof work.officeBaseAmount !== "number") return null;
  return `Amount changed by the cleaner · office figure ${aud(work.officeBaseAmount)}`;
}

export function recordedText(minutes: number | null): string {
  if (minutes === null) return "No time recorded";
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest} min`;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

export function WorkStatePill({ work }: { work: CleanerLineWork }) {
  const open = work.state !== "FINISHED";
  return <EPill tone={open ? "warn" : "ok"}>{workStateText(work)}</EPill>;
}

export function isOpenPartLine(line: CleanerInvoiceLineView): boolean {
  return Boolean(line.work?.partJob && line.work.state !== "FINISHED");
}

export type HoldTarget = { jobIds: string[]; label: string; thenApprove: boolean };

type HoldState = { target: HoldTarget; requestKey: string } | null;

function newKey(): string {
  return `hold-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

async function postJson(url: string, method: "POST" | "PATCH", body: unknown): Promise<{ ok: boolean; error?: string }> {
  try {
    const response = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const json = (await response.json().catch(() => ({}))) as { error?: string };
    return response.ok ? { ok: true } : { ok: false, error: json.error ?? `Request failed (${response.status}).` };
  } catch {
    return { ok: false, error: "Could not reach the server." };
  }
}

/**
 * Runs a hold. The request key is kept while the dialog stays open, so a
 * retry after a lost answer returns the hold already made instead of failing
 * as stale.
 */
export function useHoldJobs(review: CleanerInvoiceReview, onDone: () => void) {
  const { toast } = useToast();
  const { row } = review;
  const [state, setState] = React.useState<HoldState>(null);
  const [busy, setBusy] = React.useState(false);
  // A different invoice starts clean.
  React.useEffect(() => setState(null), [row.id]);

  const ask = React.useCallback((target: HoldTarget) => setState({ target, requestKey: newKey() }), []);
  const close = React.useCallback(() => {
    if (!busy) setState(null);
  }, [busy]);

  const confirm = React.useCallback(async () => {
    if (!state || busy) return;
    setBusy(true);
    const held = await postJson(`/api/admin/cleaner-invoices/${row.id}/hold`, "POST", {
      requestKey: state.requestKey,
      expectedUpdatedAt: row.updatedAt ?? "",
      expectedRevision: row.amendmentCount ?? 0,
      jobIds: state.target.jobIds,
    });
    if (!held.ok) {
      setBusy(false);
      toast({ title: "The job was not held", description: held.error, variant: "destructive" });
      return;
    }
    if (!state.target.thenApprove) {
      setBusy(false);
      setState(null);
      toast({ title: plural(state.target.jobIds.length, "job held", "jobs held"), description: "The cleaner was told. The job goes on a later invoice once it is finished." });
      onDone();
      return;
    }
    const approved = await postJson(`/api/admin/cleaner-invoices/${row.id}`, "PATCH", { status: "APPROVED" });
    setBusy(false);
    setState(null);
    if (approved.ok) toast({ title: "Finished jobs approved", description: "The unfinished jobs were held and go back to the cleaner." });
    else toast({ title: "Held, but not approved", description: `The unfinished jobs were held. The invoice was not approved: ${approved.error} Use Approve to try again.`, variant: "destructive" });
    onDone();
  }, [busy, onDone, row.amendmentCount, row.id, row.updatedAt, state, toast]);

  return { target: state?.target ?? null, busy, ask, close, confirm };
}

export type HoldControls = ReturnType<typeof useHoldJobs>;

export function HoldDialog({ hold, review }: { hold: HoldControls; review: CleanerInvoiceReview }) {
  const { target } = hold;
  if (!target) return null;
  const name = review.row.cleanerName.split(" ")[0] || review.row.cleanerName;
  const count = target.jobIds.length;
  const remaining = review.unfinished?.totalWithoutUnfinished ?? null;
  const approveAll = target.thenApprove;
  return (
    <EConfirmModal
      open
      onClose={hold.close}
      tier="ordinary"
      title={approveAll ? `Approve ${name}'s finished jobs only?` : `Hold ${target.label}?`}
      description={
        approveAll
          ? `${plural(count, "unfinished job is", "unfinished jobs are")} taken off this invoice and ${count === 1 ? "goes" : "go"} back to ${name} for a later invoice. The rest is approved${remaining === null ? "" : ` at ${aud(remaining)}`}. ${name} is told what changed.`
          : `It is taken off this invoice and goes back to ${name}: once the job is finished and the form is submitted, the whole job goes on a later invoice. ${name} is told. The original invoice is kept in the amendment history.`
      }
      confirmLabel={approveAll ? "Hold and approve" : count === 1 ? "Hold job" : "Hold jobs"}
      loading={hold.busy}
      onConfirm={() => void hold.confirm()}
    />
  );
}

/**
 * The notice above the lines. The three decisions are offered only for what
 * this person may do now: a hold while Submitted, approval for an administrator.
 */
export function UnfinishedNotice({
  review,
  canHold,
  canApprove,
  canAskChanges,
  busy,
  onHoldAll,
  onApproveAll,
  onAskChanges,
}: {
  review: CleanerInvoiceReview;
  canHold: boolean;
  canApprove: boolean;
  canAskChanges: boolean;
  busy: boolean;
  onHoldAll: (thenApprove: boolean) => void;
  onApproveAll: () => void;
  onAskChanges: () => void;
}) {
  const summary = review.unfinished;
  if (!summary) return null;
  const name = review.row.cleanerName.split(" ")[0] || review.row.cleanerName;
  const held = summary.held.length;
  if (summary.count === 0 && held === 0) return null;
  return (
    <div className="space-y-2">
      {summary.count > 0 ? (
        <EToneNotice
          tone="attention"
          title={`${plural(summary.count, "job on this invoice is", "jobs on this invoice are")} not finished${summary.amount === null ? "" : ` (${aud(summary.amount)})`}`}
        >
          <p>
            {name} was told that finishing the jobs and submitting the forms is compulsory. Each is paid here for the time recorded so far; the balance goes on a later invoice once the job is finished.
          </p>
          {canHold || canApprove || canAskChanges ? (
            <div className="mt-2.5 flex flex-wrap gap-2">
              {canAskChanges ? <EButton size="sm" variant="outline" disabled={busy} onClick={onAskChanges}>Ask for changes…</EButton> : null}
              {canHold && !canApprove ? <EButton size="sm" variant="outline" disabled={busy} onClick={() => onHoldAll(false)}>Hold all unfinished jobs…</EButton> : null}
              {canHold && canApprove ? (
                <EButton size="sm" variant="outline" disabled={busy} onClick={() => onHoldAll(true)}>
                  Approve finished jobs only{summary.totalWithoutUnfinished === null ? "" : ` · ${aud(summary.totalWithoutUnfinished)}`}…
                </EButton>
              ) : null}
              {canApprove ? <EButton size="sm" variant="primary" disabled={busy} onClick={onApproveAll}>Approve all · {aud(review.row.totalAmount)}…</EButton> : null}
            </div>
          ) : null}
          <p className="mt-2 text-[0.75rem]">
            &ldquo;Hold job&rdquo; takes an unfinished job off this invoice; held jobs go back to {name}. An approved invoice is not rewritten.
          </p>
        </EToneNotice>
      ) : null}
      {held > 0 ? (
        <EToneNotice tone="info" title={`${plural(held, "unfinished job was", "unfinished jobs were")} held by the office`}>
          <ul className="list-disc pl-5">
            {summary.held.map((job) => (
              <li key={`${job.jobId}-${job.revision}`}>{job.description} · {aud(job.amount)} taken off</li>
            ))}
          </ul>
          <p className="mt-1">{held === 1 ? "It goes" : "They go"} on a later invoice once finished. The original lines are in the amendment history.</p>
        </EToneNotice>
      ) : null}
    </div>
  );
}

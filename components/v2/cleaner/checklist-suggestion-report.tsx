"use client";

/**
 * "Suggest a checklist change" for the assigned cleaner (step 5, 2026-12-20):
 * ask the office to add a task at this property, or say a checklist item is
 * not needed here. It is a suggestion only; the office uses or dismisses it on
 * the property's checklist, and nothing changes until they save it.
 *
 * Reads and sends GET/POST /api/cleaner/jobs/[id]/checklist-suggestions.
 * Obsolete reads are aborted and a response for another job is ignored. The
 * draft (choice, text, note, request key) is kept per job while the sheet is
 * closed and after a failed send; a retry re-sends the same request key, so a
 * double tap never sends twice. Changing what is suggested takes a new key.
 */
import * as React from "react";
import { Loader2 } from "lucide-react";
import { EAlert, EBadge, EButton } from "@/components/v2/ui/primitives";
import { EField, EInput, ESelect, ETextarea } from "@/components/v2/cleaner/fields";

const TEXT_MAX = 160;
const NOTE_MAX = 500;

type Item = { id: string; label: string; section: string };
type SentRow = { id: string; action: "HIDE" | "ADD_TASK"; label: string; status: "PENDING" | "ACCEPTED" | "DISMISSED"; createdAt: string };
type View = { jobId: string; items: Item[]; sent: SentRow[]; canSend: boolean };
type Choice = "ADD_TASK" | "HIDE";
type Draft = { action: Choice; text: string; fieldId: string; note: string; requestKey: string };
type Outcome = { kind: "CREATED" | "ALREADY_OPEN" | "REPLAYED"; inInbox: number; queued: number };

const drafts = new Map<string, Draft>();

function newRequestKey(): string {
  const random = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `checklist-${random}`.replace(/[^A-Za-z0-9_-]/g, "");
}

function readDraft(jobId: string): Draft {
  return drafts.get(jobId) ?? { action: "ADD_TASK", text: "", fieldId: "", note: "", requestKey: newRequestKey() };
}

function isView(body: unknown): body is View {
  return Boolean(body) && Array.isArray((body as View).items) && Array.isArray((body as View).sent);
}

const STATUS_TEXT: Record<SentRow["status"], { text: string; tone: "warning" | "success" | "neutral" }> = {
  PENDING: { text: "Waiting for the office", tone: "warning" },
  ACCEPTED: { text: "Added", tone: "success" },
  DISMISSED: { text: "Not taken up", tone: "neutral" },
};

function outcomeText(outcome: Outcome): string {
  if (outcome.kind === "ALREADY_OPEN") return "The office was already asked this and has not decided yet. Nothing was sent twice.";
  if (outcome.kind === "REPLAYED") return "Already sent. Nothing was sent twice.";
  if (outcome.inInbox > 0) return "Sent. It is in the office inbox; the checklist changes only if they use it.";
  if (outcome.queued > 0) return "Sent. The office notice is queued, not delivered yet; the checklist changes only if they use it.";
  return "Sent. No office inbox could be reached, so the office sees it on the property page. The checklist changes only if they use it.";
}

export function ChecklistSuggestionReport({ jobId }: { jobId: string }) {
  const [view, setView] = React.useState<View | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [revision, setRevision] = React.useState(0);
  const [draft, setDraftState] = React.useState<Draft>(() => readDraft(jobId));
  const [sending, setSending] = React.useState(false);
  const [sendError, setSendError] = React.useState<string | null>(null);
  const [outcome, setOutcome] = React.useState<Outcome | null>(null);
  const currentJob = React.useRef(jobId);

  React.useEffect(() => {
    currentJob.current = jobId;
    setDraftState(readDraft(jobId));
    setView(null);
    setOutcome(null);
    setSendError(null);
  }, [jobId]);

  React.useEffect(() => {
    const controller = new AbortController();
    setLoadError(null);
    (async () => {
      try {
        const response = await fetch(`/api/cleaner/jobs/${encodeURIComponent(jobId)}/checklist-suggestions`, { cache: "no-store", signal: controller.signal });
        const body = (await response.json().catch(() => null)) as (View & { error?: string }) | null;
        if (controller.signal.aborted || currentJob.current !== jobId) return;
        if (!response.ok || !isView(body) || body.jobId !== jobId) {
          setLoadError(body?.error ?? `Could not load the checklist (${response.status}).`);
          return;
        }
        setView(body);
      } catch {
        if (!controller.signal.aborted) setLoadError("Could not reach the server.");
      }
    })();
    return () => controller.abort();
  }, [jobId, revision]);

  function setDraft(patch: Partial<Draft>) {
    setDraftState((previous) => {
      const changed = (patch.action !== undefined && patch.action !== previous.action)
        || (patch.text !== undefined && patch.text.trim() !== previous.text.trim())
        || (patch.fieldId !== undefined && patch.fieldId !== previous.fieldId);
      const next = { ...previous, ...patch, requestKey: changed ? newRequestKey() : previous.requestKey };
      drafts.set(jobId, next);
      return next;
    });
    setOutcome(null);
    setSendError(null);
  }

  const item = view?.items.find((row) => row.id === draft.fieldId) ?? null;
  const ready = draft.action === "ADD_TASK" ? draft.text.trim().length >= 3 : item !== null;
  const canSubmit = Boolean(view?.canSend) && ready && !sending;

  async function send() {
    if (!canSubmit) return;
    const sentFor = jobId;
    setSending(true);
    setSendError(null);
    const payload = draft.action === "ADD_TASK"
      ? { action: "ADD_TASK", text: draft.text.trim(), note: draft.note.trim() || undefined, requestKey: draft.requestKey }
      : { action: "HIDE", fieldId: draft.fieldId, note: draft.note.trim() || undefined, requestKey: draft.requestKey };
    try {
      const response = await fetch(`/api/cleaner/jobs/${encodeURIComponent(jobId)}/checklist-suggestions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = (await response.json().catch(() => null)) as (View & { outcome?: Outcome["kind"]; office?: { queued: number; inInbox: number }; error?: string }) | null;
      if (currentJob.current !== sentFor) return;
      if (!response.ok || !body?.outcome) {
        setSendError(body?.error ?? `Not sent (${response.status}). Your suggestion is kept; try again.`);
        return;
      }
      setOutcome({ kind: body.outcome, inInbox: body.office?.inInbox ?? 0, queued: body.office?.queued ?? 0 });
      if (isView(body)) setView((previous) => ({ jobId: sentFor, items: body.items, sent: body.sent, canSend: previous?.canSend ?? true }));
      drafts.delete(sentFor);
      setDraftState(readDraft(sentFor));
    } catch {
      if (currentJob.current === sentFor) setSendError("Could not reach the server. Your suggestion is kept; try again.");
    } finally {
      if (currentJob.current === sentFor) setSending(false);
    }
  }

  if (!view) {
    if (loadError) {
      return (
        <EAlert tone="danger" title="Could not load">
          <p>{loadError}</p>
          <EButton className="mt-2" size="sm" variant="outline" onClick={() => setRevision((value) => value + 1)}>Try again</EButton>
        </EAlert>
      );
    }
    return <p role="status" className="py-6 text-center text-[0.875rem] text-[hsl(var(--e-muted-foreground))]">Loading the checklist…</p>;
  }

  const sections = Array.from(new Set(view.items.map((row) => row.section)));

  return (
    <div className="space-y-4">
      <p className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">
        Tell the office what this property&apos;s checklist is missing, or what is never needed here. The checklist changes only if they use it.
      </p>

      {!view.canSend ? <EAlert tone="info" title="View only">Only the cleaner can send this to the office.</EAlert> : null}

      <fieldset disabled={sending || !view.canSend} className="space-y-3">
        <EField label="What do you suggest?">
          <ESelect value={draft.action} onChange={(event) => setDraft({ action: event.target.value as Choice })}>
            <option value="ADD_TASK">Add a task here</option>
            {view.items.length > 0 ? <option value="HIDE">An item is not needed here</option> : null}
          </ESelect>
        </EField>

        {draft.action === "ADD_TASK" ? (
          <EField label="The task" hint={`${draft.text.length}/${TEXT_MAX}`}>
            <EInput maxLength={TEXT_MAX} value={draft.text} onChange={(event) => setDraft({ text: event.target.value })} placeholder="e.g. Wipe the outdoor shower" />
          </EField>
        ) : (
          <EField label="Which item?">
            <ESelect value={draft.fieldId} onChange={(event) => setDraft({ fieldId: event.target.value })}>
              <option value="">Choose an item</option>
              {sections.map((section) => (
                <optgroup key={section} label={section}>
                  {view.items.filter((row) => row.section === section).map((row) => (
                    <option key={row.id} value={row.id}>{row.label}</option>
                  ))}
                </optgroup>
              ))}
            </ESelect>
          </EField>
        )}

        <EField label="Note for the office (optional)" hint={`${draft.note.length}/${NOTE_MAX}`}>
          <ETextarea rows={2} maxLength={NOTE_MAX} value={draft.note} onChange={(event) => setDraft({ note: event.target.value })} placeholder="e.g. There is no dishwasher here" />
        </EField>
      </fieldset>

      {sendError ? <EAlert tone="danger" title="Not sent">{sendError}</EAlert> : null}
      {outcome ? <EAlert tone={outcome.kind === "CREATED" ? "success" : "info"} title="For the office">{outcomeText(outcome)}</EAlert> : null}

      <EButton className="w-full" disabled={!canSubmit} onClick={() => void send()}>
        {sending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden /> : null}
        {sending ? "Sending…" : "Send to the office"}
      </EButton>

      {view.sent.length > 0 ? (
        <div className="space-y-1.5">
          <p className="e-eyebrow">Sent from this job</p>
          <ul className="space-y-1.5">
            {view.sent.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] px-3 py-2 text-[0.8125rem]">
                <span className="min-w-0">{row.action === "HIDE" ? `Not needed: ${row.label}` : `Add: ${row.label}`}</span>
                <EBadge tone={STATUS_TEXT[row.status].tone} soft>{STATUS_TEXT[row.status].text}</EBadge>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

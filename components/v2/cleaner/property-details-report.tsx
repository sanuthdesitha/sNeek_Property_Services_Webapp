"use client";

/**
 * "Property details wrong?" for the assigned cleaner (2026-12-16): tell the
 * office a What's here line is wrong (a BBQ that is not there, a pool the
 * property has). It is a suggestion only; the office accepts or declines it
 * on the property's What's here, and nothing changes until they accept.
 *
 * Reads and sends GET/POST /api/cleaner/jobs/[id]/amenity-suggestions.
 * Obsolete reads are aborted and a response for another job is ignored. The
 * draft (line, answer, note, request key) is kept per job while the sheet is
 * closed and after a failed send; a retry re-sends the same request key, so a
 * double tap never sends twice. Changing the line or answer takes a new key.
 */
import * as React from "react";
import { Loader2 } from "lucide-react";
import { EAlert, EBadge, EButton } from "@/components/v2/ui/primitives";
import { EField, ESelect, ETextarea } from "@/components/v2/cleaner/fields";
import { YesNo } from "@/components/v2/ui/yes-no";
import { AMENITY_GROUP_LABEL, type AmenityGroup } from "@/lib/properties/amenities";

const NOTE_MAX = 500;

type Line = { key: string; label: string; group: AmenityGroup; office: boolean | null };
type SentRow = { id: string; amenityKey: string; amenityLabel: string; suggestedValue: boolean; status: "PENDING" | "ACCEPTED" | "DECLINED"; createdAt: string };
type View = { lines: Line[]; sent: SentRow[]; canSend: boolean };
type Draft = { amenityKey: string; value: boolean | null; note: string; requestKey: string };
type Outcome = { kind: "CREATED" | "ALREADY_OPEN" | "REPLAYED"; inInbox: number; queued: number };

const drafts = new Map<string, Draft>();

function newRequestKey(): string {
  const random = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `amenity-${random}`.replace(/[^A-Za-z0-9_-]/g, "");
}

function readDraft(jobId: string): Draft {
  return drafts.get(jobId) ?? { amenityKey: "", value: null, note: "", requestKey: newRequestKey() };
}

function isView(body: unknown): body is View {
  return Boolean(body) && Array.isArray((body as View).lines) && Array.isArray((body as View).sent);
}

function officeText(value: boolean | null): string {
  if (value === null) return "not answered";
  return value ? "Yes" : "No";
}

const STATUS_TEXT: Record<SentRow["status"], { text: string; tone: "warning" | "success" | "neutral" }> = {
  PENDING: { text: "Waiting for the office", tone: "warning" },
  ACCEPTED: { text: "Accepted", tone: "success" },
  DECLINED: { text: "Declined", tone: "neutral" },
};

function outcomeText(outcome: Outcome): string {
  if (outcome.kind === "ALREADY_OPEN") return "The office was already asked this and has not answered yet. Nothing was sent twice.";
  if (outcome.kind === "REPLAYED") return "Already sent. Nothing was sent twice.";
  if (outcome.inInbox > 0) return "Sent. It is in the office inbox; nothing changes until they accept it.";
  if (outcome.queued > 0) return "Sent. The office notice is queued, not delivered yet; nothing changes until they accept it.";
  return "Sent. No office inbox could be reached, so the office sees it on the property page. Nothing changes until they accept it.";
}

export function PropertyDetailsReport({ jobId }: { jobId: string }) {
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
        const response = await fetch(`/api/cleaner/jobs/${encodeURIComponent(jobId)}/amenity-suggestions`, { cache: "no-store", signal: controller.signal });
        const body = (await response.json().catch(() => null)) as (View & { error?: string }) | null;
        if (controller.signal.aborted || currentJob.current !== jobId) return;
        if (!response.ok || !isView(body)) {
          setLoadError(body?.error ?? `Could not load the property details (${response.status}).`);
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
      const choiceChanged = (patch.amenityKey !== undefined && patch.amenityKey !== previous.amenityKey)
        || (patch.value !== undefined && patch.value !== previous.value);
      const next = { ...previous, ...patch, requestKey: choiceChanged ? newRequestKey() : previous.requestKey };
      drafts.set(jobId, next);
      return next;
    });
    setOutcome(null);
    setSendError(null);
  }

  const line = view?.lines.find((row) => row.key === draft.amenityKey) ?? null;
  const sameAsOffice = line !== null && draft.value !== null && line.office === draft.value;
  const canSubmit = Boolean(view?.canSend) && line !== null && draft.value !== null && !sameAsOffice && !sending;

  async function send() {
    if (!canSubmit || draft.value === null) return;
    const sentFor = jobId;
    setSending(true);
    setSendError(null);
    try {
      const response = await fetch(`/api/cleaner/jobs/${encodeURIComponent(jobId)}/amenity-suggestions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amenityKey: draft.amenityKey, value: draft.value, note: draft.note.trim() || undefined, requestKey: draft.requestKey }),
      });
      const body = (await response.json().catch(() => null)) as (View & { outcome?: Outcome["kind"]; office?: { queued: number; inInbox: number }; error?: string }) | null;
      if (currentJob.current !== sentFor) return;
      if (!response.ok || !body?.outcome) {
        setSendError(body?.error ?? `Not sent (${response.status}). Your note is kept; try again.`);
        return;
      }
      setOutcome({ kind: body.outcome, inInbox: body.office?.inInbox ?? 0, queued: body.office?.queued ?? 0 });
      if (isView(body)) setView((previous) => ({ lines: body.lines, sent: body.sent, canSend: previous?.canSend ?? true }));
      drafts.delete(sentFor);
      setDraftState(readDraft(sentFor));
    } catch {
      if (currentJob.current === sentFor) setSendError("Could not reach the server. Your note is kept; try again.");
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
    return <p role="status" className="py-6 text-center text-[0.875rem] text-[hsl(var(--e-muted-foreground))]">Loading the property details…</p>;
  }

  const groups = Array.from(new Set(view.lines.map((row) => row.group)));

  return (
    <div className="space-y-4">
      <p className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">
        Tell the office what is really at this property. It is a suggestion: the office checks it, and the forms change only if they accept.
      </p>

      {!view.canSend ? (
        <EAlert tone="info" title="View only">Only the cleaner can send this to the office.</EAlert>
      ) : null}

      <fieldset disabled={sending || !view.canSend} className="space-y-3">
        <EField label="What is wrong?">
          <ESelect value={draft.amenityKey} onChange={(event) => setDraft({ amenityKey: event.target.value })}>
            <option value="">Choose a line</option>
            {groups.map((group) => (
              <optgroup key={group} label={AMENITY_GROUP_LABEL[group] ?? group}>
                {view.lines.filter((row) => row.group === group).map((row) => (
                  <option key={row.key} value={row.key}>{row.label} (office: {officeText(row.office)})</option>
                ))}
              </optgroup>
            ))}
          </ESelect>
        </EField>

        {line ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="min-w-0 text-[0.875rem]">
              Is there a <span className="font-[600]">{line.label.toLowerCase()}</span>?
              <span className="block text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">The office has: {officeText(line.office)}</span>
            </p>
            <YesNo label={`${line.label}: what is really here`} value={draft.value} disabled={sending || !view.canSend} onChange={(value) => setDraft({ value })} />
          </div>
        ) : null}

        {sameAsOffice ? <p className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">The office already has this answer; nothing to send.</p> : null}

        <EField label="Note for the office (optional)" hint={`${draft.note.length}/${NOTE_MAX}`}>
          <ETextarea rows={2} maxLength={NOTE_MAX} value={draft.note} onChange={(event) => setDraft({ note: event.target.value })} placeholder="e.g. BBQ removed, only the bench is left" />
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
                <span className="min-w-0">{row.amenityLabel}: {row.suggestedValue ? "Yes" : "No"}</span>
                <EBadge tone={STATUS_TEXT[row.status].tone} soft>{STATUS_TEXT[row.status].text}</EBadge>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

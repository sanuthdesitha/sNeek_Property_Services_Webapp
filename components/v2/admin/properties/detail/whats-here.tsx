"use client";

/**
 * The property › What's here (2026-12-16): everything the property has, each
 * line Yes or No, with what it switches on in forms and the checklist.
 *
 * - A line never answered here shows "Not answered" (the form leaves its
 *   questions out unless an older editor stored Yes, which it says).
 * - Changes are a draft until Save; the draft survives a failed save and is
 *   dropped when the property changes (the parent keys this by property).
 * - Cleaners' suggestions wait at the top for Accept or Decline.
 */
import { useMemo, useState } from "react";
import { AlertTriangle, Check, ClipboardCheck, FileText, Inbox } from "lucide-react";
import { toast } from "@/hooks/use-toast";
import { EAlert, EBadge, EButton, ECard } from "@/components/v2/ui/primitives";
import { AMENITIES, AMENITY_GROUP_LABEL, type AmenityDef, type AmenityGroup } from "@/lib/properties/amenities";
import type { AmenityOverview, AmenitySuggestionRow, AmenityUse } from "@/lib/properties/amenities-server";
import type { PropertyTab } from "@/lib/properties/detail-tabs";
import { YesNo } from "@/components/v2/ui/yes-no";
import { saveAmenityAnswers, type AmenitiesRemote } from "./use-amenities";

const EDITED_GROUPS: readonly AmenityGroup[] = ["OUTDOOR", "KITCHEN", "LAUNDRY", "INSIDE", "GUESTS"];

type Draft = Record<string, boolean>;

function UseChip({ use }: { use: AmenityUse }) {
  const form = use.kind === "form";
  return (
    <span
      title={use.detail}
      className={
        "inline-flex max-w-full items-center gap-1 rounded-[6px] px-1.5 py-0.5 text-[0.75rem] " +
        (form ? "bg-[hsl(var(--e-info-soft))] text-[hsl(var(--e-info))]" : "bg-[hsl(var(--e-gold-soft))] text-[hsl(var(--e-gold-ink))]")
      }
    >
      {form ? <FileText aria-hidden className="h-3 w-3 flex-none" /> : <ClipboardCheck aria-hidden className="h-3 w-3 flex-none" />}
      <span className="min-w-0 break-words">{use.label}</span>
    </span>
  );
}

function SuggestionRow({ row, busy, onDecide }: { row: AmenitySuggestionRow; busy: boolean; onDecide: (decision: "ACCEPT" | "DECLINE") => void }) {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-[hsl(var(--e-border))] py-3 first:border-t-0">
      <div className="min-w-0 flex-1">
        <p className="text-[0.875rem]">
          <span className="font-[600]">{row.requestedByName}</span> says {row.suggestedValue ? "there is" : "there is no"}{" "}
          <span className="font-[600]">{row.amenityLabel.toLowerCase()}</span>
        </p>
        <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
          {row.jobNumber ? `Job ${row.jobNumber}` : "From a job"}
          {row.note ? ` · “${row.note}”` : ""}
        </p>
      </div>
      <div className="flex gap-2">
        <EButton size="sm" variant="outline" disabled={busy} onClick={() => onDecide("DECLINE")}>Decline</EButton>
        <EButton size="sm" disabled={busy} onClick={() => onDecide("ACCEPT")}>{busy ? "Saving…" : `Accept: ${row.suggestedValue ? "Yes" : "No"}`}</EButton>
      </div>
    </li>
  );
}

function AmenityRow({
  def,
  answer,
  stored,
  draft,
  uses,
  waiting,
  disabled,
  onChange,
}: {
  def: AmenityDef;
  answer: boolean | null;
  stored: boolean | null;
  draft: boolean | undefined;
  uses: AmenityUse[];
  waiting: number;
  disabled: boolean;
  onChange: (value: boolean) => void;
}) {
  const shown = draft ?? answer;
  const unanswered = shown === null;
  return (
    <div className="flex flex-wrap items-start gap-x-3 gap-y-2 border-t border-[hsl(var(--e-border))] py-3 first:border-t-0">
      <div className="min-w-0 flex-1 basis-[14rem]">
        <p className="text-[0.875rem] font-[600]">
          {def.label}
          {draft !== undefined && draft !== answer ? <span className="ml-2 align-middle"><EBadge tone="gold" soft>Changed</EBadge></span> : null}
          {waiting > 0 ? <span className="ml-2 align-middle"><EBadge tone="info" soft>Cleaner suggestion</EBadge></span> : null}
        </p>
        {def.hint ? <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">{def.hint}</p> : null}
        {uses.length > 0 ? (
          <div className="mt-1.5 flex flex-wrap gap-1.5">{uses.map((use) => <UseChip key={`${use.kind}:${use.label}`} use={use} />)}</div>
        ) : null}
        {unanswered ? (
          <p className="mt-1.5 flex items-start gap-1.5 text-[0.75rem] text-[hsl(var(--e-warning))]">
            <AlertTriangle aria-hidden className="mt-px h-3.5 w-3.5 flex-none" />
            {stored === true
              ? "Not answered. An older setting says Yes, so forms still ask about it. Answer to confirm."
              : "Not answered. Forms leave these questions out until you answer Yes."}
          </p>
        ) : null}
      </div>
      <YesNo label={def.label} value={shown} disabled={disabled} onChange={onChange} />
    </div>
  );
}

export function WhatsHere({
  propertyId,
  remote,
  sofaBedCount,
  timeZone,
  onOpen,
}: {
  propertyId: string;
  remote: AmenitiesRemote;
  sofaBedCount: number;
  timeZone: string;
  onOpen: (tab: PropertyTab) => void;
}) {
  const [draft, setDraft] = useState<Draft>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [onlyUnanswered, setOnlyUnanswered] = useState(false);
  const [deciding, setDeciding] = useState<string | null>(null);
  const data = remote.data;

  const answers = useMemo(() => new Map((data?.answers ?? []).map((row) => [row.key, row])), [data]);
  const pending = useMemo(() => (data?.suggestions ?? []).filter((row) => row.status === "PENDING"), [data]);
  const changes = Object.entries(draft).filter(([key, value]) => answers.get(key)?.answer !== value);
  const unanswered = AMENITIES.filter((def) => def.group !== "BEDS" && answers.get(def.key)?.answer === null && draft[def.key] === undefined);

  if (!data) {
    if (remote.error) {
      return (
        <EAlert tone="danger" title="What's here could not be loaded">
          <p>{remote.error} Nothing is shown as answered until it loads.</p>
          <EButton className="mt-2" size="sm" variant="outline" onClick={remote.reload}>Try again</EButton>
        </EAlert>
      );
    }
    return <p role="status" className="py-10 text-center text-[0.875rem] text-[hsl(var(--e-muted-foreground))]">Loading what's here…</p>;
  }

  async function save() {
    if (changes.length === 0) return;
    setSaving(true);
    setSaveError(null);
    const result = await saveAmenityAnswers(propertyId, Object.fromEntries(changes));
    setSaving(false);
    if (!result.ok) {
      setSaveError(result.error);
      return;
    }
    remote.replace(result.overview);
    setDraft({});
    const review = result.changed.length > 0 && result.overview.checklistStatus === "STALE";
    toast({ title: "What's here saved", description: review ? "The property checklist was made with the old answers: review it in Forms and checklist." : undefined });
  }

  async function decide(row: AmenitySuggestionRow, decision: "ACCEPT" | "DECLINE") {
    setDeciding(row.id);
    try {
      const response = await fetch(`/api/admin/properties/${encodeURIComponent(propertyId)}/amenities/suggestions/${encodeURIComponent(row.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision }),
      });
      const body = (await response.json().catch(() => null)) as { overview?: AmenityOverview; error?: string } | null;
      if (!response.ok) {
        toast({ title: "Not saved", description: body?.error ?? "Could not save the decision.", variant: "destructive" });
        if (response.status === 409) remote.reload();
        return;
      }
      if (body?.overview) remote.replace(body.overview);
      // An accepted answer replaces any unsaved change to the same line.
      if (decision === "ACCEPT") setDraft((current) => { const next = { ...current }; delete next[row.amenityKey]; return next; });
      toast({ title: decision === "ACCEPT" ? `${row.amenityLabel}: ${row.suggestedValue ? "Yes" : "No"} saved` : "Suggestion declined" });
    } catch {
      toast({ title: "Not saved", description: "Could not reach the server. Try again.", variant: "destructive" });
    } finally {
      setDeciding(null);
    }
  }

  const confirmed = data.confirmedAt
    ? `Last saved ${new Intl.DateTimeFormat("en-AU", { timeZone, day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(data.confirmedAt))}${data.confirmedByName ? ` by ${data.confirmedByName}` : ""}.`
    : "Never saved here yet.";

  return (
    <div className="flex min-w-0 flex-col gap-3 pb-24">
      <div>
        <h2 className="e-serif text-[1.375rem] font-[600] leading-tight">What's here</h2>
        <p className="mt-1 max-w-[42rem] text-[0.875rem] text-[hsl(var(--e-muted-foreground))]">
          What this property has. Cleaner forms and the checklist only ask about what is here, so answer every line. {confirmed}
        </p>
      </div>

      {remote.error ? <EAlert tone="warning" title="Showing the last answers loaded">{remote.error}</EAlert> : null}

      {unanswered.length > 0 ? (
        <div role="note" className="flex flex-wrap items-start gap-2 rounded-[var(--e-radius-lg)] bg-[hsl(var(--e-warning-soft))] p-3 text-[0.8125rem]">
          <AlertTriangle aria-hidden className="mt-0.5 h-4 w-4 flex-none text-[hsl(var(--e-warning))]" />
          <p className="min-w-0 flex-1">
            <span className="font-[600]">{unanswered.length} not answered:</span> {unanswered.slice(0, 6).map((def) => def.label).join(", ")}
            {unanswered.length > 6 ? ` and ${unanswered.length - 6} more` : ""}.
          </p>
          <EButton size="sm" variant="outline" aria-pressed={onlyUnanswered} onClick={() => setOnlyUnanswered((value) => !value)}>
            {onlyUnanswered ? "Show every line" : "Show only these"}
          </EButton>
        </div>
      ) : null}

      {pending.length > 0 ? (
        <ECard className="p-4">
          <h3 className="flex items-center gap-2 text-[0.9375rem] font-[600]"><Inbox aria-hidden className="h-4 w-4 text-[hsl(var(--e-info))]" /> Suggestions from cleaners</h3>
          <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">Nothing changes until you accept. Accepting saves that one line.</p>
          <ul className="mt-1">
            {pending.map((row) => <SuggestionRow key={row.id} row={row} busy={deciding !== null} onDecide={(decision) => void decide(row, decision)} />)}
          </ul>
        </ECard>
      ) : null}

      <ECard className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[0.9375rem] font-[600]">Beds</h3>
          <EButton size="sm" variant="ghost" onClick={() => onOpen("rooms")}>Rooms and beds</EButton>
        </div>
        <dl className="mt-2 grid grid-cols-[minmax(0,12rem)_minmax(0,1fr)] gap-x-3 gap-y-1 text-[0.8125rem]">
          <dt className="text-[hsl(var(--e-muted-foreground))]">Sofa beds</dt>
          <dd>{sofaBedCount}</dd>
          <dt className="text-[hsl(var(--e-muted-foreground))]">Make up the sofa bed</dt>
          <dd>{sofaBedCount === 0 ? "No sofa bed" : answers.get("sofaBedMadeUp")?.answer === null ? <span className="text-[hsl(var(--e-warning))]">Not answered</span> : answers.get("sofaBedMadeUp")?.answer ? "Yes, the client wants it made up" : "Only when the client asks"}</dd>
        </dl>
      </ECard>

      <fieldset disabled={saving} className="flex min-w-0 flex-col gap-3">
        <legend className="sr-only">What's here</legend>
        {EDITED_GROUPS.map((group) => {
          const rows = AMENITIES.filter((def) => def.group === group && (!onlyUnanswered || (answers.get(def.key)?.answer === null && draft[def.key] === undefined)));
          if (rows.length === 0) return null;
          return (
            <ECard key={group} className="px-4 pt-3 pb-1">
              <h3 className="text-[0.9375rem] font-[600]">{AMENITY_GROUP_LABEL[group]}</h3>
              <div>
                {rows.map((def) => (
                  <AmenityRow
                    key={def.key}
                    def={def}
                    answer={answers.get(def.key)?.answer ?? null}
                    stored={answers.get(def.key)?.stored ?? null}
                    draft={draft[def.key]}
                    uses={data.uses[def.key] ?? []}
                    waiting={pending.filter((row) => row.amenityKey === def.key).length}
                    disabled={saving}
                    onChange={(value) => setDraft((current) => ({ ...current, [def.key]: value }))}
                  />
                ))}
              </div>
            </ECard>
          );
        })}
      </fieldset>

      {changes.length > 0 || saveError ? (
        <div role="region" aria-label="Unsaved changes" className="sticky bottom-0 z-20 -mx-1 flex flex-wrap items-center gap-2 rounded-[var(--e-radius-lg)] border border-[hsl(var(--e-border))] bg-[hsl(var(--e-surface))] p-3 shadow-[var(--e-elevation-2)]">
          <div className="min-w-0 flex-1 text-[0.8125rem]">
            <p className="font-[600]">{changes.length} unsaved change{changes.length === 1 ? "" : "s"}</p>
            {saveError ? <p role="alert" className="text-[hsl(var(--e-danger))]">{saveError}</p> : null}
          </div>
          <EButton size="sm" variant="outline" disabled={saving} onClick={() => { setDraft({}); setSaveError(null); }}>Discard</EButton>
          <EButton size="sm" disabled={saving || changes.length === 0} onClick={() => void save()}>
            {saving ? "Saving…" : <><Check aria-hidden className="h-3.5 w-3.5" /> Save what's here</>}
          </EButton>
        </div>
      ) : null}
    </div>
  );
}

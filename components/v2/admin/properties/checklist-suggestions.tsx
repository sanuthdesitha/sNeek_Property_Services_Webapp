"use client";

/**
 * Property › Forms › Checklist: suggestions for the selected job type (step 5,
 * 2026-12-20): items often answered N/A here, QA areas that keep failing, and
 * cleaners' suggestions. "Use" puts the change into the checklist editor's
 * draft; it is only accepted when that draft is saved. "Dismiss" records the
 * decision, and the same evidence is not proposed again.
 *
 * Reads GET /api/admin/properties/[id]/checklist/suggestions?jobType=. An
 * obsolete read is aborted, and an answer for another property or job type is
 * ignored.
 */
import * as React from "react";
import { EButton } from "@/components/v2/ui/primitives";
import { EPill } from "@/components/v2/ui/pill";
import type { ChecklistSuggestionView } from "@/lib/checklists/suggestions-service";

const MUTED = "text-[0.8125rem] text-[hsl(var(--e-text-secondary))]";

export type SuggestionsLoad =
  | { state: "loading"; suggestions: ChecklistSuggestionView[] }
  | { state: "failed"; message: string; suggestions: ChecklistSuggestionView[] }
  | { state: "ready"; suggestions: ChecklistSuggestionView[]; refreshed: boolean };

const KIND_LABEL: Record<ChecklistSuggestionView["kind"], string> = {
  REPEATED_NA: "Often N/A",
  QA_FAILURES: "QA keeps failing",
  CLEANER: "From a cleaner",
};

export function useChecklistSuggestions(propertyId: string, jobType: string | null) {
  const [load, setLoad] = React.useState<SuggestionsLoad>({ state: "loading", suggestions: [] });
  const [attempt, setAttempt] = React.useState(0);
  React.useEffect(() => {
    if (!jobType) return;
    const controller = new AbortController();
    setLoad({ state: "loading", suggestions: [] });
    (async () => {
      try {
        const res = await fetch(`/api/admin/properties/${encodeURIComponent(propertyId)}/checklist/suggestions?jobType=${encodeURIComponent(jobType)}`, { cache: "no-store", signal: controller.signal });
        const body = await res.json().catch(() => null);
        if (controller.signal.aborted) return;
        if (!res.ok || !Array.isArray(body?.suggestions) || body.propertyId !== propertyId || body.jobType !== jobType) {
          setLoad({ state: "failed", message: typeof body?.error === "string" ? body.error : "Could not load the suggestions.", suggestions: [] });
          return;
        }
        setLoad({ state: "ready", suggestions: body.suggestions as ChecklistSuggestionView[], refreshed: body.refreshed !== false });
      } catch {
        if (!controller.signal.aborted) setLoad({ state: "failed", message: "Could not load the suggestions.", suggestions: [] });
      }
    })();
    return () => controller.abort();
  }, [propertyId, jobType, attempt]);
  return { load, reload: () => setAttempt((value) => value + 1) };
}

export function ChecklistSuggestionsList({
  propertyId,
  load,
  reload,
  usedIds,
  canUse,
  disabled,
  onUse,
}: {
  propertyId: string;
  load: SuggestionsLoad;
  reload: () => void;
  /** Suggestions already in the editor draft. */
  usedIds: ReadonlySet<string>;
  /** False while the job type is on the property's own form copy. */
  canUse: boolean;
  disabled: boolean;
  onUse: (suggestion: ChecklistSuggestionView) => void;
}) {
  const [dismissing, setDismissing] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  async function dismiss(id: string) {
    if (dismissing) return;
    setDismissing(id);
    setError(null);
    try {
      const res = await fetch(`/api/admin/properties/${encodeURIComponent(propertyId)}/checklist/suggestions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "dismiss", id }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) setError(typeof body?.error === "string" ? body.error : "The suggestion was not dismissed.");
      reload();
    } catch {
      setError("The suggestion was not dismissed. Check the connection.");
    } finally {
      setDismissing(null);
    }
  }

  if (load.state === "loading") return null;
  if (load.state === "failed") {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-2 text-[0.8125rem]">
        <span className="text-[hsl(var(--e-danger))]">{load.message}</span>
        <EButton size="sm" variant="outline" onClick={reload}>Try again</EButton>
      </div>
    );
  }
  if (load.suggestions.length === 0) return null;

  return (
    <section aria-label="Checklist suggestions" className="space-y-2 rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] p-3">
      <h3 className="text-[0.875rem] font-[600]">Suggestions ({load.suggestions.length})</h3>
      <p className={MUTED}>
        {canUse ? "Use adds the change to your checklist draft; nothing changes until you save." : "This job type uses its own form copy. Compare with standard and switch to use these."}
        {!load.refreshed ? " New suggestions could not be checked just now." : ""}
      </p>
      <ul className="divide-y divide-[hsl(var(--e-border))] rounded-[var(--e-radius)] border border-[hsl(var(--e-border))]">
        {load.suggestions.map((suggestion) => {
          const used = usedIds.has(suggestion.id);
          return (
            <li key={suggestion.id} className="space-y-1.5 px-3 py-2 text-[0.8125rem]">
              <div className="flex flex-wrap items-center gap-2">
                <EPill tone={suggestion.kind === "QA_FAILURES" ? "warn" : "info"}>{KIND_LABEL[suggestion.kind]}</EPill>
                <span className="font-[550]">
                  {suggestion.action === "HIDE" ? `Not done here: ${suggestion.label}` : `Add task: ${suggestion.label}`}
                </span>
                {suggestion.requiresPhoto ? <span className={MUTED}>· proof photo</span> : null}
              </div>
              <p className={MUTED}>{suggestion.why}</p>
              <div className="flex flex-wrap gap-2">
                {canUse ? (
                  <EButton size="sm" variant={used ? "primary" : "outline"} disabled={disabled || used} onClick={() => onUse(suggestion)}>
                    {used ? "In your draft" : "Use"}
                  </EButton>
                ) : null}
                <EButton size="sm" variant="ghost" disabled={disabled || used || dismissing !== null} onClick={() => void dismiss(suggestion.id)}>
                  {dismissing === suggestion.id ? "Dismissing…" : "Dismiss"}
                </EButton>
              </div>
            </li>
          );
        })}
      </ul>
      {error ? <p role="alert" className="text-[0.8125rem] text-[hsl(var(--e-danger))]">{error}</p> : null}
    </section>
  );
}

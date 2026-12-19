"use client";

/**
 * Onboarding › Checklist (2026-12-19). "Generate checklist" builds, for each
 * ticked job type, the checklist this property will get once activated: the
 * published standard form, the amenity sections it qualifies for and its
 * special requests. The reviewer can correct amenities and mark standard items
 * "Not done here"; activation saves those with the property, and the checklist
 * keeps following the standard form afterwards.
 */
import * as React from "react";
import { EAlert, EButton } from "@/components/v2/ui/primitives";
import { EPill } from "@/components/v2/ui/pill";
import { PreviewList } from "@/components/v2/admin/properties/property-checklist-card";
import type { SurveyLiveChecklistView } from "@/lib/onboarding/approval/live-checklist-service";
import { ONB_MUTED, PillToggle } from "./onboarding-kit";

type ChecklistDraft = { features: Record<string, boolean>; hidden: Record<string, string[]> };

type Load =
  | { state: "idle" }
  | { state: "loading"; view: SurveyLiveChecklistView | null }
  | { state: "failed"; message: string; view: SurveyLiveChecklistView | null }
  | { state: "ready"; view: SurveyLiveChecklistView };

type Notice = { tone: "success" | "danger"; text: string; stale?: boolean };

function viewOf(load: Load): SurveyLiveChecklistView | null {
  return load.state === "idle" ? null : load.view;
}

function draftFrom(view: SurveyLiveChecklistView): ChecklistDraft {
  const features: Record<string, boolean> = {};
  for (const def of view.featureDefs) features[def.key] = view.features[def.key] === true;
  return { features, hidden: { ...view.hiddenFieldIds } };
}

function featureQuery(draft: ChecklistDraft | null): string {
  if (!draft) return "";
  const on = Object.entries(draft.features).filter(([, value]) => value).map(([key]) => key);
  return `&features=${encodeURIComponent(on.join(","))}`;
}

/** Previews are reads: an older answer never replaces a newer request's. */
function useSurveyChecklist(surveyId: string, generated: boolean, jobType: string | null, draft: ChecklistDraft | null, attempt: number) {
  const [load, setLoad] = React.useState<Load>({ state: "idle" });
  const query = `jobType=${encodeURIComponent(jobType ?? "")}${featureQuery(draft)}`;
  React.useEffect(() => {
    if (!generated) return;
    const controller = new AbortController();
    setLoad((current) => ({ state: "loading", view: viewOf(current) }));
    (async () => {
      try {
        const res = await fetch(`/api/admin/onboarding/surveys/${encodeURIComponent(surveyId)}/live-checklist?${query}`, { cache: "no-store", signal: controller.signal });
        const body = await res.json().catch(() => null);
        if (controller.signal.aborted) return;
        if (!res.ok || !body || body.surveyId !== surveyId) {
          const message = typeof body?.error === "string" ? body.error : "Could not build the checklist.";
          setLoad((current) => ({ state: "failed", message, view: viewOf(current) }));
          return;
        }
        setLoad({ state: "ready", view: body as SurveyLiveChecklistView });
      } catch {
        if (controller.signal.aborted) return;
        setLoad((current) => ({ state: "failed", message: "Could not build the checklist. Check the connection.", view: viewOf(current) }));
      }
    })();
    return () => controller.abort();
  }, [surveyId, generated, query, attempt]);
  return load;
}

export function OnboardingLiveChecklist({ surveyId }: { surveyId: string }) {
  const [generated, setGenerated] = React.useState(false);
  const [jobType, setJobType] = React.useState<string | null>(null);
  const [draft, setDraft] = React.useState<ChecklistDraft | null>(null);
  const [baseRevision, setBaseRevision] = React.useState<number | null>(null);
  const [attempt, setAttempt] = React.useState(0);
  const [saving, setSaving] = React.useState(false);
  const [dirty, setDirty] = React.useState(false);
  const [notice, setNotice] = React.useState<Notice | null>(null);
  const load = useSurveyChecklist(surveyId, generated, jobType, draft, attempt);
  const view = viewOf(load);

  // The first answer seeds the draft; later answers only refresh the preview.
  React.useEffect(() => {
    if (load.state !== "ready" || draft) return;
    setDraft(draftFrom(load.view));
    setBaseRevision(load.view.revision);
  }, [load, draft]);

  const selectedType = view?.selected?.jobType ?? "";
  const hiddenSet = React.useMemo(() => new Set(draft?.hidden[selectedType] ?? []), [draft, selectedType]);
  const locked = saving || !view?.editable;

  function update(change: (current: ChecklistDraft) => ChecklistDraft) {
    setDraft((current) => (current ? change(current) : current));
    setDirty(true);
    setNotice(null);
  }

  function toggleHidden(fieldId: string) {
    update((current) => {
      const list = new Set(current.hidden[selectedType] ?? []);
      if (list.has(fieldId)) list.delete(fieldId); else list.add(fieldId);
      return { ...current, hidden: { ...current.hidden, [selectedType]: Array.from(list) } };
    });
  }

  function reloadFromServer() {
    setDraft(null);
    setBaseRevision(null);
    setDirty(false);
    setNotice(null);
    setAttempt((value) => value + 1);
  }

  async function save() {
    if (!draft || baseRevision === null || saving) return;
    setSaving(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/admin/onboarding/surveys/${encodeURIComponent(surveyId)}/live-checklist`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revision: baseRevision, hiddenFieldIds: draft.hidden, features: draft.features }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || typeof body?.revision !== "number") {
        setNotice({ tone: "danger", text: typeof body?.error === "string" ? body.error : "The checklist was not saved. Your choices are still here.", stale: res.status === 409 && body?.code === "STALE" });
        return;
      }
      setBaseRevision(body.revision);
      setDirty(false);
      setNotice({ tone: "success", text: "Saved. Activation gives the property this checklist." });
    } catch {
      setNotice({ tone: "danger", text: "The checklist was not saved. Check the connection; your choices are still here." });
    } finally {
      setSaving(false);
    }
  }

  if (!generated) {
    return (
      <div className="space-y-2">
        <p className={ONB_MUTED}>Builds what cleaners will tick for each ticked job type: the standard checklist, this property&rsquo;s amenities and its special requests.</p>
        <EButton size="sm" onClick={() => setGenerated(true)}>Generate checklist</EButton>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {load.state === "failed" ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-[0.8125rem]">
          <span className="text-[hsl(var(--e-danger))]">{view ? "Showing the last built checklist. " : ""}{load.message}</span>
          <EButton size="sm" variant="outline" onClick={() => setAttempt((value) => value + 1)}>Try again</EButton>
        </div>
      ) : null}
      {!view && load.state === "loading" ? <p role="status" className={ONB_MUTED}>Building…</p> : null}
      {view ? (
        <>
          {!view.editable ? <p className={ONB_MUTED}>This onboarding can no longer be changed. Change the checklist on the property instead.</p> : null}
          {view.jobTypes.length === 0 ? (
            <p className={ONB_MUTED}>Tick at least one job type above to build its checklist.</p>
          ) : (
            <label className="flex flex-wrap items-center gap-2 text-[0.8125rem]">
              <span>Job type</span>
              <select className="min-h-11 rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] bg-[hsl(var(--e-surface))] px-2" value={selectedType} disabled={saving} onChange={(event) => setJobType(event.target.value)}>
                {view.jobTypes.map((option) => <option key={option.jobType} value={option.jobType}>{option.label}</option>)}
              </select>
              {load.state === "loading" ? <span role="status" className={ONB_MUTED}>Updating…</span> : null}
            </label>
          )}
          {draft ? (
            <fieldset className="space-y-2" disabled={locked}>
              <legend className="text-[0.8125rem] font-[600]">Amenities at this property</legend>
              <p className={ONB_MUTED}>Each ticked amenity adds its section where the job type cleans homes.</p>
              <div className="flex flex-wrap gap-2">
                {view.featureDefs.map((def) => (
                  <PillToggle key={def.key} pressed={draft.features[def.key] === true} disabled={locked} onClick={() => update((current) => ({ ...current, features: { ...current.features, [def.key]: !current.features[def.key] } }))}>
                    {def.label}
                  </PillToggle>
                ))}
              </div>
            </fieldset>
          ) : null}
          {view.selected ? (
            view.selected.template ? (
              <>
                <p className="flex flex-wrap items-center gap-2 text-[0.8125rem]">
                  <EPill tone="ok">Built live</EPill>
                  <span>From the standard “{view.selected.template.name}” v{view.selected.template.version}. Tick “Not done here” to leave an item out at this property.</span>
                </p>
                <PreviewList sections={view.selected.sections} editing={Boolean(draft) && view.editable} hidden={hiddenSet} onToggleHidden={toggleHidden} disabled={locked} />
              </>
            ) : (
              <p className="flex flex-wrap items-center gap-2 text-[0.8125rem]">
                <EPill tone="bad">No checklist</EPill>
                <span>No standard checklist is published for {view.selected.label}. Jobs of this type open with no checklist until one is published in Forms.</span>
              </p>
            )
          ) : null}
          {notice ? (
            <EAlert tone={notice.tone} title={notice.tone === "success" ? "Done" : "Not saved"}>
              {notice.text}{" "}
              {notice.stale ? <button type="button" className="font-[600] underline" onClick={reloadFromServer}>Reload and discard my choices</button> : null}
            </EAlert>
          ) : null}
          {view.editable && draft ? (
            <div className="flex flex-wrap items-center gap-2">
              <EButton size="sm" disabled={saving || !dirty} onClick={() => void save()}>{saving ? "Saving…" : "Save checklist"}</EButton>
              {dirty ? <span className={ONB_MUTED}>Unsaved choices</span> : view.reviewedAt || baseRevision ? <span className={ONB_MUTED}>Saved</span> : null}
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

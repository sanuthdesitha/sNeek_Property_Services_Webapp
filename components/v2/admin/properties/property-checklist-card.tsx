"use client";

/**
 * Property › Forms: the property's checklist in one card (2026-12-19).
 * Shows which form a job type gets here, previews it as the cleaner sees it,
 * and edits the property's own tasks and the items not done here. The
 * checklist is built live from the published standard form, so it never
 * needs regenerating. Properties with their own form copy (older setup) say
 * so; that copy keeps working until it is moved to the standard with
 * "Compare with standard" (step 5), which can be undone.
 */
import * as React from "react";
import Link from "next/link";
import { Plus, Trash2 } from "lucide-react";
import { EAlert, EButton, ECard, ECardBody, ECardHeader, ECardTitle } from "@/components/v2/ui/primitives";
import { EPill } from "@/components/v2/ui/pill";
import type { PropertyChecklistView } from "@/lib/checklists/live-build-service";
import type { PreviewSection } from "@/lib/checklists/live-build";
import { MoveToLivePanel, type MoveDone } from "@/components/v2/admin/properties/move-to-live-panel";
import { ChecklistSuggestionsList, useChecklistSuggestions } from "@/components/v2/admin/properties/checklist-suggestions";
import type { ChecklistSuggestionView } from "@/lib/checklists/suggestions-service";

type TaskDraft = { id: string; label: string; instructions: string; requiresPhoto: boolean; jobTypes: string[] };
/** `accepted`: the suggestions used in this draft; they are accepted when it is saved. */
type Draft = { tasks: TaskDraft[]; hidden: Record<string, string[]>; accepted: string[] };

type Load =
  | { state: "loading"; view: PropertyChecklistView | null }
  | { state: "failed"; message: string; view: PropertyChecklistView | null }
  | { state: "ready"; view: PropertyChecklistView };

const INPUT = "min-h-11 w-full rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] bg-[hsl(var(--e-surface))] px-3 text-[0.875rem]";
const MUTED = "text-[0.8125rem] text-[hsl(var(--e-text-secondary))]";

function newTaskId(): string {
  return `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function draftFrom(view: PropertyChecklistView): Draft {
  const tasks = (view.extras?.tasks ?? []).filter((task) => !task.removedAt).map((task) => ({
    id: task.id,
    label: task.label,
    instructions: task.instructions ?? "",
    requiresPhoto: task.requiresPhoto,
    jobTypes: task.jobTypes,
  }));
  return { tasks, hidden: { ...(view.extras?.hiddenFieldIds ?? {}) }, accepted: [] };
}

function useChecklistView(propertyId: string, jobType: string | null) {
  const [load, setLoad] = React.useState<Load>({ state: "loading", view: null });
  const [attempt, setAttempt] = React.useState(0);
  React.useEffect(() => {
    const controller = new AbortController();
    setLoad((current) => ({ state: "loading", view: current.view?.propertyId === propertyId ? current.view : null }));
    (async () => {
      try {
        const query = jobType ? `?jobType=${encodeURIComponent(jobType)}` : "";
        const res = await fetch(`/api/admin/properties/${encodeURIComponent(propertyId)}/checklist${query}`, { cache: "no-store", signal: controller.signal });
        const body = await res.json().catch(() => null);
        if (controller.signal.aborted) return;
        if (!res.ok || !body?.selected || body.propertyId !== propertyId) {
          const message = typeof body?.error === "string" ? body.error : "Could not load the checklist.";
          setLoad((current) => ({ state: "failed", message, view: current.view }));
          return;
        }
        setLoad({ state: "ready", view: body as PropertyChecklistView });
      } catch {
        if (controller.signal.aborted) return;
        setLoad((current) => ({ state: "failed", message: "Could not load the checklist.", view: current.view }));
      }
    })();
    return () => controller.abort();
  }, [propertyId, jobType, attempt]);
  return { load, reload: () => setAttempt((value) => value + 1) };
}

function sourceText(view: PropertyChecklistView): { pill: string; tone: "ok" | "warn" | "bad" | "info"; text: string } {
  const { selected, extras } = view;
  const name = selected.template ? `“${selected.template.name}” v${selected.template.version}` : "";
  const activeTasks = (extras?.tasks ?? []).filter((task) => !task.removedAt && (task.jobTypes.length === 0 || task.jobTypes.includes(selected.jobType))).length;
  const hidden = extras?.hiddenFieldIds[selected.jobType]?.length ?? 0;
  switch (selected.source) {
    case "live":
      return { pill: "Built live", tone: "ok", text: `Built from the standard ${name}, this property's amenities${activeTasks ? `, ${activeTasks} own ${activeTasks === 1 ? "task" : "tasks"}` : ""}${hidden ? ` and ${hidden} ${hidden === 1 ? "item" : "items"} not done here` : ""}. Changes to the standard reach this property straight away.` };
    case "standard":
      return { pill: "Standard", tone: "info", text: `Jobs get the standard ${name} as it is. Build it live to add this property's amenity sections and own tasks.` };
    case "own-copy":
      return { pill: "Own copy", tone: "warn", text: `This property uses its own form copy ${name} (older setup). Standard changes do not reach it. Use “Compare with standard” to move it to the standard + this property's extras.` };
    case "none":
      return { pill: "No checklist", tone: "bad", text: `No standard checklist is published for ${selected.label}. Jobs of this type open with no checklist.` };
  }
}

export function PreviewList({ sections, editing, hidden, onToggleHidden, disabled }: { sections: PreviewSection[]; editing: boolean; hidden: Set<string>; onToggleHidden: (id: string) => void; disabled: boolean }) {
  if (sections.length === 0) return <p className={MUTED}>Nothing to show for this job type.</p>;
  return (
    <div className="space-y-3">
      {sections.map((section) => (
        <section key={section.id} aria-label={section.title} className="rounded-[var(--e-radius)] border border-[hsl(var(--e-border))]">
          <h4 className="flex flex-wrap items-center gap-2 border-b border-[hsl(var(--e-border))] px-3 py-2 text-[0.875rem] font-[600]">
            {section.title}
            {section.origin === "amenity" ? <EPill tone="info">Amenity</EPill> : null}
            {section.origin === "property" ? <EPill tone="gold">This property</EPill> : null}
          </h4>
          <ul>
            {section.items.map((item) => {
              const isHidden = hidden.has(item.id);
              return (
                <li key={item.id} className="flex items-start justify-between gap-3 border-t border-[hsl(var(--e-border))] px-3 py-2 text-[0.8125rem] first:border-t-0">
                  <span className={isHidden ? "text-[hsl(var(--e-muted-foreground))] line-through" : ""}>
                    {item.label}
                    {item.type === "photo" || item.type === "video" ? <span className={MUTED}> · {item.type}</span> : null}
                    {isHidden ? <span className="sr-only"> (not done here)</span> : null}
                  </span>
                  {editing && item.hideable ? (
                    <label className="flex shrink-0 items-center gap-1.5 text-[0.8125rem]">
                      <input type="checkbox" className="h-4 w-4" checked={isHidden} disabled={disabled} onChange={() => onToggleHidden(item.id)} />
                      Not done here
                    </label>
                  ) : isHidden ? <span className={`${MUTED} shrink-0`}>Not done here</span> : null}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      <p className={MUTED}>Every form also gets the arrival, issue reporting and wrap-up sections, and rooms repeat per bedroom and bathroom where the form asks.</p>
    </div>
  );
}

function TaskEditor({ task, jobTypeLabel, jobType, disabled, onChange, onRemove, index }: { task: TaskDraft; jobTypeLabel: string; jobType: string; disabled: boolean; onChange: (patch: Partial<TaskDraft>) => void; onRemove: () => void; index: number }) {
  const scope = task.jobTypes.length === 0 ? "all" : task.jobTypes.length === 1 && task.jobTypes[0] === jobType ? "this" : "other";
  return (
    <li className="space-y-2 rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] p-3">
      <div className="flex items-start gap-2">
        <label className="min-w-0 flex-1 space-y-1">
          <span className="text-[0.75rem] font-[550] text-[hsl(var(--e-text-secondary))]">Task {index + 1}</span>
          <input className={INPUT} value={task.label} maxLength={160} disabled={disabled} placeholder="Descale the kettle" onChange={(event) => onChange({ label: event.target.value })} />
        </label>
        <EButton variant="ghost" size="icon" className="mt-5" aria-label={`Remove task ${index + 1}`} disabled={disabled} onClick={onRemove}><Trash2 className="h-4 w-4" aria-hidden /></EButton>
      </div>
      <label className="block space-y-1">
        <span className="text-[0.75rem] font-[550] text-[hsl(var(--e-text-secondary))]">How to do it (optional)</span>
        <textarea className={`${INPUT} min-h-[4.5rem] py-2`} value={task.instructions} maxLength={2000} disabled={disabled} onChange={(event) => onChange({ instructions: event.target.value })} />
      </label>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[0.8125rem]">
        <label className="flex items-center gap-1.5">
          <input type="checkbox" className="h-4 w-4" checked={task.requiresPhoto} disabled={disabled} onChange={(event) => onChange({ requiresPhoto: event.target.checked })} />
          Proof photo required
        </label>
        <label className="flex items-center gap-1.5">
          <span>Applies to</span>
          <select className="min-h-11 rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] bg-[hsl(var(--e-surface))] px-2" value={scope} disabled={disabled} onChange={(event) => onChange({ jobTypes: event.target.value === "all" ? [] : event.target.value === "this" ? [jobType] : task.jobTypes })}>
            <option value="all">Every job type</option>
            <option value="this">Only {jobTypeLabel}</option>
            {scope === "other" ? <option value="other">Other job types (unchanged)</option> : null}
          </select>
        </label>
      </div>
    </li>
  );
}

export function PropertyChecklistCard({ propertyId }: { propertyId: string }) {
  const [jobType, setJobType] = React.useState<string | null>(null);
  const { load, reload } = useChecklistView(propertyId, jobType);
  const view = load.view;
  const [mode, setMode] = React.useState<"closed" | "preview" | "edit" | "compare">("closed");
  const [draft, setDraft] = React.useState<Draft | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [notice, setNotice] = React.useState<{ tone: "success" | "danger"; text: string; stale?: boolean } | null>(null);
  /** The last switch from an own copy, kept for Undo until something else happens. */
  const [moved, setMoved] = React.useState<MoveDone | null>(null);
  const [undoing, setUndoing] = React.useState(false);

  const selectedType = view?.selected.jobType ?? jobType ?? "";
  const hiddenSet = React.useMemo(() => new Set((mode === "edit" && draft ? draft.hidden[selectedType] : view?.extras?.hiddenFieldIds[selectedType]) ?? []), [mode, draft, view, selectedType]);
  const ownCopy = view?.selected.source === "own-copy";
  const suggestions = useChecklistSuggestions(propertyId, view?.selected.jobType ?? null);
  const usedSuggestions = React.useMemo(() => new Set(draft?.accepted ?? []), [draft]);

  function startEdit() {
    if (!view) return;
    setDraft((current) => current ?? draftFrom(view));
    setMode("edit");
    setNotice(null);
  }

  /** Put a suggestion into the draft (opening the editor); it is accepted when the draft is saved. */
  function applySuggestion(suggestion: ChecklistSuggestionView) {
    if (!view || ownCopy) return;
    const base = draft ?? draftFrom(view);
    if (base.accepted.includes(suggestion.id)) return;
    let next: Draft = { ...base, accepted: [...base.accepted, suggestion.id] };
    if (suggestion.action === "HIDE" && suggestion.fieldId) {
      const list = new Set(next.hidden[suggestion.jobType] ?? []);
      list.add(suggestion.fieldId);
      next = { ...next, hidden: { ...next.hidden, [suggestion.jobType]: Array.from(list) } };
    } else if (suggestion.action === "ADD_TASK") {
      next = {
        ...next,
        tasks: [...next.tasks, { id: newTaskId(), label: suggestion.label, instructions: suggestion.instructions ?? "", requiresPhoto: suggestion.requiresPhoto, jobTypes: [suggestion.jobType] }],
      };
    }
    setDraft(next);
    setMode("edit");
    setNotice(null);
    setMoved(null);
  }

  function patchTask(id: string, patch: Partial<TaskDraft>) {
    setDraft((current) => current && { ...current, tasks: current.tasks.map((task) => (task.id === id ? { ...task, ...patch } : task)) });
  }

  function toggleHidden(fieldId: string) {
    setDraft((current) => {
      if (!current) return current;
      const list = new Set(current.hidden[selectedType] ?? []);
      if (list.has(fieldId)) list.delete(fieldId); else list.add(fieldId);
      return { ...current, hidden: { ...current.hidden, [selectedType]: Array.from(list) } };
    });
  }

  function switched(done: MoveDone) {
    setMode("closed");
    setDraft(null);
    setMoved(done);
    setNotice({
      tone: "success",
      text: `${done.label} now uses the standard + this property's extras: ${done.keptTasks} kept as ${done.keptTasks === 1 ? "task" : "tasks"}, ${done.notDoneHere} not done here.${done.ownCopyArchived ? ` “${done.ownCopyName}” is archived.` : ""}`,
    });
    reload();
    suggestions.reload();
  }

  async function undoMove() {
    if (!moved || undoing) return;
    setUndoing(true);
    try {
      const res = await fetch(`/api/admin/properties/${encodeURIComponent(propertyId)}/checklist/move`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "undo", jobType: moved.jobType, ownTemplateId: moved.ownTemplateId }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setNotice({ tone: "danger", text: typeof body?.error === "string" ? body.error : "The switch was not undone." });
        return;
      }
      setMoved(null);
      setNotice({ tone: "success", text: `${moved.label} uses its own copy “${moved.ownCopyName}” again. Tasks added by the switch stay in the property tasks.` });
      reload();
      suggestions.reload();
    } catch {
      setNotice({ tone: "danger", text: "The switch was not undone. Check the connection and try again." });
    } finally {
      setUndoing(false);
    }
  }

  async function save(next: Draft) {
    if (!view || saving) return;
    const blank = next.tasks.findIndex((task) => !task.label.trim());
    if (blank >= 0) {
      setNotice({ tone: "danger", text: `Task ${blank + 1} needs a name.` });
      return;
    }
    setSaving(true);
    setNotice(null);
    setMoved(null);
    try {
      const res = await fetch(`/api/admin/properties/${encodeURIComponent(propertyId)}/checklist`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          revision: view.extras?.revision ?? null,
          tasks: next.tasks.map((task) => ({ id: task.id, label: task.label.trim(), instructions: task.instructions.trim() || null, requiresPhoto: task.requiresPhoto, jobTypes: task.jobTypes })),
          hiddenFieldIds: next.hidden,
          acceptedSuggestionIds: next.accepted,
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setNotice({ tone: "danger", text: typeof body?.error === "string" ? body.error : "The checklist was not saved. Your changes are still here.", stale: res.status === 409 });
        return;
      }
      setDraft(null);
      setMode("preview");
      setNotice({ tone: "success", text: "Saved. New and open jobs at this property use it from now." });
      reload();
      suggestions.reload();
    } catch {
      setNotice({ tone: "danger", text: "The checklist was not saved. Check the connection; your changes are still here." });
    } finally {
      setSaving(false);
    }
  }

  const status = view ? sourceText(view) : null;
  const noticeBlock = notice ? (
    <EAlert tone={notice.tone} title={notice.tone === "success" ? "Done" : "Not saved"}>
      {notice.text}{" "}
      {moved && notice.tone === "success" ? <button type="button" className="font-[600] underline" disabled={undoing} onClick={() => void undoMove()}>{undoing ? "Undoing…" : "Undo"}</button> : null}
      {notice.stale ? <button type="button" className="font-[600] underline" onClick={() => { setDraft(null); setMode("preview"); setNotice(null); reload(); }}>Reload and discard my changes</button> : null}
    </EAlert>
  ) : null;

  return (
    <ECard>
      <ECardHeader className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <ECardTitle>Checklist</ECardTitle>
          <p className={MUTED}>What cleaners tick at this property, built from the standard form for each job type.</p>
        </div>
        <label className="flex items-center gap-2 text-[0.8125rem]">
          <span>Job type</span>
          <select className="min-h-11 rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] bg-[hsl(var(--e-surface))] px-2" value={selectedType} disabled={saving || undoing || !view} onChange={(event) => { setJobType(event.target.value); if (mode === "compare") setMode("closed"); }}>
            {(view?.jobTypes ?? []).map((option) => (
              <option key={option.jobType} value={option.jobType}>{option.label}{option.jobsAtProperty ? ` (${option.jobsAtProperty} ${option.jobsAtProperty === 1 ? "job" : "jobs"})` : ""}</option>
            ))}
          </select>
        </label>
      </ECardHeader>
      <ECardBody className="space-y-3">
        {load.state === "failed" ? (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-[0.8125rem]">
            <span className="text-[hsl(var(--e-danger))]">{view ? "Showing the last loaded checklist. " : ""}{load.message}</span>
            <EButton size="sm" variant="outline" onClick={reload}>Try again</EButton>
          </div>
        ) : null}
        {!view && load.state === "loading" ? <p role="status" className={MUTED}>Loading…</p> : null}
        {view && status ? (
          <>
            <p className="flex flex-wrap items-center gap-2 text-[0.875rem]">
              <EPill tone={status.tone}>{status.pill}</EPill>
              <span>{status.text}</span>
              {load.state === "loading" ? <span role="status" className={MUTED}>Updating…</span> : null}
            </p>
            {view.selected.source === "none" ? (
              <EButton asChild size="sm" variant="outline"><Link href="/v2/admin/forms?tab=forms">Open Forms to publish one</Link></EButton>
            ) : null}
            {mode === "closed" ? noticeBlock : null}
            {view.selected.source !== "none" ? (
              <ChecklistSuggestionsList propertyId={propertyId} load={suggestions.load} reload={suggestions.reload} usedIds={usedSuggestions} canUse={!ownCopy} disabled={saving} onUse={applySuggestion} />
            ) : null}
            <div className="flex flex-wrap gap-2">
              {view.selected.source !== "none" ? (
                <EButton size="sm" variant={mode === "preview" ? "primary" : "outline"} aria-pressed={mode === "preview"} disabled={saving} onClick={() => setMode(mode === "preview" ? "closed" : "preview")}>Preview as cleaner</EButton>
              ) : null}
              {!ownCopy ? (
                <EButton size="sm" variant={mode === "edit" ? "primary" : "outline"} aria-pressed={mode === "edit"} disabled={saving} onClick={() => (mode === "edit" ? setMode("closed") : startEdit())}>Edit property tasks</EButton>
              ) : null}
              {ownCopy ? (
                <EButton size="sm" variant={mode === "compare" ? "primary" : "outline"} aria-pressed={mode === "compare"} disabled={saving || undoing} onClick={() => { setMode(mode === "compare" ? "closed" : "compare"); setNotice(null); setMoved(null); }}>Compare with standard</EButton>
              ) : null}
              {view.selected.source === "standard" && mode !== "edit" ? (
                <EButton size="sm" disabled={saving} onClick={() => void save({ tasks: [], hidden: {}, accepted: [] })}>{saving ? "Building…" : "Build live for this property"}</EButton>
              ) : null}
            </div>
            {mode === "edit" && draft ? (
              <section aria-label="Property tasks" className="space-y-2">
                <h3 className="text-[0.875rem] font-[600]">Tasks at this property</h3>
                {draft.tasks.length === 0 ? <p className={MUTED}>No own tasks. They are added at the end of the checklist under “At this property”.</p> : null}
                <ul className="space-y-2">
                  {draft.tasks.map((task, index) => (
                    <TaskEditor key={task.id} task={task} index={index} jobType={selectedType} jobTypeLabel={view.selected.label} disabled={saving}
                      onChange={(patch) => patchTask(task.id, patch)}
                      onRemove={() => setDraft((current) => current && { ...current, tasks: current.tasks.filter((candidate) => candidate.id !== task.id) })} />
                  ))}
                </ul>
                <div className="flex flex-wrap gap-2">
                  <EButton size="sm" variant="outline" disabled={saving} onClick={() => setDraft((current) => current && { ...current, tasks: [...current.tasks, { id: newTaskId(), label: "", instructions: "", requiresPhoto: false, jobTypes: [] }] })}>
                    <Plus className="h-4 w-4" aria-hidden /> Add task
                  </EButton>
                </div>
                <p className={MUTED}>Tick “Not done here” on any standard or amenity item below to leave it out at this property.</p>
              </section>
            ) : null}
            {mode === "compare" && ownCopy ? (
              <MoveToLivePanel key={`${propertyId}:${selectedType}`} propertyId={propertyId} jobType={selectedType} onSwitched={switched} />
            ) : null}
            {(mode === "preview" || mode === "edit") && view.selected.source !== "none" ? (
              <PreviewList sections={view.selected.sections} editing={mode === "edit"} hidden={hiddenSet} onToggleHidden={toggleHidden} disabled={saving} />
            ) : null}
            {/* With the preview open the result shows by the Save button, where a phone is scrolled to. */}
            {mode !== "closed" ? noticeBlock : null}
            {mode === "edit" && draft ? (
              <div className="flex flex-wrap gap-2">
                <EButton disabled={saving} onClick={() => void save(draft)}>{saving ? "Saving…" : "Save checklist"}</EButton>
                <EButton variant="ghost" disabled={saving} onClick={() => { setDraft(null); setMode("closed"); setNotice(null); }}>Discard changes</EButton>
              </div>
            ) : null}
          </>
        ) : null}
      </ECardBody>
    </ECard>
  );
}

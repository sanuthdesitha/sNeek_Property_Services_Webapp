"use client";

/**
 * Property › Forms › Checklist, for a job type still on the property's own
 * form copy: what changes if it moves to the standard form + this property's
 * extras, and the switch (step 5, 2026-12-19).
 *
 * Items only the own copy has are offered as this property's tasks (ticked by
 * default); standard or amenity items the copy lacks are included unless
 * ticked "Not done here". Choices are kept while the panel stays open; a new
 * job type or property starts afresh (the parent keys this panel).
 */
import * as React from "react";
import { EAlert, EButton } from "@/components/v2/ui/primitives";
import { EPill } from "@/components/v2/ui/pill";
import type { MoveToLiveResult, MoveToLiveView } from "@/lib/checklists/move-to-live-service";
import type { LiveOnlyItem } from "@/lib/checklists/move-to-live";

const MUTED = "text-[0.8125rem] text-[hsl(var(--e-text-secondary))]";

type Load =
  | { state: "loading" }
  | { state: "failed"; message: string }
  | { state: "ready"; view: MoveToLiveView };

export type MoveDone = MoveToLiveResult & { label: string; ownCopyName: string };

function useMoveView(propertyId: string, jobType: string, attempt: number): Load {
  const [load, setLoad] = React.useState<Load>({ state: "loading" });
  React.useEffect(() => {
    const controller = new AbortController();
    setLoad({ state: "loading" });
    (async () => {
      try {
        const res = await fetch(`/api/admin/properties/${encodeURIComponent(propertyId)}/checklist/move?jobType=${encodeURIComponent(jobType)}`, { cache: "no-store", signal: controller.signal });
        const body = await res.json().catch(() => null);
        if (controller.signal.aborted) return;
        if (!res.ok || !body?.difference || body.propertyId !== propertyId || body.jobType !== jobType) {
          setLoad({ state: "failed", message: typeof body?.error === "string" ? body.error : "Could not compare the checklists." });
          return;
        }
        setLoad({ state: "ready", view: body as MoveToLiveView });
      } catch {
        if (!controller.signal.aborted) setLoad({ state: "failed", message: "Could not compare the checklists. Check the connection." });
      }
    })();
    return () => controller.abort();
  }, [propertyId, jobType, attempt]);
  return load;
}

function groupBySection(items: LiveOnlyItem[]): { section: string; items: LiveOnlyItem[] }[] {
  const groups = new Map<string, LiveOnlyItem[]>();
  for (const item of items) groups.set(item.section, [...(groups.get(item.section) ?? []), item]);
  return Array.from(groups, ([section, grouped]) => ({ section, items: grouped }));
}

export function MoveToLivePanel({ propertyId, jobType, onSwitched }: { propertyId: string; jobType: string; onSwitched: (done: MoveDone) => void }) {
  const [attempt, setAttempt] = React.useState(0);
  const load = useMoveView(propertyId, jobType, attempt);
  /** Own-copy items NOT kept (everything is kept by default). */
  const [dropped, setDropped] = React.useState<Set<string>>(() => new Set());
  const [notDoneHere, setNotDoneHere] = React.useState<Set<string>>(() => new Set());
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<{ text: string; stale: boolean } | null>(null);

  if (load.state === "loading") return <p role="status" className={MUTED}>Comparing with the standard…</p>;
  if (load.state === "failed") {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-2 text-[0.8125rem]">
        <span className="text-[hsl(var(--e-danger))]">{load.message}</span>
        <EButton size="sm" variant="outline" onClick={() => setAttempt((value) => value + 1)}>Try again</EButton>
      </div>
    );
  }
  const { view } = load;
  const { difference } = view;
  const keptCount = difference.onlyInCopy.filter((item) => !dropped.has(item.key)).length;
  const blocked = view.startedJobs.length > 0;
  const liveGroups = groupBySection(difference.onlyInLive);
  /** A short list shows open; a long one shows one line per section. */
  const openAll = difference.onlyInLive.length <= 12;

  function toggle(set: React.Dispatch<React.SetStateAction<Set<string>>>, id: string) {
    set((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  async function switchNow() {
    if (saving || blocked) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/properties/${encodeURIComponent(propertyId)}/checklist/move`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "switch",
          jobType,
          ownTemplateId: view.ownCopy.id,
          revision: view.revision,
          keep: difference.onlyInCopy.filter((item) => !dropped.has(item.key)).map((item) => item.key),
          notDoneHere: Array.from(notDoneHere),
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.ok) {
        setError({ text: typeof body?.error === "string" ? body.error : "The checklist was not switched. Your choices are still here.", stale: body?.code === "STALE" });
        return;
      }
      onSwitched({ ...(body as MoveToLiveResult), label: view.label, ownCopyName: `${view.ownCopy.name} v${view.ownCopy.version}` });
    } catch {
      setError({ text: "The checklist was not switched. Check the connection; your choices are still here.", stale: false });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-label="Compare with the standard" className="space-y-3 rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] p-3">
      <p className="text-[0.875rem]">
        {view.label} here uses its own copy “{view.ownCopy.name}” v{view.ownCopy.version}. Switching builds it from the standard “{view.standard.name}” v{view.standard.version}
        {" "}with this property&apos;s amenities and tasks. {difference.matched} {difference.matched === 1 ? "item is" : "items are"} in both.
      </p>

      <fieldset disabled={saving} className="space-y-2">
        <legend className="text-[0.875rem] font-[600]">Only in this property&apos;s copy ({difference.onlyInCopy.length})</legend>
        {difference.onlyInCopy.length === 0 ? <p className={MUTED}>Nothing: the standard covers every item in the copy.</p> : (
          <>
            <p className={MUTED}>Ticked items become this property&apos;s own tasks for {view.label}. Unticked ones stop being asked.</p>
            <ul className="divide-y divide-[hsl(var(--e-border))] rounded-[var(--e-radius)] border border-[hsl(var(--e-border))]">
              {difference.onlyInCopy.map((item) => (
                <li key={item.key} className="px-3 py-2 text-[0.8125rem]">
                  <label className="flex min-h-11 items-start gap-2">
                    <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0" checked={!dropped.has(item.key)} onChange={() => toggle(setDropped, item.key)} />
                    <span className="min-w-0">
                      <span className="block">{item.label}{item.requiresPhoto ? <span className={MUTED}> · proof photo</span> : null}</span>
                      <span className={`block ${MUTED}`}>{item.section}</span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </>
        )}
      </fieldset>

      <fieldset disabled={saving} className="space-y-2">
        <legend className="text-[0.875rem] font-[600]">Only in the standard ({difference.onlyInLive.length})</legend>
        {difference.onlyInLive.length === 0 ? <p className={MUTED}>Nothing new: cleaners keep ticking the same items.</p> : (
          <>
            <p className={MUTED}>Cleaners start ticking these here. Open a section and tick “Not done here” for any that do not apply.</p>
            <div className="space-y-2">
              {liveGroups.map((group) => {
                const off = group.items.filter((item) => notDoneHere.has(item.id)).length;
                return (
                  <details key={group.section} open={openAll} className="rounded-[var(--e-radius)] border border-[hsl(var(--e-border))]">
                    <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-2 px-3 text-[0.8125rem] font-[550]">
                      <span className="min-w-0">{group.section}</span>
                      <span className={`shrink-0 ${MUTED}`}>{group.items.length} {group.items.length === 1 ? "item" : "items"}{off ? ` · ${off} not done here` : ""}</span>
                    </summary>
                    <ul className="divide-y divide-[hsl(var(--e-border))] border-t border-[hsl(var(--e-border))]">
                      {group.items.map((item) => (
                        <li key={item.id} className="flex items-center gap-3 px-3 py-1.5 text-[0.8125rem]">
                          <span className={`min-w-0 flex-1 ${notDoneHere.has(item.id) ? "text-[hsl(var(--e-muted-foreground))] line-through" : ""}`}>
                            {item.label} {item.origin === "amenity" ? <EPill tone="info">Amenity</EPill> : null}
                          </span>
                          <label className="flex min-h-11 shrink-0 items-center gap-1.5">
                            <input type="checkbox" className="h-4 w-4" checked={notDoneHere.has(item.id)} onChange={() => toggle(setNotDoneHere, item.id)} />
                            <span>Not done here<span className="sr-only">: {item.label}</span></span>
                          </label>
                        </li>
                      ))}
                    </ul>
                  </details>
                );
              })}
            </div>
          </>
        )}
      </fieldset>

      {blocked ? (
        <EAlert tone="warning" title="Wait for jobs in progress">
          {view.startedJobs.join(", ")} {view.startedJobs.length === 1 ? "has" : "have"} started on the own copy. Switch once {view.startedJobs.length === 1 ? "it is" : "they are"} submitted.
        </EAlert>
      ) : null}
      {error ? (
        <EAlert tone="danger" title="Not switched">
          {error.text}{" "}
          {error.stale ? <button type="button" className="font-[600] underline" onClick={() => { setError(null); setAttempt((value) => value + 1); }}>Compare again</button> : null}
        </EAlert>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <EButton disabled={saving || blocked} onClick={() => void switchNow()}>{saving ? "Switching…" : "Switch to standard + extras"}</EButton>
        <span className={MUTED}>
          {keptCount} kept as tasks · {notDoneHere.size} not done here. The own copy is kept and can be restored.
        </span>
      </div>
    </section>
  );
}

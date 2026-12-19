"use client";

/**
 * Settings › Cleaning focus (pilot "Cleaning focus", 2026-11-30): the office's
 * schedule of focus periods — add (two weeks by default, one week in one tap),
 * edit (refused when someone changed it meanwhile), end early — and, per
 * period, its jobs: with proof, not possible, missing, not finished yet.
 *
 * Reads GET /api/admin/settings/cleaning-focus (obsolete reads aborted, the
 * signal checked after parsing). Fields freeze while saving; a failed save
 * keeps the draft and says why; closing the form with "Not now" keeps the
 * draft. A count that could not be worked out says so, never zero.
 */
import * as React from "react";
import { CalendarRange, ChevronDown, Loader2, Plus, Sparkles } from "lucide-react";
import { EAlert, EBadge, EButton, ECard } from "@/components/v2/ui/primitives";
import { EConfirmModal, EField, EInput, ETextarea } from "@/components/v2/admin/estate-kit";
import {
  FOCUS_DEFAULT_DAYS,
  FOCUS_DEFAULT_JOB_TYPES,
  FOCUS_INSTRUCTIONS_MAX,
  FOCUS_JOB_OUTCOME_LABEL,
  FOCUS_SHORT_DAYS,
  FOCUS_TITLE_MAX,
  daysInclusive,
  defaultEndKey,
  formatDateKey,
  formatDateRange,
  type FocusJobOutcome,
} from "@/lib/cleaning-focus/model";
import type { FocusJobRow, FocusListView, FocusPeriodStatus, FocusPeriodView } from "@/lib/cleaning-focus/service";
import { SERVICE_JOB_TYPES, serviceLabel } from "@/lib/services/profile";

type ListPayload = FocusListView & { canManage: boolean };
type LoadState = { status: "loading" } | { status: "failed"; message: string } | { status: "ready"; data: ListPayload };

/** What the form holds while it is open (and after "Not now"). */
type FocusDraft = {
  /** The period being edited, or null for a new one. */
  editingId: string | null;
  expectedUpdatedAt: string | null;
  title: string;
  instructions: string;
  startDate: string;
  endDate: string;
  proofRequired: boolean;
  allProperties: boolean;
  propertyIds: string[];
  /** Job types it applies to: Airbnb turnover unless the office ticks others. */
  jobTypes: string[];
};

type FocusProperty = FocusListView["properties"][number];

/** "Airbnb turnover", or "Airbnb turnover and Commercial recurring". */
function jobTypesText(jobTypes: readonly string[]): string {
  const labels = jobTypes.map(serviceLabel);
  return labels.length <= 1 ? labels.join("") : `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
}

const MUTED = "text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]";

const STATUS_LABEL: Record<FocusPeriodStatus, string> = { ACTIVE: "Active now", UPCOMING: "Upcoming", FINISHED: "Finished", ENDED: "Ended early" };
const STATUS_TONE: Record<FocusPeriodStatus, "success" | "info" | "neutral" | "warning"> = { ACTIVE: "success", UPCOMING: "info", FINISHED: "neutral", ENDED: "warning" };
const OUTCOME_TONE: Record<FocusJobOutcome, "success" | "info" | "danger" | "neutral"> = { PHOTOS: "success", NOT_POSSIBLE: "info", MISSING: "danger", NOT_FINISHED: "neutral" };
const OUTCOME_ORDER: FocusJobOutcome[] = ["PHOTOS", "NOT_POSSIBLE", "MISSING", "NOT_FINISHED"];

function newDraft(todayKey: string): FocusDraft {
  return { editingId: null, expectedUpdatedAt: null, title: "", instructions: "", startDate: todayKey, endDate: defaultEndKey(todayKey), proofRequired: true, allProperties: false, propertyIds: [], jobTypes: [...FOCUS_DEFAULT_JOB_TYPES] };
}

function draftOf(period: FocusPeriodView): FocusDraft {
  return {
    editingId: period.id,
    expectedUpdatedAt: period.updatedAt,
    title: period.title,
    instructions: period.instructions,
    startDate: period.startDate,
    endDate: period.endDate,
    proofRequired: period.proofRequired,
    allProperties: period.allProperties,
    propertyIds: period.properties.map((property) => property.id),
    jobTypes: [...period.jobTypes],
  };
}

function formatWhen(value: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-AU", { timeZone, dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

async function readError(response: Response, fallback: string): Promise<string> {
  const body = (await response.json().catch(() => null)) as { error?: string } | null;
  return body?.error ?? fallback;
}

export function CleaningFocusWorkspace() {
  const [load, setLoad] = React.useState<LoadState>({ status: "loading" });
  const [draft, setDraft] = React.useState<FocusDraft | null>(null);
  const [formOpen, setFormOpen] = React.useState(false);
  const [notice, setNotice] = React.useState<string | null>(null);
  const controllerRef = React.useRef<AbortController | null>(null);

  const reload = React.useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    try {
      const response = await fetch("/api/admin/settings/cleaning-focus", { cache: "no-store", signal: controller.signal });
      const body = (await response.json().catch(() => null)) as (ListPayload & { error?: string }) | null;
      if (controller.signal.aborted) return;
      if (!response.ok || !body || !Array.isArray(body.periods)) {
        setLoad({ status: "failed", message: body?.error ?? "The focus periods could not be loaded." });
        return;
      }
      setLoad({ status: "ready", data: body });
    } catch {
      if (!controller.signal.aborted) setLoad({ status: "failed", message: "No connection. The focus periods could not be loaded." });
    }
  }, []);

  React.useEffect(() => {
    void reload();
    return () => controllerRef.current?.abort();
  }, [reload]);

  if (load.status === "loading") return <p role="status" className={MUTED}>Loading focus periods…</p>;
  if (load.status === "failed") {
    return (
      <EAlert tone="danger" title="Focus periods could not be loaded">
        <p>{load.message}</p>
        <EButton type="button" size="sm" variant="outline" className="mt-2" onClick={() => void reload()}>Try again</EButton>
      </EAlert>
    );
  }
  const { data } = load;
  const current = data.periods.filter((period) => period.status === "ACTIVE" || period.status === "UPCOMING").sort((a, b) => a.startDate.localeCompare(b.startDate));
  const past = data.periods.filter((period) => period.status === "FINISHED" || period.status === "ENDED");

  function openNew() {
    setNotice(null);
    setDraft((existing) => (existing && existing.editingId === null ? existing : newDraft(data.todayKey)));
    setFormOpen(true);
  }

  function openEdit(period: FocusPeriodView) {
    setNotice(null);
    setDraft((existing) => (existing && existing.editingId === period.id ? existing : draftOf(period)));
    setFormOpen(true);
  }

  function saved(message: string) {
    setDraft(null);
    setFormOpen(false);
    setNotice(message);
    void reload();
  }

  return (
    <div className="space-y-5">
      {data.pilot !== "ON" && data.pilot !== "SCOPED" ? (
        <EAlert tone="warning">
          The &ldquo;Cleaning focus&rdquo; pilot is {data.pilot === "UNREADABLE" ? "unreadable (counts as off)" : "off"}: cleaners see nothing and submitting never waits for focus proof until it is switched on in Settings › Pilot features. You can still plan focus periods here.
        </EAlert>
      ) : data.pilot === "SCOPED" ? (
        <EAlert tone="info">The pilot is on for selected people or properties only: other cleaners see nothing.</EAlert>
      ) : null}
      {!data.canManage ? <p className={MUTED}>You can view the focus periods. Adding or changing them needs Quality settings at manage, and is not possible while testing as someone.</p> : null}
      {notice ? <p role="status" className="text-[0.8125rem] text-[hsl(var(--e-success))]">{notice}</p> : null}

      <section aria-labelledby="focus-current" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="focus-current" className="text-[1rem] font-[650]">Current and upcoming</h2>
          {data.canManage && !formOpen ? (
            <EButton type="button" size="sm" onClick={openNew}>
              <Plus aria-hidden className="h-4 w-4" /> {draft && draft.editingId === null ? "Continue the new focus" : "Add focus period"}
            </EButton>
          ) : null}
        </div>
        {formOpen && draft ? (
          <FocusForm
            key={draft.editingId ?? "new"}
            draft={draft}
            setDraft={setDraft}
            properties={data.properties}
            todayKey={data.todayKey}
            onCancel={() => setFormOpen(false)}
            onSaved={saved}
          />
        ) : null}
        {current.length === 0 ? (
          <p className={MUTED}>No focus is active or planned. Add one to give cleaners an extra area to clean at the properties you choose.</p>
        ) : (
          current.map((period) => (
            <PeriodCard key={period.id} period={period} timeZone={data.timeZone} canManage={data.canManage && !formOpen} onEdit={() => openEdit(period)} onEnded={() => saved(`"${period.title}" was ended. It no longer applies from today.`)} />
          ))
        )}
      </section>

      {past.length > 0 ? (
        <details className="rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] p-3">
          <summary className="flex min-h-11 cursor-pointer items-center gap-2 text-[0.875rem] font-[600]">
            <ChevronDown aria-hidden className="h-4 w-4" /> Finished and ended ({past.length}, last 90 days)
          </summary>
          <div className="mt-3 space-y-3">
            {past.map((period) => (
              <PeriodCard key={period.id} period={period} timeZone={data.timeZone} canManage={false} onEdit={() => undefined} onEnded={() => undefined} />
            ))}
          </div>
        </details>
      ) : null}
    </div>
  );
}

function FocusForm({
  draft,
  setDraft,
  properties,
  todayKey,
  onCancel,
  onSaved,
}: {
  draft: FocusDraft;
  setDraft: React.Dispatch<React.SetStateAction<FocusDraft | null>>;
  properties: FocusProperty[];
  todayKey: string;
  onCancel: () => void;
  onSaved: (message: string) => void;
}) {
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [filter, setFilter] = React.useState("");
  const update = (patch: Partial<FocusDraft>) => setDraft((current) => (current ? { ...current, ...patch } : current));
  const length = draft.startDate && draft.endDate && draft.endDate >= draft.startDate ? daysInclusive(draft.startDate, draft.endDate) : null;
  const [showAllProperties, setShowAllProperties] = React.useState(false);
  // Properties with one of the ticked job types (from their recent and booked
  // jobs). Chosen ones always stay listed; unknown job types list everything.
  const typesKnown = properties.every((property) => property.jobTypes !== null);
  const matchesTypes = (property: FocusProperty) => property.jobTypes === null || property.jobTypes.some((type) => draft.jobTypes.includes(type));
  const shownProperties = properties.filter(
    (property) =>
      property.name.toLowerCase().includes(filter.trim().toLowerCase()) &&
      (showAllProperties || !typesKnown || matchesTypes(property) || draft.propertyIds.includes(property.id)),
  );

  function toggleJobType(type: string, checked: boolean) {
    update({ jobTypes: checked ? Array.from(new Set([...draft.jobTypes, type])) : draft.jobTypes.filter((value) => value !== type) });
  }

  function selectShown() {
    update({ propertyIds: Array.from(new Set([...draft.propertyIds, ...shownProperties.map((property) => property.id)])) });
  }

  function setStart(value: string) {
    // Keep the chosen length when the first day moves (two weeks unless changed).
    const days = length ?? FOCUS_DEFAULT_DAYS;
    update(value ? { startDate: value, endDate: defaultEndKey(value, days) } : { startDate: value });
  }

  function toggleProperty(id: string, checked: boolean) {
    update({ propertyIds: checked ? Array.from(new Set([...draft.propertyIds, id])) : draft.propertyIds.filter((value) => value !== id) });
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (saving) return;
    if (!draft.title.trim() || !draft.instructions.trim()) return setError("Give the focus a title and say what to clean and how.");
    if (!draft.startDate || !draft.endDate) return setError("Choose the first and last day.");
    if (draft.jobTypes.length === 0) return setError("Choose at least one job type.");
    if (!draft.allProperties && draft.propertyIds.length === 0) return setError("Choose at least one property, or all properties.");
    setSaving(true);
    setError(null);
    const focus = {
      title: draft.title.trim(),
      instructions: draft.instructions.trim(),
      startDate: draft.startDate,
      endDate: draft.endDate,
      proofRequired: draft.proofRequired,
      allProperties: draft.allProperties,
      propertyIds: draft.allProperties ? [] : draft.propertyIds,
      jobTypes: draft.jobTypes,
    };
    try {
      const response = draft.editingId
        ? await fetch(`/api/admin/settings/cleaning-focus/${encodeURIComponent(draft.editingId)}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "edit", expectedUpdatedAt: draft.expectedUpdatedAt, focus }),
          })
        : await fetch("/api/admin/settings/cleaning-focus", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(focus) });
      if (!response.ok) {
        setError(await readError(response, "Not saved. Your draft is kept; try again."));
        return;
      }
      onSaved(draft.editingId ? `"${focus.title}" was saved.` : `"${focus.title}" was added.`);
    } catch {
      setError("No connection. Not saved; your draft is kept.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <ECard className="p-4">
      <form onSubmit={submit} noValidate className="space-y-4">
        <h3 className="flex items-center gap-1.5 text-[0.9375rem] font-[650]">
          <Sparkles aria-hidden className="h-4 w-4" /> {draft.editingId ? "Edit focus period" : "New focus period"}
        </h3>
        <fieldset disabled={saving} className="space-y-4">
          <EField label="Title" hint={`What to focus on, in a few words (up to ${FOCUS_TITLE_MAX} characters). For example: Inside wardrobes.`}>
            <EInput value={draft.title} maxLength={FOCUS_TITLE_MAX} onChange={(event) => update({ title: event.target.value })} />
          </EField>
          <EField label="What to clean and how" hint="Cleaners read this on Today beside their matching jobs, and in Wrap up.">
            <ETextarea rows={4} value={draft.instructions} maxLength={FOCUS_INSTRUCTIONS_MAX} onChange={(event) => update({ instructions: event.target.value })} />
          </EField>
          <div className="grid gap-3 sm:grid-cols-2">
            <EField label="First day">
              <EInput type="date" value={draft.startDate} min={draft.editingId ? undefined : todayKey} onChange={(event) => setStart(event.target.value)} />
            </EField>
            <EField label="Last day" hint={length ? `${length} day${length === 1 ? "" : "s"}${draft.startDate && draft.endDate ? `: ${formatDateRange(draft.startDate, draft.endDate)}` : ""}` : "Choose a last day on or after the first day."}>
              <EInput type="date" value={draft.endDate} min={draft.startDate || todayKey} onChange={(event) => update({ endDate: event.target.value })} />
            </EField>
          </div>
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Length">
            <span className="text-[0.75rem] font-[550] text-[hsl(var(--e-text-secondary))]">Length:</span>
            <EButton type="button" size="sm" variant={length === FOCUS_DEFAULT_DAYS ? "gold" : "outline"} aria-pressed={length === FOCUS_DEFAULT_DAYS} disabled={!draft.startDate} onClick={() => update({ endDate: defaultEndKey(draft.startDate, FOCUS_DEFAULT_DAYS) })}>
              2 weeks
            </EButton>
            <EButton type="button" size="sm" variant={length === FOCUS_SHORT_DAYS ? "gold" : "outline"} aria-pressed={length === FOCUS_SHORT_DAYS} disabled={!draft.startDate} onClick={() => update({ endDate: defaultEndKey(draft.startDate, FOCUS_SHORT_DAYS) })}>
              1 week
            </EButton>
          </div>
          <label className="flex min-h-11 items-start gap-2 text-[0.875rem]">
            <input type="checkbox" className="mt-1 h-4 w-4 accent-[hsl(var(--e-gold))]" checked={draft.proofRequired} onChange={(event) => update({ proofRequired: event.target.checked })} />
            <span>
              Proof photo required
              <span className="block text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">Submitting waits for a photo, or &ldquo;Not possible at this property&rdquo; with a reason.</span>
            </span>
          </label>
          <fieldset className="space-y-2">
            <legend className="text-[0.75rem] font-[550] text-[hsl(var(--e-text-secondary))]">Job types</legend>
            <p className={MUTED}>The focus applies only to jobs of these types. Other cleans, such as a general clean or an end of lease, do not get it.</p>
            <div className="grid gap-x-3 sm:grid-cols-2">
              {SERVICE_JOB_TYPES.map((type) => (
                <label key={type} className="flex min-h-10 items-center gap-2 text-[0.8125rem]">
                  <input type="checkbox" className="h-4 w-4 accent-[hsl(var(--e-gold))]" checked={draft.jobTypes.includes(type)} onChange={(event) => toggleJobType(type, event.target.checked)} />
                  <span>{serviceLabel(type)}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset className="space-y-2">
            <legend className="text-[0.75rem] font-[550] text-[hsl(var(--e-text-secondary))]">Properties</legend>
            <label className="flex min-h-11 items-center gap-2 text-[0.875rem]">
              <input type="radio" name="focus-scope" checked={!draft.allProperties} onChange={() => update({ allProperties: false })} /> Selected properties
            </label>
            <label className="flex min-h-11 items-center gap-2 text-[0.875rem]">
              <input type="radio" name="focus-scope" checked={draft.allProperties} onChange={() => update({ allProperties: true })} /> Every property (for the job types above)
            </label>
            {!draft.allProperties ? (
              <div className="space-y-2 rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] p-2.5">
                <EField label="Find a property">
                  <EInput value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Type part of a name" />
                </EField>
                <div className="flex flex-wrap items-center gap-2">
                  <p className={MUTED}>{draft.propertyIds.length} chosen</p>
                  <EButton type="button" size="sm" variant="outline" disabled={shownProperties.length === 0} onClick={selectShown}>Select all shown</EButton>
                </div>
                {typesKnown ? (
                  <label className="flex min-h-10 items-center gap-2 text-[0.8125rem]">
                    <input type="checkbox" className="h-4 w-4 accent-[hsl(var(--e-gold))]" checked={showAllProperties} onChange={(event) => setShowAllProperties(event.target.checked)} />
                    <span>Show every property (not only those with these job types in the last 6 months or booked ahead)</span>
                  </label>
                ) : (
                  <p className={MUTED}>The job types of properties could not be read, so every property is listed.</p>
                )}
                <ul className="max-h-64 space-y-0.5 overflow-y-auto">
                  {shownProperties.map((property) => (
                    <li key={property.id}>
                      <label className="flex min-h-10 items-center gap-2 text-[0.8125rem]">
                        <input type="checkbox" className="h-4 w-4 accent-[hsl(var(--e-gold))]" checked={draft.propertyIds.includes(property.id)} onChange={(event) => toggleProperty(property.id, event.target.checked)} />
                        <span className="min-w-0 [overflow-wrap:anywhere]">{property.name}</span>
                      </label>
                    </li>
                  ))}
                  {shownProperties.length === 0 ? <li className={MUTED}>No property matches.</li> : null}
                </ul>
              </div>
            ) : null}
          </fieldset>
        </fieldset>
        <p className={MUTED}>Only one focus can apply to a job: periods may not share a day at the same property for the same job type. Add another focus for other properties.</p>
        {error ? <EAlert tone="danger">{error}</EAlert> : null}
        <div className="flex flex-wrap gap-2">
          <EButton type="submit" size="sm" variant="gold" disabled={saving}>
            {saving ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : null} {draft.editingId ? "Save changes" : "Add focus period"}
          </EButton>
          <EButton type="button" size="sm" variant="ghost" disabled={saving} onClick={onCancel}>Not now</EButton>
        </div>
      </form>
    </ECard>
  );
}

function PeriodCard({ period, timeZone, canManage, onEdit, onEnded }: { period: FocusPeriodView; timeZone: string; canManage: boolean; onEdit: () => void; onEnded: () => void }) {
  const [confirmEnd, setConfirmEnd] = React.useState(false);
  const [ending, setEnding] = React.useState(false);
  const [endError, setEndError] = React.useState<string | null>(null);
  const editable = canManage && (period.status === "ACTIVE" || period.status === "UPCOMING");

  async function end() {
    setEnding(true);
    setEndError(null);
    try {
      const response = await fetch(`/api/admin/settings/cleaning-focus/${encodeURIComponent(period.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "end", expectedUpdatedAt: period.updatedAt }),
      });
      if (!response.ok) {
        setEndError(await readError(response, "It was not ended. Try again."));
        return;
      }
      setConfirmEnd(false);
      onEnded();
    } catch {
      setEndError("No connection. It was not ended.");
    } finally {
      setEnding(false);
    }
  }

  return (
    <ECard className="space-y-3 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <h3 className="text-[0.9375rem] font-[650] [overflow-wrap:anywhere]">{period.title}</h3>
          <p className="flex flex-wrap items-center gap-2 text-[0.8125rem]">
            <EBadge tone={STATUS_TONE[period.status]} soft>{STATUS_LABEL[period.status]}</EBadge>
            <span className="inline-flex items-center gap-1"><CalendarRange aria-hidden className="h-3.5 w-3.5" /> {formatDateRange(period.startDate, period.endDate)} · {daysInclusive(period.startDate, period.endDate)} days</span>
          </p>
        </div>
        {editable ? (
          <div className="flex flex-wrap gap-2">
            <EButton type="button" size="sm" variant="outline" onClick={onEdit}>Edit</EButton>
            <EButton type="button" size="sm" variant="outline" onClick={() => setConfirmEnd(true)}>End early</EButton>
          </div>
        ) : null}
      </div>
      <p className="whitespace-pre-wrap text-[0.8125rem] text-[hsl(var(--e-text-secondary))] [overflow-wrap:anywhere]">{period.instructions}</p>
      <p className={MUTED}>
        {period.proofRequired ? "Proof photo required" : "No proof required"} ·{" "}
        {jobTypesText(period.jobTypes)} ·{" "}
        {period.allProperties ? "Every property" : `${period.properties.length} propert${period.properties.length === 1 ? "y" : "ies"}: ${period.properties.map((property) => property.name).join(", ")}`}
      </p>
      {period.status === "ENDED" ? (
        <p className={MUTED}>
          Ended by {period.endedBy ?? "Unknown person"}{period.endedAt ? ` on ${formatWhen(period.endedAt, timeZone)}` : ""}.{" "}
          {period.lastDay ? `It applied up to ${formatDateKey(period.lastDay)}.` : "It was ended on or before its first day, so it no longer applies to any job. Proof already added stays on the jobs."}
        </p>
      ) : null}
      <OutcomeCounts period={period} />
      <JobsDisclosure focusId={period.id} timeZone={timeZone} />
      <p className="text-[0.75rem] text-[hsl(var(--e-text-faint))]">
        Added by {period.createdBy} on {formatWhen(period.createdAt, timeZone)}
        {period.updatedBy ? ` · Last changed by ${period.updatedBy} on ${formatWhen(period.updatedAt, timeZone)}` : ""}
      </p>
      <EConfirmModal
        open={confirmEnd}
        onClose={() => (ending ? undefined : setConfirmEnd(false))}
        tier="ordinary"
        title={`End "${period.title}" early?`}
        description="It stops applying from today: no card, popup or proof gate on today's or later jobs. Proof already added stays on the jobs."
        confirmLabel="End early"
        loading={ending}
        error={endError}
        onConfirm={end}
      />
    </ECard>
  );
}

function OutcomeCounts({ period }: { period: FocusPeriodView }) {
  if (!period.counts || period.jobsTotal === null) {
    return <p role="status" className="text-[0.8125rem] text-[hsl(var(--e-warning))]">Jobs in this period could not be counted. The numbers are unknown, not zero.</p>;
  }
  const counts = period.counts;
  return (
    <div className="space-y-1">
      <ul className="flex flex-wrap gap-2 text-[0.8125rem]" aria-label="Jobs in this period">
        <li className="font-[600]">{period.jobsTotal} job{period.jobsTotal === 1 ? "" : "s"}</li>
        {OUTCOME_ORDER.map((outcome) => (
          <li key={outcome}>
            <EBadge tone={OUTCOME_TONE[outcome]} soft>{FOCUS_JOB_OUTCOME_LABEL[outcome]}: {counts[outcome]}</EBadge>
          </li>
        ))}
      </ul>
      {period.countsCapped ? <p className={MUTED}>More jobs than can be counted at once: only the first 2,000 are included.</p> : null}
    </div>
  );
}

type JobsState = { status: "idle" } | { status: "loading" } | { status: "failed"; message: string } | { status: "ready"; jobs: FocusJobRow[]; capped: boolean };

/** "Jobs in this period": read only when opened (lazy), cancelled when closed. */
function JobsDisclosure({ focusId, timeZone }: { focusId: string; timeZone: string }) {
  const [open, setOpen] = React.useState(false);
  const [state, setState] = React.useState<JobsState>({ status: "idle" });
  const controllerRef = React.useRef<AbortController | null>(null);

  const read = React.useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setState({ status: "loading" });
    try {
      const response = await fetch(`/api/admin/settings/cleaning-focus/${encodeURIComponent(focusId)}`, { cache: "no-store", signal: controller.signal });
      const body = (await response.json().catch(() => null)) as { focusId?: string; jobs?: FocusJobRow[]; capped?: boolean; error?: string } | null;
      if (controller.signal.aborted) return;
      if (!response.ok || !body || body.focusId !== focusId || !Array.isArray(body.jobs)) {
        setState({ status: "failed", message: body?.error ?? "The jobs could not be loaded." });
        return;
      }
      setState({ status: "ready", jobs: body.jobs, capped: body.capped === true });
    } catch {
      if (!controller.signal.aborted) setState({ status: "failed", message: "No connection. The jobs could not be loaded." });
    }
  }, [focusId]);

  React.useEffect(() => () => controllerRef.current?.abort(), []);

  function toggle() {
    const next = !open;
    setOpen(next);
    if (next && state.status !== "ready") void read();
    if (!next) controllerRef.current?.abort();
  }

  return (
    <div>
      <EButton type="button" size="sm" variant="ghost" aria-expanded={open} onClick={toggle}>
        <ChevronDown aria-hidden className={`h-4 w-4 transition-transform ${open ? "rotate-180" : ""}`} /> Jobs in this period
      </EButton>
      {open ? (
        <div className="mt-2">
          {state.status === "loading" || state.status === "idle" ? <p role="status" className={MUTED}>Loading jobs…</p> : null}
          {state.status === "failed" ? (
            <div className="space-y-2">
              <p role="alert" className="text-[0.8125rem] text-[hsl(var(--e-danger))]">{state.message}</p>
              <EButton type="button" size="sm" variant="outline" onClick={() => void read()}>Try again</EButton>
            </div>
          ) : null}
          {state.status === "ready" ? (
            state.jobs.length === 0 ? (
              <p className={MUTED}>No jobs in this period yet.</p>
            ) : (
              <div className="min-w-0 overflow-x-auto" role="region" aria-label="Jobs in this period" tabIndex={0}>
                <table className="w-full min-w-[36rem] text-left text-[0.8125rem]">
                  <thead className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
                    <tr>
                      <th className="py-1.5 pr-3 font-[550]">Job</th>
                      <th className="py-1.5 pr-3 font-[550]">Day</th>
                      <th className="py-1.5 pr-3 font-[550]">Property</th>
                      <th className="py-1.5 pr-3 font-[550]">Focus proof</th>
                      <th className="py-1.5 font-[550]">Who and when</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[hsl(var(--e-border))]">
                    {state.jobs.map((job) => (
                      <tr key={job.jobId} className="align-top">
                        <td className="py-1.5 pr-3"><a href={job.jobHref} className="text-[hsl(var(--e-accent-portal))] hover:underline">{job.jobNumber}</a></td>
                        <td className="py-1.5 pr-3 whitespace-nowrap">{formatDateKey(job.date)}</td>
                        <td className="py-1.5 pr-3 [overflow-wrap:anywhere]">{job.propertyName}</td>
                        <td className="py-1.5 pr-3">
                          <EBadge tone={OUTCOME_TONE[job.outcome]} soft>{job.outcomeLabel}</EBadge>
                          {job.photoCount > 0 ? <span className="ml-1.5">{job.photoCount} photo{job.photoCount === 1 ? "" : "s"}</span> : null}
                          {job.notPossibleReason ? <span className="mt-0.5 block text-[0.75rem] [overflow-wrap:anywhere]">Not possible: {job.notPossibleReason}</span> : null}
                        </td>
                        <td className="py-1.5 text-[0.75rem]">{job.recordedBy ? `${job.recordedBy}, ${formatWhen(job.recordedAt!, timeZone)}` : "–"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {state.capped ? <p className={MUTED}>Only the first 2,000 jobs are listed.</p> : null}
              </div>
            )
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

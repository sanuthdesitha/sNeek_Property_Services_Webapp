"use client";

/**
 * Settings › Review flags (pilot "Review flags and Needs review list",
 * 2026-11-28): the thresholds the Needs review list uses. Administrators save;
 * operations managers see the same numbers read-only. Fields freeze while
 * saving; a failed save keeps what was typed and says why.
 */
import * as React from "react";
import { EAlert, EButton, ECard } from "@/components/v2/ui/primitives";
import { EField, EInput } from "@/components/v2/admin/estate-kit";
import type { ReviewFlagSettings } from "@/lib/quality/review/settings";

type Payload = {
  readable: boolean;
  settings: ReviewFlagSettings;
  defaults: ReviewFlagSettings;
  changedAt: string | null;
  changedBy: string | null;
  canEdit: boolean;
  pilot: string;
};
type Load = { status: "loading" } | { status: "failed"; message: string } | { status: "ready"; data: Payload };
type Save = { status: "idle" } | { status: "saving" } | { status: "failed"; message: string } | { status: "saved" };

/** Text in the boxes, so a half-typed number is kept as typed. */
type Draft = Record<"shortSharePercent" | "photoBurstMinutes" | "photoBurstMinPhotos" | "sampleOneIn" | "baseMinutes" | "perBedroomMinutes" | "perBathroomMinutes", string>;

const MUTED = "text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]";

function toDraft(settings: ReviewFlagSettings): Draft {
  const text = (value: number | null) => (value === null ? "" : String(value));
  return {
    shortSharePercent: text(settings.shortSharePercent),
    photoBurstMinutes: text(settings.photoBurstMinutes),
    photoBurstMinPhotos: text(settings.photoBurstMinPhotos),
    sampleOneIn: text(settings.sampleOneIn),
    baseMinutes: text(settings.estimate.baseMinutes),
    perBedroomMinutes: text(settings.estimate.perBedroomMinutes),
    perBathroomMinutes: text(settings.estimate.perBathroomMinutes),
  };
}

function whole(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isInteger(n) ? n : Number.NaN;
}

function fromDraft(draft: Draft): ReviewFlagSettings | string {
  const required = { shortSharePercent: whole(draft.shortSharePercent), photoBurstMinutes: whole(draft.photoBurstMinutes), photoBurstMinPhotos: whole(draft.photoBurstMinPhotos), sampleOneIn: whole(draft.sampleOneIn) };
  if (Object.values(required).some((value) => value === null || Number.isNaN(value))) return "Fill in the share, the photo window and the sample with whole numbers.";
  const estimate = { baseMinutes: whole(draft.baseMinutes), perBedroomMinutes: whole(draft.perBedroomMinutes), perBathroomMinutes: whole(draft.perBathroomMinutes) };
  if (Object.values(estimate).some((value) => Number.isNaN(value))) return "The estimate takes whole minutes, or leave a box empty.";
  return { shortSharePercent: required.shortSharePercent!, photoBurstMinutes: required.photoBurstMinutes!, photoBurstMinPhotos: required.photoBurstMinPhotos!, sampleOneIn: required.sampleOneIn!, estimate };
}

function formatWhen(value: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-AU", { timeZone, dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

export function ReviewFlagSettingsForm({ timeZone }: { timeZone: string }) {
  const [load, setLoad] = React.useState<Load>({ status: "loading" });
  const [draft, setDraft] = React.useState<Draft | null>(null);
  const [save, setSave] = React.useState<Save>({ status: "idle" });
  const [version, setVersion] = React.useState(0);

  React.useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch("/api/admin/settings/review-flags", { cache: "no-store", signal: controller.signal });
        const body = (await response.json().catch(() => null)) as (Payload & { error?: string }) | null;
        if (controller.signal.aborted) return;
        if (!response.ok || !body?.settings) return setLoad({ status: "failed", message: body?.error ?? "Could not load the review flag settings." });
        setLoad({ status: "ready", data: body });
        setDraft(toDraft(body.settings));
      } catch {
        if (!controller.signal.aborted) setLoad({ status: "failed", message: "Could not load the review flag settings." });
      }
    })();
    return () => controller.abort();
  }, [version]);

  if (load.status === "loading") return <p role="status" className={MUTED}>Loading settings…</p>;
  if (load.status === "failed" || !draft) {
    return (
      <EAlert tone="danger" title="Settings could not be loaded">
        <p>{load.status === "failed" ? load.message : "Could not load the review flag settings."}</p>
        <EButton type="button" size="sm" variant="outline" className="mt-2" onClick={() => setVersion((value) => value + 1)}>Try again</EButton>
      </EAlert>
    );
  }
  const { data } = load;
  const saving = save.status === "saving";
  const locked = !data.canEdit || saving;
  const set = (key: keyof Draft) => (event: React.ChangeEvent<HTMLInputElement>) => {
    const value = event.target.value;
    setDraft((current) => (current ? { ...current, [key]: value } : current));
    if (save.status === "saved") setSave({ status: "idle" });
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const parsed = fromDraft(draft);
    if (typeof parsed === "string") return setSave({ status: "failed", message: parsed });
    setSave({ status: "saving" });
    try {
      const response = await fetch("/api/admin/settings/review-flags", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ settings: parsed }) });
      const body = (await response.json().catch(() => null)) as (Payload & { error?: string }) | null;
      if (!response.ok || !body?.settings) return setSave({ status: "failed", message: body?.error ?? "Could not save. Nothing was changed." });
      setLoad({ status: "ready", data: body });
      setDraft(toDraft(body.settings));
      setSave({ status: "saved" });
    } catch {
      setSave({ status: "failed", message: "Could not reach the server. Nothing was changed; your numbers are kept." });
    }
  };

  return (
    <form className="space-y-4" onSubmit={submit} noValidate>
      {data.pilot !== "ON" && data.pilot !== "SCOPED" ? (
        <EAlert tone="warning">The &ldquo;Review flags and Needs review list&rdquo; pilot is {data.pilot === "UNREADABLE" ? "unreadable (counts as off)" : "off"}: nothing is flagged and the list is hidden until it is on (Settings › Pilot features).</EAlert>
      ) : null}
      {!data.readable ? <EAlert tone="warning">The saved settings could not be read, so the defaults below are in use.</EAlert> : null}
      {!data.canEdit ? <p className={MUTED}>Only an administrator can change these settings.</p> : null}

      <ECard className="space-y-4 p-4">
        <h2 className="text-[1rem] font-[650]">Time on site</h2>
        <p className={MUTED}>The whole job&rsquo;s time on site (clock-in to clock-out without pauses; several cleaners counted once) against the expected time: the job&rsquo;s hours, else the property&rsquo;s hours, else the estimate below. No expected time means no flag.</p>
        <EField label="Flag &ldquo;Much shorter than expected&rdquo; under (% of the expected time)" hint={`10 to 90. Default ${data.defaults.shortSharePercent}.`}>
          <EInput inputMode="numeric" value={draft.shortSharePercent} onChange={set("shortSharePercent")} disabled={locked} />
        </EField>
        <div className="grid gap-3 sm:grid-cols-3">
          <EField label="Estimate: base minutes" hint="Empty = no estimate.">
            <EInput inputMode="numeric" value={draft.baseMinutes} onChange={set("baseMinutes")} disabled={locked} />
          </EField>
          <EField label="Minutes per bedroom" hint="Empty counts as 0.">
            <EInput inputMode="numeric" value={draft.perBedroomMinutes} onChange={set("perBedroomMinutes")} disabled={locked} />
          </EField>
          <EField label="Minutes per bathroom" hint="Empty counts as 0.">
            <EInput inputMode="numeric" value={draft.perBathroomMinutes} onChange={set("perBathroomMinutes")} disabled={locked} />
          </EField>
        </div>
      </ECard>

      <ECard className="space-y-4 p-4">
        <h2 className="text-[1rem] font-[650]">Photos and sample</h2>
        <p className={MUTED}>Only photos whose camera time was recorded are compared. Where a photo comes from (in-app camera, another camera app or the gallery) is never a flag.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <EField label="All photos within (minutes)" hint={`1 to 60. Default ${data.defaults.photoBurstMinutes}.`}>
            <EInput inputMode="numeric" value={draft.photoBurstMinutes} onChange={set("photoBurstMinutes")} disabled={locked} />
          </EField>
          <EField label="…when there are at least (photos)" hint={`2 to 200. Default ${data.defaults.photoBurstMinPhotos}.`}>
            <EInput inputMode="numeric" value={draft.photoBurstMinPhotos} onChange={set("photoBurstMinPhotos")} disabled={locked} />
          </EField>
        </div>
        <EField label="Random sample: 1 in N submissions without a flag" hint={`0 = no sample. Default ${data.defaults.sampleOneIn}. The same submissions stay in the sample when the list reloads.`}>
          <EInput inputMode="numeric" value={draft.sampleOneIn} onChange={set("sampleOneIn")} disabled={locked} />
        </EField>
      </ECard>

      {save.status === "failed" ? <EAlert tone="danger">{save.message}</EAlert> : null}
      {save.status === "saved" ? <p role="status" className={MUTED}>Saved.</p> : null}
      <div className="flex flex-wrap items-center gap-3">
        {data.canEdit ? <EButton type="submit" size="sm" disabled={saving}>{saving ? "Saving…" : "Save review flags"}</EButton> : null}
        <span className={MUTED}>{data.changedAt ? `Last changed ${formatWhen(data.changedAt, timeZone)}${data.changedBy ? ` by ${data.changedBy}` : ""}.` : "Not changed yet: the defaults are in use."}</span>
      </div>
    </form>
  );
}

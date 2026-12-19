"use client";

/**
 * Checklist cover (Forms › Job forms, 2026-12-19). A closed disclosure that,
 * when opened, lists the 17 job types with the form new jobs of that type get.
 * A type with nothing published can start a draft from its standard scope
 * (the existing "generate job form" action), which opens in the builder to
 * check and publish. Nothing is published from here.
 */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronDown } from "lucide-react";
import { EAlert, EButton, ECard } from "@/components/v2/ui/primitives";
import { EPill, type EPillTone } from "@/components/v2/ui/pill";
import type { ChecklistCoverRow, ChecklistCoverStatus } from "@/lib/forms/checklist-cover";

type CoverPayload = { rows: ChecklistCoverRow[]; recentDays: number };

type CoverLoad =
  | { state: "idle" }
  | { state: "loading"; previous: CoverPayload | null }
  | { state: "failed"; message: string; previous: CoverPayload | null }
  | { state: "ready"; data: CoverPayload };

const STATUS_PILL: Record<ChecklistCoverStatus, { text: string; tone: EPillTone }> = {
  live: { text: "Live", tone: "ok" },
  draft: { text: "Draft only", tone: "warn" },
  none: { text: "No checklist", tone: "bad" },
};

function shownData(load: CoverLoad): CoverPayload | null {
  if (load.state === "ready") return load.data;
  if (load.state === "loading" || load.state === "failed") return load.previous;
  return null;
}

function useCover(open: boolean) {
  const [load, setLoad] = React.useState<CoverLoad>({ state: "idle" });
  const [attempt, setAttempt] = React.useState(0);

  React.useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setLoad((current) => ({ state: "loading", previous: shownData(current) }));
    (async () => {
      try {
        const res = await fetch("/api/admin/form-templates/cover", { cache: "no-store", signal: controller.signal });
        const body = await res.json().catch(() => null);
        if (controller.signal.aborted) return;
        if (!res.ok || !body || !Array.isArray(body.rows)) {
          const message = typeof body?.error === "string" ? body.error : "Could not load the checklist cover.";
          setLoad((current) => ({ state: "failed", message, previous: shownData(current) }));
          return;
        }
        setLoad({ state: "ready", data: body as CoverPayload });
      } catch {
        if (controller.signal.aborted) return;
        setLoad((current) => ({ state: "failed", message: "Could not load the checklist cover.", previous: shownData(current) }));
      }
    })();
    return () => controller.abort();
  }, [open, attempt]);

  return { load, reload: () => setAttempt((value) => value + 1) };
}

function CoverRow({ row, canWrite, busy, disabled, onGenerate }: { row: ChecklistCoverRow; canWrite: boolean; busy: boolean; disabled: boolean; onGenerate: (row: ChecklistCoverRow) => void }) {
  const pill = STATUS_PILL[row.status];
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-[hsl(var(--e-border))] px-4 py-2.5 first:border-t-0">
      <div className="min-w-0 flex-1 basis-56">
        <p className="flex flex-wrap items-center gap-2 text-[0.875rem] font-[600]">
          {row.label} <EPill tone={pill.tone}>{pill.text}</EPill>
        </p>
        <p className="text-[0.8125rem] text-[hsl(var(--e-text-secondary))]">
          {row.live ? `Jobs get “${row.live.name}” v${row.live.version}.` : row.draft ? `Jobs open with no checklist until “${row.draft.name}” is published.` : "Jobs of this type open with no checklist."}
          {row.propertyCopies > 0 ? ` ${row.propertyCopies} ${row.propertyCopies === 1 ? "property uses its" : "properties use their"} own copy.` : ""}
          {row.recentJobs === null ? "" : ` ${row.recentJobs} ${row.recentJobs === 1 ? "job" : "jobs"} in 90 days.`}
        </p>
        {row.filedFromKind ? (
          <p className="text-[0.8125rem] text-[hsl(var(--e-warning-foreground,var(--e-text-secondary)))]">
            This is a {row.filedFromKind} form filed under {row.label}. Check it is the right form for these jobs.
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-2">
        {row.live ? (
          <EButton asChild size="sm" variant="outline"><Link href={`/v2/admin/forms/${row.live.id}/edit`}>Open form</Link></EButton>
        ) : null}
        {row.draft ? (
          <EButton asChild size="sm" variant={row.live ? "ghost" : "outline"}><Link href={`/v2/admin/forms/${row.draft.id}/edit`}>Open draft</Link></EButton>
        ) : null}
        {!row.live && !row.draft && canWrite ? (
          row.standardItems === null ? (
            <span className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">No standard scope to start from</span>
          ) : (
            <EButton size="sm" onClick={() => onGenerate(row)} disabled={disabled} aria-label={`Start a draft for ${row.label} from the standard scope`}>
              {busy ? "Starting…" : `Start draft (${row.standardItems} items)`}
            </EButton>
          )
        ) : null}
      </div>
    </li>
  );
}

export function ChecklistCoverPanel({ canWrite }: { canWrite: boolean }) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const { load, reload } = useCover(open);
  const [busyType, setBusyType] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const data = shownData(load);
  const live = data ? data.rows.filter((row) => row.status === "live").length : null;
  const panelId = React.useId();

  async function generate(row: ChecklistCoverRow) {
    if (busyType) return;
    setBusyType(row.jobType);
    setError(null);
    try {
      const res = await fetch("/api/admin/checklists/generate-form", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobType: row.jobType, name: `${row.label} checklist` }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || typeof body?.templateId !== "string") {
        setError(typeof body?.error === "string" ? body.error : `Could not start a draft for ${row.label}.`);
        setBusyType(null);
        reload();
        return;
      }
      router.push(`/v2/admin/forms/${body.templateId}/edit`);
    } catch {
      setError(`Could not start a draft for ${row.label}. Check the connection and try again.`);
      setBusyType(null);
    }
  }

  return (
    <ECard className="overflow-hidden p-0">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
        className="flex min-h-11 w-full items-center justify-between gap-3 px-4 py-2.5 text-left"
      >
        <span className="min-w-0">
          <span className="block text-[0.9375rem] font-[600]">Checklist cover by job type</span>
          <span className="block text-[0.8125rem] text-[hsl(var(--e-text-secondary))]">
            {live === null || !data ? "Which form each of the 17 job types gets." : `${live} of ${data.rows.length} job types have a live checklist.`}
          </span>
        </span>
        <ChevronDown aria-hidden className={`h-4 w-4 shrink-0 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open ? (
        <div id={panelId} className="border-t border-[hsl(var(--e-border))]">
          {error ? <div className="px-4 pt-3"><EAlert tone="danger" title="Not done">{error}</EAlert></div> : null}
          {load.state === "failed" ? (
            <div role="alert" className="flex flex-wrap items-center gap-2 px-4 py-3 text-[0.8125rem]">
              <span className="text-[hsl(var(--e-danger))]">{data ? "Showing the last loaded list. " : ""}{load.message}</span>
              <EButton size="sm" variant="outline" onClick={reload}>Try again</EButton>
            </div>
          ) : null}
          {!data && load.state === "loading" ? <p role="status" className="px-4 py-3 text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">Loading…</p> : null}
          {data ? (
            <ul aria-label="Checklist cover">
              {data.rows.map((row) => (
                <CoverRow key={row.jobType} row={row} canWrite={canWrite} busy={busyType === row.jobType} disabled={busyType !== null} onGenerate={(next) => void generate(next)} />
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </ECard>
  );
}

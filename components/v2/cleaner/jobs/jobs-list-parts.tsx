/**
 * Parts of the cleaner Jobs list (`/v2/cleaner/jobs`): date chips, the search
 * and dates disclosure, the featured next job, day groups and job cards.
 *
 * Presentational only — the server page reads and scopes every value. No
 * "use client": the date inputs live in a native <details>/<form> (GET), and
 * the only interactive children (Accept/Decline) are client components of
 * their own, rendered by the page through OfferCard.
 */
import Link from "next/link";
import { CalendarDays, ChevronRight, MapPin, Navigation, Search, SlidersHorizontal } from "lucide-react";
import { EBadge, EButton, ECard } from "@/components/v2/ui/primitives";
import { EInput, ELabel } from "@/components/v2/cleaner/fields";
import { JobStatusIcon } from "@/components/shared/job-status-icon";
import { CleanerTimingSummary } from "@/components/v2/cleaner/timing-summary";
import { statusTintStyle } from "@/lib/jobs/status-presentation";
import { STATUS_LABELS } from "@/lib/jobs/status-labels";
import { statusTone } from "@/lib/cleaner/today-view";
import type { JobTimingBadges } from "@/lib/jobs/timing-badges";
import {
  clearFiltersHref,
  dayDateLabel,
  hasActiveFilters,
  jobCountLabel,
  presetHref,
  relativeDayName,
  type JobsListPreset,
  type JobsListQuery,
  type NextUpKind,
} from "@/lib/cleaner/jobs-list-view";
import { toneMutedClass, toneNoticeClass } from "@/components/v2/ui/tone-band";
import { cn } from "@/lib/utils";

/** One job as the list shows it. Built by the server page from its scoped read. */
export interface CleanerJobCardView {
  id: string;
  propertyName: string;
  suburb: string | null;
  /** Full address line; empty when the property has none. */
  address: string;
  jobTypeLabel: string;
  status: string;
  /** Sydney calendar day of the job (yyyy-MM-dd). */
  dateKey: string;
  startTime: string | null;
  dueTime: string | null;
  sameDayCheckin: boolean;
  sameDayCheckinTime: string | null;
  timingBadges: JobTimingBadges | null;
  /** The cleaner's own assignment still waits for Accept/Decline. */
  pending: boolean;
  /** Directions link, only while the cleaner still has to go there. */
  directionsHref: string | null;
}

export function jobStatusLabel(status: string): string {
  return STATUS_LABELS[status] ?? status.replace(/_/g, " ").toLowerCase();
}

/* ── Date chips ────────────────────────────────────────────────────────── */

const CHIPS: ReadonlyArray<{ preset: JobsListPreset; label: string }> = [
  { preset: "", label: "Any date" },
  { preset: "today", label: "Today" },
  { preset: "tomorrow", label: "Tomorrow" },
  { preset: "week", label: "This week" },
  { preset: "custom", label: "Pick dates" },
];

const CHIP_BASE =
  "inline-flex min-h-11 shrink-0 items-center whitespace-nowrap rounded-[var(--e-radius-pill)] border px-4 text-[0.8125rem] font-[550] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--e-ring))]";

export function JobsDateChips({ query }: { query: JobsListQuery }) {
  return (
    <nav aria-label="Date range" className="-mx-1 overflow-x-auto px-1 pb-1">
      <ul className="flex gap-2">
        {CHIPS.map((chip) => {
          const active = query.activePreset === chip.preset;
          return (
            <li key={chip.preset || "any"}>
              <Link
                href={presetHref(query, chip.preset)}
                scroll={false}
                aria-current={active ? "page" : undefined}
                className={cn(
                  CHIP_BASE,
                  active
                    ? "border-[hsl(var(--e-primary))] bg-[hsl(var(--e-primary))] text-[hsl(var(--e-primary-foreground))] shadow-[var(--e-elevation-1)]"
                    : "border-[hsl(var(--e-border-strong))] bg-[hsl(var(--e-surface))] text-[hsl(var(--e-text-secondary))] hover:bg-[hsl(var(--e-muted))] hover:text-[hsl(var(--e-foreground))]",
                )}
              >
                {chip.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/* ── Search and dates ──────────────────────────────────────────────────── */

/**
 * Search and the free date range in one native disclosure. It starts open
 * when a search or a picked range is in use, so the active filter is visible.
 * Submitting the dates is the "Pick dates" path (preset=custom).
 */
export function JobsSearchDisclosure({ query }: { query: JobsListQuery }) {
  const filtered = hasActiveFilters(query);
  // Only a picked range fills the date inputs. A chip's dates (Today, This
  // week) must not ride along with a later search and silently narrow it.
  const customRange = query.activePreset === "custom";
  const openByDefault = Boolean(query.q) || query.activePreset === "custom";
  const summaryBits = [
    query.q ? `“${query.q}”` : null,
    query.activePreset === "custom" && (query.fromKey || query.toKey)
      ? `${query.fromKey ?? "…"} to ${query.toKey ?? "…"}`
      : null,
  ].filter(Boolean);
  return (
    <details open={openByDefault} className="group rounded-[var(--e-radius-lg)] border border-[hsl(var(--e-border))] bg-[hsl(var(--e-surface))]">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-[var(--e-radius-lg)] px-4 py-2 text-[0.875rem] font-[550] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[hsl(var(--e-ring))] [&::-webkit-details-marker]:hidden">
        <SlidersHorizontal className="h-4 w-4 shrink-0 text-[hsl(var(--e-muted-foreground))]" aria-hidden />
        <span>Search and dates</span>
        {summaryBits.length ? (
          <span className="min-w-0 truncate text-[0.8125rem] font-normal text-[hsl(var(--e-muted-foreground))]">{summaryBits.join(" · ")}</span>
        ) : null}
        <ChevronRight className="ml-auto h-4 w-4 shrink-0 text-[hsl(var(--e-muted-foreground))] transition-transform group-open:rotate-90 motion-reduce:transition-none" aria-hidden />
      </summary>
      <form method="GET" className="grid gap-3 border-t border-[hsl(var(--e-border))] p-4 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
        {query.scope === "history" ? <input type="hidden" name="scope" value="history" /> : null}
        <input type="hidden" name="preset" value="custom" />
        <div className="min-w-0 space-y-1.5">
          <ELabel htmlFor="jobs-q">Property or suburb</ELabel>
          <EInput id="jobs-q" name="q" defaultValue={query.q} placeholder="e.g. Bondi" />
        </div>
        <div className="min-w-0 space-y-1.5">
          <ELabel htmlFor="jobs-from">From</ELabel>
          <EInput id="jobs-from" type="date" name="from" defaultValue={customRange ? (query.fromKey ?? "") : ""} />
        </div>
        <div className="min-w-0 space-y-1.5">
          <ELabel htmlFor="jobs-to">To</ELabel>
          <EInput id="jobs-to" type="date" name="to" defaultValue={customRange ? (query.toKey ?? "") : ""} />
        </div>
        <div className="flex flex-wrap gap-2 sm:col-span-3">
          <EButton type="submit" size="sm">
            <Search className="h-4 w-4" aria-hidden /> Show jobs
          </EButton>
          {filtered ? (
            <EButton asChild variant="ghost" size="sm">
              <Link href={clearFiltersHref(query.scope)}>Clear filters</Link>
            </EButton>
          ) : null}
        </div>
      </form>
    </details>
  );
}

/* ── Time block ────────────────────────────────────────────────────────── */

function TimeBlock({ startTime, dueTime, large = false }: { startTime: string | null; dueTime: string | null; large?: boolean }) {
  const main = startTime ?? dueTime;
  const sub = startTime ? (dueTime ? `to ${dueTime}` : "start") : dueTime ? "finish by" : null;
  return (
    <div
      className={cn(
        "flex shrink-0 flex-col items-center justify-center rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] bg-[hsl(var(--e-surface))] text-center",
        large ? "w-[5.5rem] px-2 py-3" : "w-[4.5rem] px-1.5 py-2",
      )}
    >
      {main ? (
        <>
          {/* A sub-label below "finish by" reads naturally; put it first then. */}
          {!startTime && sub ? <span className="text-[0.6875rem] text-[hsl(var(--e-muted-foreground))]">{sub}</span> : null}
          <span className={cn("e-numeral leading-none", large ? "text-[1.75rem]" : "text-[1.25rem]")}>{main}</span>
          {startTime && sub ? <span className="mt-1 text-[0.6875rem] text-[hsl(var(--e-muted-foreground))]">{sub}</span> : null}
        </>
      ) : (
        <span className="text-[0.75rem] leading-tight text-[hsl(var(--e-muted-foreground))]">Time not set</span>
      )}
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <JobStatusIcon status={status} />
      <EBadge tone={statusTone(status)} soft>{jobStatusLabel(status)}</EBadge>
    </span>
  );
}

/* ── Featured job ──────────────────────────────────────────────────────── */

export function NextUpCard({ job, kind, todayKey }: { job: CleanerJobCardView; kind: NextUpKind; todayKey: string }) {
  const day = relativeDayName(job.dateKey, todayKey) ?? dayDateLabel(job.dateKey, todayKey);
  return (
    <section
      aria-labelledby="jobs-next-up"
      className="space-y-3 rounded-[var(--e-radius-lg)] border border-[hsl(var(--e-gold))] bg-[hsl(var(--e-gold-soft))] p-4 shadow-[var(--e-elevation-gold)] sm:p-5"
      style={{ backgroundImage: "radial-gradient(120% 140% at 100% 0%, hsl(var(--e-gold) / 0.22), transparent 55%)" }}
    >
      <div className="flex gap-4">
        <TimeBlock startTime={job.startTime} dueTime={job.dueTime} large />
        <div className="min-w-0 flex-1 space-y-1.5">
          <p className="e-eyebrow">{kind === "current" ? "Your current job" : `Next up · ${day}`}</p>
          <h2 id="jobs-next-up" className="e-serif text-[1.375rem] leading-tight [overflow-wrap:anywhere] sm:text-[1.5rem]">
            {job.propertyName}
          </h2>
          {job.address ? (
            <p className="flex items-start gap-1.5 text-[0.8125rem] text-[hsl(var(--e-text-secondary))]">
              <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
              <span className="break-words">{job.address}</span>
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            <EBadge tone="neutral" soft>{job.jobTypeLabel}</EBadge>
            <StatusBadge status={job.status} />
          </div>
        </div>
      </div>
      <CleanerTimingSummary
        showPlanned={false}
        startTime={job.startTime}
        dueTime={job.dueTime}
        timingBadges={job.timingBadges}
        sameDayCheckin={job.sameDayCheckin}
        sameDayCheckinTime={job.sameDayCheckinTime}
      />
      <div className="flex flex-wrap gap-2">
        <EButton asChild variant="gold" className="min-h-11 flex-1">
          <Link href={`/v2/cleaner/jobs/${job.id}`}>
            Open job <ChevronRight className="h-4 w-4" aria-hidden />
          </Link>
        </EButton>
        {job.directionsHref ? (
          <EButton asChild variant="outline" className="min-h-11">
            <a href={job.directionsHref} target="_blank" rel="noreferrer">
              <Navigation className="h-4 w-4" aria-hidden /> Directions
            </a>
          </EButton>
        ) : null}
      </div>
    </section>
  );
}

/* ── Day group ─────────────────────────────────────────────────────────── */

export function JobDayGroup({
  dateKey,
  todayKey,
  count,
  children,
}: {
  dateKey: string;
  todayKey: string;
  count: number;
  children: React.ReactNode;
}) {
  const relative = relativeDayName(dateKey, todayKey);
  const date = dayDateLabel(dateKey, todayKey);
  const headingId = `jobs-day-${dateKey}`;
  return (
    <section aria-labelledby={headingId} className="space-y-2.5">
      <div className="flex items-end justify-between gap-3 border-b border-[hsl(var(--e-border))] pb-1.5">
        <h2 id={headingId} className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <span className="e-serif text-[1.125rem] leading-tight">{relative ?? date}</span>
          {relative ? <span className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">{date}</span> : null}
        </h2>
        <span className="e-tnum shrink-0 text-[0.75rem] font-[550] text-[hsl(var(--e-muted-foreground))]">{jobCountLabel(count)}</span>
      </div>
      <ul className="space-y-2.5">{children}</ul>
    </section>
  );
}

/* ── Job card ──────────────────────────────────────────────────────────── */

/**
 * One job. The property name is the card's link, stretched over the whole
 * card; Directions sits above that overlay as its own link, so no control is
 * nested inside another.
 */
export function JobCard({ job }: { job: CleanerJobCardView }) {
  return (
    <li>
      <ECard
        style={statusTintStyle(job.status)}
        className="group relative flex gap-3 p-3 transition-[box-shadow,transform] duration-150 hover:shadow-[var(--e-elevation-2)] motion-safe:hover:-translate-y-px sm:p-4"
      >
        <TimeBlock startTime={job.startTime} dueTime={job.dueTime} />
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex items-start gap-2">
            {/* The property name is how a cleaner identifies the job: it wraps, never truncates. */}
            <h3 className="min-w-0 flex-1 text-[0.9375rem] font-[600] leading-snug [overflow-wrap:anywhere]">
              <Link
                href={`/v2/cleaner/jobs/${job.id}`}
                className="after:absolute after:inset-0 after:rounded-[var(--e-radius-lg)] after:content-[''] focus-visible:outline-none focus-visible:after:outline focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-[hsl(var(--e-ring))]"
              >
                {job.propertyName}
              </Link>
            </h3>
            <ChevronRight
              className="mt-0.5 h-4 w-4 shrink-0 text-[hsl(var(--e-text-faint))] transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none"
              aria-hidden
            />
          </div>
          <p className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
            {job.suburb ? (
              <span className="inline-flex items-center gap-1">
                <MapPin className="h-3 w-3 shrink-0" aria-hidden />
                {job.suburb}
              </span>
            ) : null}
            {job.suburb ? <span aria-hidden>·</span> : null}
            <span>{job.jobTypeLabel}</span>
          </p>
          <CleanerTimingSummary
            showPlanned={false}
            startTime={job.startTime}
            dueTime={job.dueTime}
            timingBadges={job.timingBadges}
            sameDayCheckin={job.sameDayCheckin}
            sameDayCheckinTime={job.sameDayCheckinTime}
          />
          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <StatusBadge status={job.status} />
            {job.directionsHref ? (
              <a
                href={job.directionsHref}
                target="_blank"
                rel="noreferrer"
                className="relative z-10 inline-flex min-h-11 items-center gap-1.5 rounded-[var(--e-radius)] px-2 text-[0.8125rem] font-[550] text-[hsl(var(--e-text-secondary))] hover:bg-[hsl(var(--e-muted))] hover:text-[hsl(var(--e-foreground))] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[hsl(var(--e-ring))] sm:min-h-9"
              >
                <Navigation className="h-3.5 w-3.5" aria-hidden />
                Directions
                <span className="sr-only"> to {job.propertyName}</span>
              </a>
            ) : null}
          </div>
        </div>
      </ECard>
    </li>
  );
}

/* ── States ────────────────────────────────────────────────────────────── */

export function JobsLoadFailed() {
  return (
    <div
      role="alert"
      className={cn("flex flex-col items-center gap-2 rounded-[var(--e-radius-lg)] px-6 py-12 text-center", toneNoticeClass("problem"))}
    >
      <CalendarDays className="h-6 w-6" aria-hidden />
      <p className="e-display-sm">Your jobs could not be loaded</p>
      <p className={cn("max-w-sm text-[0.875rem]", toneMutedClass("problem"))}>
        This is a connection or server problem, not an empty schedule. Refresh the page to try again.
      </p>
    </div>
  );
}

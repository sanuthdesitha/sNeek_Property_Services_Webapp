"use client";

/**
 * Job hero shown on every stage (batch A, "Job page shell", 2026-12-17).
 *
 *   Top bar   ‹ Today's jobs (back to Today) · the written job status
 *   Full hero (before anyone clocks in, and once the job is locked): gold card
 *             with the time block, job type and length, the property name
 *             (the page's one h1), date and job number, the address (tap to
 *             copy), the guest countdown and Navigate / Call / Info.
 *   Compact   (once the clean has started): name, times, countdown and the
 *             address with the same three tools as icons, so the checklist
 *             starts higher on the screen.
 *
 * The live timer and Pause / Resume moved to the bottom dock
 * (stage-footer.tsx), which is on every stage that can run a clock.
 */
import * as React from "react";
import { format } from "date-fns";
import { toZonedTime } from "date-fns-tz";
import { JobStatusIcon } from "@/components/shared/job-status-icon";
import Link from "next/link";
import { Navigation, Phone, Info, Check, Copy, ChevronLeft, Clock } from "lucide-react";
import { summarizeTiming } from "@/lib/jobs/timing-summary";
import { timingBadgesFromRules } from "@/components/v2/cleaner/job-stages/timing-banner";
import { guestCountdownLabel, jobDateKey } from "@/lib/cleaner/job-screen-view";
import { EBadge } from "@/components/v2/ui/primitives";
import { cn } from "@/lib/utils";
import { titleCase, type WorkspaceApi } from "@/components/v2/cleaner/job-stages/shared";

function statusTone(status: string) {
  switch (status) {
    case "ASSIGNED":
    case "EN_ROUTE":
      return "primary" as const;
    case "IN_PROGRESS":
      return "info" as const;
    case "PAUSED":
    case "SUBMITTED":
      return "warning" as const;
    case "QA_REVIEW":
      return "aubergine" as const;
    case "COMPLETED":
    case "INVOICED":
      return "success" as const;
    default:
      return "neutral" as const;
  }
}

/** The hero goes compact once the clean has started, until the job is locked. */
export function heroIsCompact(api: Pick<WorkspaceApi, "hasStarted" | "locked">): boolean {
  return api.hasStarted && !api.locked;
}

function textOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function scheduledDateLabel(scheduledDate: unknown): string {
  if (typeof scheduledDate !== "string" && !(scheduledDate instanceof Date)) return "Date not set";
  const parsed = new Date(scheduledDate);
  if (Number.isNaN(parsed.getTime())) return "Date not set";
  return format(toZonedTime(parsed, "Australia/Sydney"), "EEEE d MMM yyyy");
}

export function JobHeader({ api }: { api: WorkspaceApi }) {
  const { propertyCode, addressLine, navUrl, status } = api;
  const [copied, setCopied] = React.useState(false);
  // Badge count for the Info button: must-read items + a key-pickup instruction
  // are the things cleaners most often miss because the drawer was invisible.
  const infoCount =
    (api.readFirstItems?.length ?? 0) + (api.payload?.keyPickupLocation ? 1 : 0);
  const countdown = useGuestCountdown(api);
  const jobNumber = textOrNull(api.job?.jobNumber);
  const startTime = textOrNull(api.job?.startTime);
  const dueTime = textOrNull(api.job?.dueTime);
  const compact = heroIsCompact(api);
  const title = propertyCode || "Job";
  const eyebrow = [
    api.jobTypeLabel || null,
    api.expectedDurationMinutes ? api.formatDurationMinutes(api.expectedDurationMinutes) : null,
  ].filter(Boolean).join(" · ");
  const dateLine = [scheduledDateLabel(api.job?.scheduledDate), jobNumber].filter(Boolean).join(" · ");
  const timeRange = startTime ? (dueTime ? `${startTime}–${dueTime}` : startTime) : "Time not set";

  async function copyAddress() {
    if (!addressLine) return;
    try {
      await navigator.clipboard.writeText(addressLine);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      /* clipboard blocked — no-op */
    }
  }

  const addressButton = (
    <button
      type="button"
      onClick={copyAddress}
      disabled={!addressLine}
      className={cn(
        "flex min-h-8 max-w-full items-start gap-1.5 text-left text-[0.8125rem] text-[hsl(var(--e-text-secondary))] disabled:opacity-70",
        compact && "min-h-6 text-[0.75rem]",
      )}
      aria-label="Copy address"
    >
      <span className={compact ? "truncate" : "whitespace-normal break-words"}>{addressLine || "Address not set"}</span>
      {addressLine ? (
        copied ? (
          <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[hsl(var(--e-success))]" aria-hidden />
        ) : (
          <Copy className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[hsl(var(--e-text-faint))]" aria-hidden />
        )
      ) : null}
    </button>
  );

  return (
    <header
      className={cn(
        "-mx-4 space-y-2 px-4 pb-1 pt-1",

      )}
    >
      <div className="flex items-center justify-between gap-2">
        <Link
          href="/v2/cleaner"
          aria-label="Back to Today"
          title="Back to Today"
          className="-ml-2 inline-flex min-h-11 items-center gap-0.5 rounded-[var(--e-radius)] px-2 text-[0.875rem] font-[550] text-[hsl(var(--e-text-secondary))] hover:bg-[hsl(var(--e-muted))]"
        >
          <ChevronLeft className="h-5 w-5" aria-hidden />
          <span>Today&apos;s jobs</span>
        </Link>
        <span className="flex items-center gap-1.5">
          <JobStatusIcon status={status} />
          <EBadge tone={statusTone(status)} soft>
            {titleCase(status || "")}
          </EBadge>
        </span>
      </div>

      {compact ? (
        <section aria-label="Job summary" className="flex items-center gap-2 rounded-[var(--e-radius-lg)] border border-[hsl(var(--e-gold))] bg-[hsl(var(--e-gold-soft))] p-2.5">
          <div className="min-w-0 flex-1">
            <h1 className="truncate font-[family-name:var(--e-font-serif)] text-[1.125rem] font-[500] leading-tight">{title}</h1>
            <p className="truncate text-[0.75rem] text-[hsl(var(--e-text-secondary))]">
              <span className="tabular-nums">{timeRange}</span>
              {countdown ? ` · ${countdown}` : ""}
            </p>
            {addressButton}
          </div>
          <HeroIconAction label="Navigate" href={navUrl || undefined} disabled={!navUrl}>
            <Navigation className="h-4 w-4" aria-hidden />
          </HeroIconAction>
          <HeroIconAction label="Call" onClick={api.openContactSheet}>
            <Phone className="h-4 w-4" aria-hidden />
          </HeroIconAction>
          <InfoButton api={api} count={infoCount} compact />
        </section>
      ) : (
        <section aria-label="Job summary" className="space-y-2.5 rounded-[var(--e-radius-lg)] border border-[hsl(var(--e-gold))] bg-[hsl(var(--e-gold-soft))] p-3.5">
          <div className="flex items-start gap-3">
            <div className="flex min-w-[4.5rem] shrink-0 flex-col items-center rounded-[var(--e-radius)] bg-[hsl(var(--e-primary))] px-2.5 py-2 text-[hsl(var(--e-primary-foreground))]">
              <span className="text-[1.125rem] font-[650] leading-tight tabular-nums">{startTime ?? "—"}</span>
              <span className="text-[0.6875rem] opacity-85">{dueTime ? `to ${dueTime}` : startTime ? "no end time" : "time not set"}</span>
            </div>
            <div className="min-w-0 flex-1">
              {eyebrow ? <p className="e-eyebrow truncate text-[hsl(var(--e-gold-ink))]">{eyebrow}</p> : null}
              <h1 className="break-words font-[family-name:var(--e-font-serif)] text-[1.5rem] font-[500] leading-tight">{title}</h1>
              <p className="text-[0.75rem] text-[hsl(var(--e-text-secondary))]">{dateLine}</p>
            </div>
          </div>
          {addressButton}
          {countdown ? (
            <p className="inline-flex items-center gap-1.5 rounded-[var(--e-radius-pill)] bg-[hsl(var(--e-surface))] px-2.5 py-1 text-[0.75rem] font-[550] text-[hsl(var(--e-foreground))]">
              <Clock className="h-3.5 w-3.5 text-[hsl(var(--e-gold-ink))]" aria-hidden />
              {countdown}
            </p>
          ) : null}
          <div className="grid grid-cols-3 gap-2">
            <HeroAction label="Navigate" href={navUrl || undefined} disabled={!navUrl}>
              <Navigation className="h-4 w-4" aria-hidden />
            </HeroAction>
            <HeroAction label="Call" onClick={api.openContactSheet}>
              <Phone className="h-4 w-4" aria-hidden />
            </HeroAction>
            <InfoButton api={api} count={infoCount} />
          </div>
        </section>
      )}
    </header>
  );
}

/**
 * Property info holds access codes, key pickup and READ-FIRST notes —
 * labelled, accented, with a count badge when there are must-read items.
 */
function InfoButton({ api, count, compact = false }: { api: WorkspaceApi; count: number; compact?: boolean }) {
  return (
    <button
      type="button"
      onClick={api.openInfoDrawer}
      aria-label="Property info"
      title="Property info"
      className={cn(
        "relative inline-flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-[var(--e-radius)] border border-[hsl(var(--e-gold))] bg-[hsl(var(--e-surface))] text-[0.8125rem] font-[600] text-[hsl(var(--e-gold-ink))] transition-colors hover:bg-[hsl(var(--e-muted))]",
        compact ? "w-11" : "px-3",
      )}
    >
      <Info className="h-4 w-4" aria-hidden />
      {compact ? null : <span>Info</span>}
      {count > 0 ? (
        <span
          className={cn(
            "inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-[hsl(var(--e-gold))] px-1 text-[0.625rem] font-[700] leading-none text-[hsl(var(--e-gold-foreground))]",
            compact && "absolute -right-1 -top-1",
          )}
        >
          {count}
        </span>
      ) : null}
    </button>
  );
}

/** Live "2 h 12 m to guest arrival" from the job's own timing (refreshes each 30 s). */
function useGuestCountdown(api: WorkspaceApi): string | null {
  const [now, setNow] = React.useState(() => new Date());
  React.useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(timer);
  }, []);
  if (api.locked) return null;
  const timing = summarizeTiming({
    startTime: api.job?.startTime,
    dueTime: api.job?.dueTime,
    timingBadges: timingBadgesFromRules(api.timingRules),
    sameDayCheckin: api.job?.sameDayCheckin === true,
    sameDayCheckinTime: api.job?.sameDayCheckinTime ?? null,
  });
  return guestCountdownLabel(jobDateKey(api.job?.scheduledDate), timing.guestDeadline, now);
}

interface HeroActionProps {
  label: string;
  href?: string;
  onClick?: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}

/** Labelled hero button (full hero): icon plus its word. */
function HeroAction({ label, href, onClick, disabled, children }: HeroActionProps) {
  const cls = cn(
    "inline-flex h-11 items-center justify-center gap-1.5 rounded-[var(--e-radius)] border border-[hsl(var(--e-border-strong))] bg-[hsl(var(--e-surface))] text-[0.8125rem] font-[600] text-[hsl(var(--e-foreground))] transition-colors hover:bg-[hsl(var(--e-muted))]",
    disabled && "pointer-events-none opacity-40",
  );
  if (href) {
    return (
      <a href={href} target="_blank" rel="noreferrer" className={cls} aria-label={label} title={label}>
        {children}
        <span>{label}</span>
      </a>
    );
  }
  return (
    <button type="button" onClick={onClick} disabled={disabled} className={cls} aria-label={label} title={label}>
      {children}
      <span>{label}</span>
    </button>
  );
}

/** Icon-only hero button (compact hero). */
function HeroIconAction({ label, href, onClick, disabled, children }: HeroActionProps) {
  const cls = cn(
    "flex h-11 w-11 shrink-0 items-center justify-center rounded-[var(--e-radius)] border border-[hsl(var(--e-border-strong))] bg-[hsl(var(--e-surface))] text-[hsl(var(--e-foreground))] transition-colors hover:bg-[hsl(var(--e-muted))]",
    disabled && "pointer-events-none opacity-40",
  );
  if (href) {
    return (
      <a href={href} target="_blank" rel="noreferrer" className={cls} aria-label={label} title={label}>
        {children}
      </a>
    );
  }
  return (
    <button type="button" onClick={onClick} disabled={disabled} className={cls} aria-label={label} title={label}>
      {children}
    </button>
  );
}

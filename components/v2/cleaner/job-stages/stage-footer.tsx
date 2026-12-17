"use client";

/**
 * The job screen's bottom dock (batch A, "Job page shell", 2026-12-17): one
 * sticky bar on every stage after Accept, replacing the stage footers and the
 * floating + button.
 *
 *   [hint line]
 *   [timer] [Pause/Resume] [the next step ............] [+]
 *
 *   Get there → Next: Set up
 *   Set up    → Clock in and start (or Resume timer), with the reason it is
 *               not available yet as the hint; Next: Clean once clocked in
 *   Clean     → Next: Wrap up
 *   Wrap up   → Submit (StageWrapup passes its own primary and hint)
 *
 * Going back a stage is the progress bar's job (every reachable segment is a
 * button). The timer and Pause/Resume moved here from the header so they are on
 * every stage that can run a clock. Reachability and the clock handlers come
 * from the workspace unchanged: this is placement.
 */
import { tourTarget } from "@/lib/tutorials/targets";
import * as React from "react";
import { ChevronRight, Loader2, Pause, Play, Plus } from "lucide-react";
import { EButton } from "@/components/v2/ui/primitives";
import { JOB_STAGE_LABELS, type JobStage } from "@/lib/cleaner/job-stage";
import type { WorkspaceApi } from "@/components/v2/cleaner/job-stages/shared";
import { LiveTimerChip } from "@/components/v2/cleaner/job-stages/parts";
import { cn } from "@/lib/utils";

/**
 * The bottom container shared by the stage docks and Wrap up's submit.
 *
 * Fixed, not sticky: the document body is its own scroll box (overflow-x
 * hidden), so `position: sticky` never engaged and the bar only appeared at
 * the very end of the page. A spacer of the bar's measured height keeps the
 * last of the page clear of it. On desktop the bar starts at the portal
 * sidebar's edge (w-60, portal-shell.tsx).
 */
export function StickyActionBar({ children, className }: { children: React.ReactNode; className?: string }) {
  const barRef = React.useRef<HTMLDivElement>(null);
  const [height, setHeight] = React.useState(0);
  React.useLayoutEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    const measure = () => setHeight(bar.offsetHeight);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    return () => observer.disconnect();
  }, []);
  return (
    <>
      <div aria-hidden style={{ height }} />
      <div
        ref={barRef}
        className={cn(
          "fixed inset-x-0 bottom-0 z-30 border-t border-[hsl(var(--e-border))] bg-[hsl(var(--e-surface))] px-4 pb-[max(0.625rem,env(safe-area-inset-bottom))] pt-2.5 shadow-[var(--e-elevation-2)] lg:left-60 lg:px-8",
          className,
        )}
      >
        <div className="mx-auto max-w-3xl space-y-1.5">{children}</div>
      </div>
    </>
  );
}

/** Why the clock-in button is not available, in the cleaner's terms. */
export function clockInBlockedReason(api: Pick<WorkspaceApi, "clockInDisabled" | "startGateBlocks" | "propertyCodeConfirmed" | "laundryBagConfirmRequired" | "laundryBagConfirmed">): string | null {
  if (!api.clockInDisabled) return null;
  const boxesTicked = api.propertyCodeConfirmed && (!api.laundryBagConfirmRequired || api.laundryBagConfirmed);
  if (api.startGateBlocks && !boxesTicked) {
    return api.laundryBagConfirmRequired ? "Tick both boxes above first." : "Tick the box above first.";
  }
  return "Clock in needs a connection. Try again when you have signal.";
}

/**
 * Pause / resume the clock, from any stage the dock is on.
 *
 * The only clock control once lived inside StageSetup, and clocking in
 * auto-advances to Clean — so Pause unmounted the moment it became useful.
 * Resume is offered too: a job can reach PAUSED without the cleaner touching
 * anything, because the geofence sweep closes the time log server-side when
 * they leave the site. Nothing to pause and nothing to resume: no button (the
 * first clock-in is Set up's primary action).
 */
export function DockClockControl({ api }: { api: WorkspaceApi }) {
  const isRunning = Boolean(api.timeState?.isRunning);
  const paused = api.status === "PAUSED";
  if (api.locked) return null;
  if (!isRunning && !paused) return null;

  const busy = api.busy === "pause" || api.busy === "clockIn";
  const label = isRunning ? "Pause clock" : "Resume clock";

  return (
    <button
      type="button"
      onClick={isRunning ? api.pauseClock : api.clockIn}
      disabled={busy || (!isRunning && api.clockInDisabled)}
      aria-label={label}
      title={label}
      className={cn(
        "inline-flex h-11 min-w-11 shrink-0 items-center justify-center gap-1 rounded-[var(--e-radius)] border px-2.5 text-[0.75rem] font-[600] transition-colors disabled:opacity-50",
        isRunning
          ? "border-[hsl(var(--e-border-strong))] bg-[hsl(var(--e-surface))] text-[hsl(var(--e-text-secondary))] hover:bg-[hsl(var(--e-muted))]"
          : "border-[hsl(var(--e-success))] bg-[hsl(var(--e-success-soft))] text-[hsl(var(--e-success))]",
      )}
    >
      {isRunning ? <Pause className="h-4 w-4" aria-hidden /> : <Play className="h-4 w-4" aria-hidden />}
      {/* The word shows when Resume is the thing to do; Pause stays an icon on a phone. */}
      <span className={isRunning ? "hidden sm:inline" : undefined}>{isRunning ? "Pause" : "Resume"}</span>
    </button>
  );
}

/** The dock's + : opens Quick actions (damage, stock, extra pay, …). */
export function QuickActionsButton({ api }: { api: WorkspaceApi }) {
  if (api.locked || api.needsAcceptance || api.activeStage < 2) return null;
  return (
    <button
      {...tourTarget("cleaner.job.quickActions")}
      type="button"
      onClick={(event) => {
        // Safari does not focus a tapped button; the sheet returns focus here on close.
        event.currentTarget.focus();
        api.openQuickActions();
      }}
      aria-label="Quick actions"
      aria-haspopup="dialog"
      title="Quick actions"
      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[var(--e-radius)] border border-[hsl(var(--e-gold))] bg-[hsl(var(--e-gold-soft))] text-[hsl(var(--e-gold-ink))] transition-colors hover:brightness-95 active:scale-95"
    >
      <Plus className="h-5 w-5" aria-hidden />
    </button>
  );
}

export interface JobDockProps {
  api: WorkspaceApi;
  /** The stage's next step: one button, stretched between the clock and +. */
  primary: React.ReactNode;
  /** One short line above the row (why the button is off, what's missing). */
  hint?: React.ReactNode;
  /** Anything that belongs under the row (a second, rarer action). */
  children?: React.ReactNode;
}

/** The bottom dock: hint, then timer · pause · next step · +. */
export function JobDock({ api, primary, hint, children }: JobDockProps) {
  return (
    <StickyActionBar>
      {hint}
      <div className="flex items-center gap-2">
        <span className="flex shrink-0 items-center gap-1.5 empty:hidden">
          <LiveTimerChip timeState={api.timeState} />
          <DockClockControl api={api} />
        </span>
        <div className="min-w-0 flex-1 [&>*]:w-full">{primary}</div>
        <QuickActionsButton api={api} />
      </div>
      {children}
    </StickyActionBar>
  );
}

function SetupClockIn({ api }: { api: WorkspaceApi }) {
  const resume = api.ownStarted || (api.hasCheckin && !api.startGateBlocks);
  const busy = api.busy === "clockin" || api.busy === "clockIn";
  const reason = clockInBlockedReason(api);
  return (
    <JobDock
      api={api}
      hint={
        <p {...tourTarget("cleaner.job.locationNotice")} className="text-center text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
          {reason ?? (resume ? "Resuming restarts your timer only." : "Clock in records your time and location.")}
        </p>
      }
      primary={
        <EButton {...tourTarget("cleaner.job.checkIn")} variant="gold" className="min-h-11 w-full" disabled={busy || api.clockInDisabled} onClick={() => api.clockIn()}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Play className="h-4 w-4" aria-hidden />}
          {resume ? "Resume timer" : "Clock in and start"}
        </EButton>
      }
    >
      {/* Polite live region: present before it has text so screen readers announce the change. */}
      <p role="status" aria-live="polite" className="text-center text-[0.8125rem] font-[550] text-[hsl(var(--e-foreground))] empty:hidden">
        {api.clockInStatus ?? ""}
      </p>
    </JobDock>
  );
}

export function StageFooterNav({ api }: { api: WorkspaceApi }) {
  const { activeStage, setActiveStage, needsAcceptance, hasStarted, locked } = api;

  // Get there / Set up / Clean get this dock; Wrap up renders its own (Submit).
  if (locked || needsAcceptance || activeStage < 2 || activeStage > 4) return null;

  const next = (activeStage + 1) as JobStage;
  // Clean (4) is only reachable once the cleaner has clocked in.
  if (next === 4 && !hasStarted) return <SetupClockIn api={api} />;

  return (
    <JobDock
      api={api}
      primary={
        <EButton variant={activeStage === 4 ? "gold" : "primary"} className="min-h-11" onClick={() => setActiveStage(next)}>
          Next: {JOB_STAGE_LABELS[next]} <ChevronRight className="h-4 w-4" aria-hidden />
        </EButton>
      }
    />
  );
}

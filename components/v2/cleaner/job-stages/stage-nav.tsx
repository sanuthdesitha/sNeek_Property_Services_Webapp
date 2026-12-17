"use client";

/**
 * The five-step progress bar (batch A, 2026-12-17): the current stage name and
 * "Step N of 5" above five segments — done green, current gold, still to come
 * grey — each labelled underneath. Every reachable segment is tappable, which
 * is also how a cleaner goes back a stage (the dock no longer has Back).
 *
 * Reachability is unchanged: stages 4/5 need the cleaner to have clocked in,
 * nothing past Accept opens before the job is accepted, and once accepted the
 * Accept step stays visible as a completed, non-interactive step.
 */
import * as React from "react";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { tourTarget } from "@/lib/tutorials/targets";
import { JOB_STAGE_LABELS, type JobStage } from "@/lib/cleaner/job-stage";
import type { WorkspaceApi } from "@/components/v2/cleaner/job-stages/shared";

const STAGES: JobStage[] = [1, 2, 3, 4, 5];

export function stageReachable(stage: JobStage, flags: { needsAcceptance: boolean; hasStarted: boolean }): boolean {
  if (stage === 1) return flags.needsAcceptance;
  if (flags.needsAcceptance) return false; // must accept first
  if (stage === 4 || stage === 5) return flags.hasStarted;
  return true; // 2 (Get there) + 3 (Set up) always reachable once accepted
}

export function stageComplete(stage: JobStage, flags: { needsAcceptance: boolean; hasStarted: boolean; locked: boolean }): boolean {
  if (stage === 1) return !flags.needsAcceptance;
  if (stage === 2 || stage === 3) return flags.hasStarted;
  if (stage === 4) return flags.locked;
  if (stage === 5) return flags.locked;
  return false;
}

export function StageNav({ api }: { api: WorkspaceApi }) {
  const { activeStage, setActiveStage, needsAcceptance, hasStarted, locked } = api;
  const flags = { needsAcceptance, hasStarted, locked };

  return (
    <nav {...tourTarget("cleaner.job.progress")} aria-label="Job progress" className="space-y-1.5">
      <p className="flex items-baseline justify-between gap-2 text-[0.8125rem]">
        <span className="font-[650] text-[hsl(var(--e-foreground))]">{JOB_STAGE_LABELS[activeStage]}</span>
        <span className="tabular-nums text-[hsl(var(--e-muted-foreground))]">Step {activeStage} of {STAGES.length}</span>
      </p>
      <ol className="grid grid-cols-5 gap-1">
        {STAGES.map((stage) => {
          const active = stage === activeStage;
          const complete = stageComplete(stage, flags);
          // Accept, once done, is a record rather than a place to go back to.
          const reachable = stageReachable(stage, flags) && !(stage === 1 && complete);
          const label = JOB_STAGE_LABELS[stage];
          return (
            <li key={stage} className="min-w-0">
              <button
                type="button"
                disabled={!reachable}
                onClick={() => reachable && setActiveStage(stage)}
                aria-current={active ? "step" : undefined}
                aria-label={`${label}${complete ? ", done" : active ? ", current step" : ""}`}
                className="group flex min-h-11 w-full flex-col items-stretch gap-1 rounded-[var(--e-radius-sm)] pt-1 text-left focus-visible:outline focus-visible:outline-2 disabled:cursor-default"
              >
                <span
                  aria-hidden
                  className={cn(
                    "block h-1.5 w-full rounded-full transition-colors",
                    active
                      ? "bg-[hsl(var(--e-gold))]"
                      : complete
                        ? "bg-[hsl(var(--e-success))]"
                        : "bg-[hsl(var(--e-border-strong))]",
                  )}
                />
                <span
                  aria-hidden
                  className={cn(
                    "flex items-center gap-0.5 truncate text-[0.6875rem] leading-tight",
                    active
                      ? "font-[700] text-[hsl(var(--e-foreground))]"
                      : complete
                        ? "font-[550] text-[hsl(var(--e-success))]"
                        : "text-[hsl(var(--e-muted-foreground))]",
                    !reachable && !complete && !active && "opacity-70",
                  )}
                >
                  {complete && !active ? <Check className="h-3 w-3 shrink-0" /> : null}
                  <span className="truncate">{label}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

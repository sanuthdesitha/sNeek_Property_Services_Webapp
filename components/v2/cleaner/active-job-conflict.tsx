"use client";

/**
 * "You already have another active job" — told BEFORE the clock-in waits for a
 * location or shows the start briefing (walk finding F10, 2026-12-03).
 *
 * The answer comes from the read-only start pre-flight
 * (GET /api/cleaner/jobs/[id]/start), which uses the same rule as the start
 * itself (lib/cleaner/active-job-conflict). The start (POST) stays
 * authoritative and still refuses with the same 409 if the pre-flight could
 * not answer.
 */
import * as React from "react";
import Link from "next/link";
import { EActionDialog } from "@/components/v2/ui/action-dialog";
import { EButton } from "@/components/v2/ui/primitives";

/** Shown next to the clock-in button while the phone looks for a fix (F6). */
export const CLOCK_IN_LOCATING_TEXT = "Getting your location… this can take up to 15 seconds.";

export type ActiveJobConflictView = {
  id: string;
  jobNumber: string | null;
  propertyName: string;
  message: string;
};

const DEFAULT_MESSAGE = "You already have another active job. Pause or complete it before starting this one.";

/** Read a 409 ACTIVE_JOB_IN_PROGRESS body (from the pre-flight or the start); null when it is not one. */
export function parseActiveJobConflict(body: unknown): ActiveJobConflictView | null {
  if (!body || typeof body !== "object") return null;
  const record = body as { activeJob?: unknown; error?: unknown };
  const job = record.activeJob as { id?: unknown; jobNumber?: unknown; propertyName?: unknown } | null | undefined;
  if (!job || typeof job !== "object" || typeof job.id !== "string" || !job.id.trim()) return null;
  return {
    id: job.id,
    jobNumber: typeof job.jobNumber === "string" && job.jobNumber.trim() ? job.jobNumber.trim() : null,
    propertyName: typeof job.propertyName === "string" && job.propertyName.trim() ? job.propertyName.trim() : "Another property",
    message: typeof record.error === "string" && record.error.trim() ? record.error : DEFAULT_MESSAGE,
  };
}

const PREFLIGHT_TIMEOUT_MS = 5000;

/**
 * Ask the pre-flight. Any failure (offline, timeout, error status, odd body)
 * resolves null: the start goes ahead and the server decides as before.
 */
export async function fetchActiveJobConflict(
  jobId: string,
  fetcher: typeof fetch = fetch,
): Promise<ActiveJobConflictView | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PREFLIGHT_TIMEOUT_MS);
  try {
    const res = await fetcher(`/api/cleaner/jobs/${encodeURIComponent(jobId)}/start`, {
      method: "GET",
      cache: "no-store",
      headers: { "x-progress-toast": "off" },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const body: unknown = await res.json().catch(() => null);
    if (controller.signal.aborted) return null;
    return parseActiveJobConflict(body);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function ActiveJobConflictDialog({
  conflict,
  onClose,
}: {
  conflict: ActiveJobConflictView | null;
  onClose: () => void;
}) {
  const label = conflict
    ? conflict.jobNumber
      ? `${conflict.propertyName} · Job ${conflict.jobNumber}`
      : conflict.propertyName
    : "";
  return (
    <EActionDialog
      open={Boolean(conflict)}
      title="Another job is still on the clock"
      eyebrow="Clock in"
      onClose={onClose}
      footer={(
        <div className="flex flex-wrap justify-end gap-2">
          <EButton variant="ghost" onClick={onClose}>Close</EButton>
          {conflict ? (
            <EButton asChild data-autofocus>
              <Link href={`/v2/cleaner/jobs/${encodeURIComponent(conflict.id)}`} onClick={onClose}>
                Open that job
              </Link>
            </EButton>
          ) : null}
        </div>
      )}
    >
      {conflict ? (
        <div className="space-y-2 text-[0.875rem]">
          <p>{conflict.message}</p>
          <p className="font-semibold [overflow-wrap:anywhere]">{label}</p>
        </div>
      ) : null}
    </EActionDialog>
  );
}

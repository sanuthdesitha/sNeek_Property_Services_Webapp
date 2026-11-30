"use client";

/**
 * The job's cleaning focus on the office's job page (pilot "Cleaning focus",
 * 2026-11-30): the focus asked for, the proof photos or the "Not possible at
 * this property" reason, who added it and when, and which cleaners read the
 * popup. Read only; nothing renders when no focus covers the job.
 *
 * Reads GET /api/admin/jobs/[id]/cleaning-focus (an obsolete read is aborted
 * and the answer is checked against the job after parsing). Times are in the
 * organisation time zone; focus days are calendar days.
 */
import * as React from "react";
import { formatInTimeZone } from "date-fns-tz";
import { Sparkles } from "lucide-react";
import { EAlert, EBadge, EButton } from "@/components/v2/ui/primitives";
import { formatDateRange } from "@/lib/cleaning-focus/model";
import type { OfficeJobFocusView } from "@/lib/cleaning-focus/job";
import { AccessMediaGallery } from "./submission-review";

type Payload = OfficeJobFocusView & { jobId: string; timeZone: string };
type LoadState = { status: "loading" } | { status: "failed"; message: string } | { status: "ready"; data: Payload };

export function CleaningFocusPanel({ jobId }: { jobId: string }) {
  const [state, setState] = React.useState<LoadState>({ status: "loading" });
  const controllerRef = React.useRef<AbortController | null>(null);

  const load = React.useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    try {
      const response = await fetch(`/api/admin/jobs/${encodeURIComponent(jobId)}/cleaning-focus`, { cache: "no-store", signal: controller.signal });
      const body = (await response.json().catch(() => null)) as (Payload & { error?: string }) | null;
      if (controller.signal.aborted) return;
      if (!response.ok || !body || body.jobId !== jobId) {
        setState({ status: "failed", message: body?.error ?? "The cleaning focus of this job could not be loaded." });
        return;
      }
      setState({ status: "ready", data: body });
    } catch {
      if (!controller.signal.aborted) setState({ status: "failed", message: "No connection. The cleaning focus could not be loaded." });
    }
  }, [jobId]);

  React.useEffect(() => {
    setState({ status: "loading" });
    void load();
    return () => controllerRef.current?.abort();
  }, [load]);

  if (state.status === "loading") return null;
  if (state.status === "failed") {
    return (
      <EAlert tone="warning" title="Cleaning focus">
        <p>{state.message}</p>
        <EButton size="sm" variant="outline" className="mt-2" onClick={() => void load()}>Try again</EButton>
      </EAlert>
    );
  }
  const { data } = state;
  if (data.status !== "found") return null;
  const when = (iso: string) => formatInTimeZone(new Date(iso), data.timeZone, "d MMM yyyy HH:mm");
  const proof = data.proof;
  const hasPhotos = Boolean(proof && proof.photoKeys.length > 0);

  return (
    <section id="cleaning-focus" aria-labelledby="cleaning-focus-title" className="space-y-2 rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] p-3">
      <h3 id="cleaning-focus-title" className="flex flex-wrap items-center gap-2 text-[0.875rem] font-[650]">
        <Sparkles aria-hidden className="h-4 w-4" /> Cleaning focus: <span className="[overflow-wrap:anywhere]">{data.focus.title}</span>
        {hasPhotos ? <EBadge tone="success" soft>With proof</EBadge> : proof?.notPossibleReason ? <EBadge tone="info" soft>Not possible</EBadge> : <EBadge tone={data.focus.proofRequired ? "warning" : "neutral"} soft>No proof yet</EBadge>}
      </h3>
      <p className="text-[0.75rem] text-[hsl(var(--e-text-secondary))]">
        {formatDateRange(data.focus.startDate, data.focus.endDate)} · {data.focus.proofRequired ? "Proof photo required" : "No proof required"}
        {data.focus.ended ? " · Ended early" : !data.appliesNow ? " · No longer covers this job" : ""}
      </p>
      <p className="whitespace-pre-wrap text-[0.8125rem] [overflow-wrap:anywhere]">{data.focus.instructions}</p>
      {proof ? (
        <div className="space-y-1.5">
          {hasPhotos ? (
            <AccessMediaGallery
              jobId={jobId}
              media={proof.photoKeys.map((key, index) => ({ id: key, s3Key: key, url: null, label: `Focus photo ${index + 1}`, mediaType: "PHOTO" }))}
              title="Focus proof photos"
              className="grid grid-cols-4 gap-1.5 sm:grid-cols-8"
            />
          ) : null}
          {proof.notPossibleReason ? <p className="text-[0.8125rem]"><span className="font-[600]">Not possible at this property:</span> <span className="[overflow-wrap:anywhere]">{proof.notPossibleReason}</span></p> : null}
          <p className="text-[0.75rem] text-[hsl(var(--e-text-secondary))]">
            Added by {proof.recordedBy}, {when(proof.recordedAt)}
            {proof.updatedBy ? ` · Last changed by ${proof.updatedBy}, ${when(proof.updatedAt)}` : ""}
            {proof.removedCount > 0 ? ` · ${proof.removedCount} photo${proof.removedCount === 1 ? "" : "s"} taken off the list (files kept)` : ""}
          </p>
        </div>
      ) : (
        <p className="text-[0.8125rem] text-[hsl(var(--e-text-secondary))]">No focus proof on this job.</p>
      )}
      <p className="text-[0.75rem] text-[hsl(var(--e-text-secondary))]">
        {data.seen.length > 0 ? `Popup read: ${data.seen.map((row) => `${row.name}, ${when(row.seenAt)}`).join("; ")}` : "No cleaner has tapped Got it on the popup for this job."}
      </p>
    </section>
  );
}

"use client";

/**
 * Cleaning focus on the cleaner's job screen (pilot "Cleaning focus",
 * 2026-11-30): the popup when the job opens ("Got it", recorded once per job
 * per cleaner) and the "Focus proof" area in Wrap up (photos from the camera
 * or the gallery, or "Not possible at this property" with a reason).
 *
 * The server decides everything (GET /api/cleaner/jobs/[id]/cleaning-focus):
 * pilot off or no focus → nothing is drawn. A read that fails says "could not
 * be loaded" and never holds the submit. Obsolete reads are aborted and the
 * answer is checked after parsing; a typed reason survives a failed save.
 */
import * as React from "react";
import { CheckCircle2, Loader2, Sparkles } from "lucide-react";
import { EButton } from "@/components/v2/ui/primitives";
import { EModal } from "@/components/v2/admin/estate-kit";
import { ETextarea } from "@/components/v2/cleaner/fields";
import { MediaCapture, kindForUrl, type CapturedMedia } from "@/components/v2/cleaner/media-capture";
import { toneNoticeClass } from "@/components/v2/ui/tone-band";
import {
  FOCUS_REASON_MAX,
  focusPhotoFolder,
  focusExplainer,
  formatDateRange,
  proofSatisfied,
  type CleanerFocusView,
} from "@/lib/cleaning-focus/model";

export const FOCUS_PROOF_CARD_ID = "wrapup-focus-proof";

type ActiveFocus = Extract<CleanerFocusView, { status: "active" }>;

export type CleaningFocusState =
  | { status: "loading" }
  | { status: "failed" }
  | { status: "ready"; view: CleanerFocusView };

export type FocusProofChange =
  | { action: "addPhotos"; keys: string[] }
  | { action: "removePhoto"; key: string }
  | { action: "notPossible"; reason: string }
  | { action: "clearNotPossible" };

export type CleaningFocusApi = {
  jobId: string;
  state: CleaningFocusState;
  /** The active focus, when there is one. */
  active: ActiveFocus | null;
  saving: boolean;
  error: string | null;
  reload: () => Promise<void>;
  markSeen: () => Promise<void>;
  changeProof: (change: FocusProofChange) => Promise<boolean>;
};

type FocusResponse = CleanerFocusView & { jobId?: string; error?: string };

function readView(body: FocusResponse | null, jobId: string): CleanerFocusView | null {
  if (!body || body.jobId !== jobId) return null;
  if (body.status === "none" || body.status === "unavailable") return { status: body.status };
  if (body.status === "active" && body.focus && body.proof) return body;
  return null;
}

/** The job's focus and its proof, for the popup and Wrap up. A new job starts fresh. */
export function useCleaningFocus(jobId: string): CleaningFocusApi {
  const [state, setState] = React.useState<CleaningFocusState>({ status: "loading" });
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const controllerRef = React.useRef<AbortController | null>(null);

  const reload = React.useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    try {
      const response = await fetch(`/api/cleaner/jobs/${encodeURIComponent(jobId)}/cleaning-focus`, { cache: "no-store", signal: controller.signal });
      const body = (await response.json().catch(() => null)) as FocusResponse | null;
      if (controller.signal.aborted) return;
      const view = response.ok ? readView(body, jobId) : null;
      setState(view ? { status: "ready", view } : { status: "failed" });
    } catch {
      if (!controller.signal.aborted) setState({ status: "failed" });
    }
  }, [jobId]);

  React.useEffect(() => {
    setState({ status: "loading" });
    setError(null);
    void reload();
    return () => controllerRef.current?.abort();
  }, [reload]);

  const active = state.status === "ready" && state.view.status === "active" ? state.view : null;
  const focusId = active?.focus.id ?? null;

  const post = React.useCallback(
    async (body: Record<string, unknown>): Promise<FocusResponse | null> => {
      const response = await fetch(`/api/cleaner/jobs/${encodeURIComponent(jobId)}/cleaning-focus`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const result = (await response.json().catch(() => null)) as FocusResponse | null;
      if (!response.ok) throw new Error(result?.error ?? "Not saved. Try again.");
      return result;
    },
    [jobId],
  );

  const markSeen = React.useCallback(async () => {
    if (!focusId) return;
    setState((current) => (current.status === "ready" && current.view.status === "active" ? { status: "ready", view: { ...current.view, seen: true } } : current));
    try {
      await post({ action: "seen", focusId });
    } catch {
      // Not recorded (for example while the office is testing as this cleaner):
      // the popup closes for now and shows again the next time the job opens.
    }
  }, [focusId, post]);

  const changeProof = React.useCallback(
    async (change: FocusProofChange): Promise<boolean> => {
      if (!focusId) return false;
      setSaving(true);
      setError(null);
      try {
        const result = await post({ ...change, focusId });
        const view = readView(result, jobId);
        if (view) setState({ status: "ready", view });
        return true;
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : "Not saved. Try again.");
        return false;
      } finally {
        setSaving(false);
      }
    },
    [focusId, jobId, post],
  );

  return { jobId, state, active, saving, error, reload, markSeen, changeProof };
}

/** Is the focus proof still needed before submitting (as far as this phone knows)? */
export function focusProofMissing(api: CleaningFocusApi | undefined): boolean {
  if (!api?.active || !api.active.gate) return false;
  return !proofSatisfied({ photoKeys: api.active.proof.photos.map((photo) => photo.key), notPossibleReason: api.active.proof.notPossibleReason });
}

/** The popup when the job opens: shown until this cleaner taps "Got it" on this job. */
export function CleaningFocusDialog({ api, suppressed }: { api: CleaningFocusApi; suppressed: boolean }) {
  const [closed, setClosed] = React.useState(false);
  const active = api.active;
  const open = Boolean(active && !active.seen && !closed && !suppressed);
  const close = () => {
    setClosed(true);
    void api.markSeen();
  };
  if (!active) return null;
  return (
    <EModal
      open={open}
      onClose={close}
      eyebrow={active.focus.heading}
      title={
        <span className="flex items-center gap-2">
          <Sparkles aria-hidden className="h-5 w-5 text-[hsl(var(--e-gold))]" /> {active.focus.title}
        </span>
      }
    >
      <div className="space-y-4">
        <p className="whitespace-pre-wrap text-[0.9375rem] [overflow-wrap:anywhere]">{active.focus.instructions}</p>
        <p className="text-[0.8125rem] text-[hsl(var(--e-text-secondary))]">
          {focusExplainer(active.focus.startDate, active.focus.endDate, "here")}{" "}
          Do it on each clean, {formatDateRange(active.focus.startDate, active.focus.endDate)}.
          {active.focus.proofRequired ? " Add a photo of it in Wrap up before you submit." : ""}
        </p>
        <EButton variant="gold" className="min-h-11 w-full" onClick={close} autoFocus>
          <CheckCircle2 aria-hidden className="h-4 w-4" /> Got it
        </EButton>
      </div>
    </EModal>
  );
}

function toCaptured(photos: ActiveFocus["proof"]["photos"]): CapturedMedia[] {
  return photos.map((photo) => ({ key: photo.key, url: photo.url ?? "", kind: photo.url ? kindForUrl(photo.url) : "image", name: "Focus photo" }));
}

/** Wrap up: "Focus proof" — photos, or "Not possible at this property" with a reason. */
export function FocusProofCard({ api, disabled, addressLine, propertyName }: { api: CleaningFocusApi; disabled?: boolean; addressLine?: string; propertyName?: string }) {
  const [reasonOpen, setReasonOpen] = React.useState(false);
  const [reasonDraft, setReasonDraft] = React.useState("");
  const [unsaved, setUnsaved] = React.useState<CapturedMedia[]>([]);
  const [uploading, setUploading] = React.useState(false);
  const reasonId = React.useId();

  React.useEffect(() => {
    setReasonOpen(false);
    setReasonDraft("");
    setUnsaved([]);
  }, [api.jobId]);

  if (api.state.status === "loading") return null;
  if (api.state.status === "failed" || (api.state.status === "ready" && api.state.view.status === "unavailable")) {
    return (
      <section id={FOCUS_PROOF_CARD_ID} aria-labelledby="focus-proof-title" className="space-y-2 rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] p-3">
        <h2 id="focus-proof-title" className="text-[0.9375rem] font-[650]">Focus proof</h2>
        <p role="status" className="text-[0.8125rem] text-[hsl(var(--e-warning))]">The cleaning focus could not be loaded. You can still submit.</p>
        <EButton size="sm" variant="outline" onClick={() => void api.reload()}>Try again</EButton>
      </section>
    );
  }
  const active = api.active;
  if (!active) return null;

  const saved = toCaptured(active.proof.photos);
  const shown = [...saved, ...unsaved.filter((item) => !saved.some((photo) => photo.key === item.key))];
  const busy = api.saving || Boolean(disabled);
  const reason = active.proof.notPossibleReason;
  const done = proofSatisfied({ photoKeys: saved.map((photo) => photo.key), notPossibleReason: reason });

  async function onPhotosChange(next: CapturedMedia[]) {
    const added = next.filter((item) => !shown.some((photo) => photo.key === item.key));
    const removed = shown.filter((photo) => !next.some((item) => item.key === photo.key));
    for (const photo of removed) {
      if (unsaved.some((item) => item.key === photo.key)) setUnsaved((current) => current.filter((item) => item.key !== photo.key));
      else await api.changeProof({ action: "removePhoto", key: photo.key });
    }
    if (added.length > 0) {
      setUnsaved((current) => [...current, ...added]);
      const ok = await api.changeProof({ action: "addPhotos", keys: added.map((item) => item.key) });
      if (ok) setUnsaved((current) => current.filter((item) => !added.some((photo) => photo.key === item.key)));
    }
  }

  async function saveUnsaved() {
    const ok = await api.changeProof({ action: "addPhotos", keys: unsaved.map((item) => item.key) });
    if (ok) setUnsaved([]);
  }

  async function saveReason() {
    const ok = await api.changeProof({ action: "notPossible", reason: reasonDraft.trim() });
    if (ok) {
      setReasonOpen(false);
      setReasonDraft("");
    }
  }

  return (
    <section id={FOCUS_PROOF_CARD_ID} aria-labelledby="focus-proof-title" className={`space-y-3 rounded-[var(--e-radius)] ${toneNoticeClass(done || !active.gate ? "info" : "attention")} p-3`}>
      <div className="space-y-1">
        <h2 id="focus-proof-title" className="flex items-center gap-1.5 text-[0.9375rem] font-[650]">
          <Sparkles aria-hidden className="h-4 w-4" /> Focus proof
        </h2>
        <p className="text-[0.875rem] font-[600] [overflow-wrap:anywhere]">{active.focus.title}</p>
        <p className="whitespace-pre-wrap text-[0.8125rem] text-[hsl(var(--e-text-secondary))] [overflow-wrap:anywhere]">{active.focus.instructions}</p>
        <p className="text-[0.75rem] font-[600]">
          {done ? (
            <span className="inline-flex items-center gap-1 text-[hsl(var(--e-success))]"><CheckCircle2 aria-hidden className="h-3.5 w-3.5" /> Proof saved</span>
          ) : active.gate ? (
            "Needed before you submit: a photo, or why it is not possible here."
          ) : (
            "Optional: add a photo if you can."
          )}
        </p>
      </div>

      <div>
        <p className="mb-1 text-[0.75rem] font-[600]">Photos of the focus area</p>
        <MediaCapture
          value={shown}
          onChange={(next) => void onPhotosChange(next)}
          onBusyChange={setUploading}
          mode="photo"
          folder={focusPhotoFolder(api.jobId)}
          multiple
          disabled={busy}
          stamp={{ address: addressLine || undefined, reference: propertyName || undefined, contextLabel: `Focus: ${active.focus.title}` }}
        />
        {unsaved.length > 0 && !api.saving ? (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <p className="text-[0.75rem] text-[hsl(var(--e-warning))]">{unsaved.length} uploaded photo{unsaved.length === 1 ? " is" : "s are"} not saved to the job yet.</p>
            <EButton size="sm" variant="outline" disabled={uploading} onClick={() => void saveUnsaved()}>Save photos again</EButton>
          </div>
        ) : null}
      </div>

      {reason ? (
        <div className="space-y-1.5 rounded-[var(--e-radius-sm)] border border-[hsl(var(--e-border))] p-2.5">
          <p className="text-[0.8125rem]"><span className="font-[600]">Not possible at this property:</span> <span className="[overflow-wrap:anywhere]">{reason}</span></p>
          <EButton size="sm" variant="ghost" disabled={busy} onClick={() => void api.changeProof({ action: "clearNotPossible" })}>It is possible here — remove the reason</EButton>
        </div>
      ) : reasonOpen ? (
        <div className="space-y-2">
          <label htmlFor={reasonId} className="block text-[0.8125rem] font-[600]">Why is it not possible here? (required)</label>
          <ETextarea
            id={reasonId}
            value={reasonDraft}
            maxLength={FOCUS_REASON_MAX}
            disabled={busy}
            placeholder="e.g. There are no wardrobes at this property"
            onChange={(event) => setReasonDraft(event.target.value)}
          />
          <div className="flex flex-wrap gap-2">
            <EButton size="sm" variant="outline" disabled={busy || !reasonDraft.trim()} onClick={() => void saveReason()}>
              {api.saving ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : null} Save the reason
            </EButton>
            <EButton size="sm" variant="ghost" disabled={api.saving} onClick={() => setReasonOpen(false)}>Not now</EButton>
          </div>
        </div>
      ) : (
        <EButton size="sm" variant="outline" disabled={busy} onClick={() => setReasonOpen(true)}>Not possible at this property</EButton>
      )}

      {api.error ? <p role="alert" className="text-[0.8125rem] text-[hsl(var(--e-danger))]">{api.error}</p> : null}
    </section>
  );
}

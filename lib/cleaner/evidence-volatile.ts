"use client";
import type { EvidenceRecord } from "./evidence-store";

type Scope = { draftIdentity: string; jobId: string };
const listeners = new Set<() => void>();
const originals = new Map<string, EvidenceRecord>();
const activeUploads = new Map<symbol, Scope>();
let revision = 0;
function beforeUnload(event: BeforeUnloadEvent) { event.preventDefault(); event.returnValue = ""; }
function changed() {
  revision++;
  if (typeof window !== "undefined") {
    window.removeEventListener("beforeunload", beforeUnload);
    if (activeUploads.size) window.addEventListener("beforeunload", beforeUnload);
  }
  listeners.forEach(listener => listener());
}
/** Retain before the first asynchronous storage operation, across field/stage unmounts. */
export function retainVolatileEvidence(record: EvidenceRecord) { originals.set(record.id, record); changed(); }
export function releaseVolatileEvidence(id: string) { if (originals.delete(id)) changed(); }
export function getVolatileEvidence(scope: Scope) {
  return Array.from(originals.values()).filter(record => record.draftIdentity === scope.draftIdentity && record.jobId === scope.jobId);
}
export function getVolatileEvidenceRevision() { return revision; }

export function getVolatileEvidenceCount(scope: Scope | null | undefined) {
  return scope ? getVolatileEvidence(scope).length : 0;
}

export function subscribeVolatileEvidence(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Tracks real work until its finally block, even when the field unmounts. */
export function beginActiveEvidenceUpload(scope: Scope) {
  const id = Symbol("upload"); activeUploads.set(id, { ...scope }); changed();
  return () => { if (activeUploads.delete(id)) changed(); };
}
/** Evidence uploads running anywhere in this tab, whatever job or field started them. */
export function getAnyActiveEvidenceUploadCount() { return activeUploads.size; }
export function getActiveEvidenceUploadCount(scope: Scope | null | undefined) {
  return scope ? Array.from(activeUploads.values()).filter(value => value.jobId === scope.jobId && value.draftIdentity === scope.draftIdentity).length : 0;
}

/* ── Captures being processed in this tab ──────────────────────────────────
   A pending device record that is still being worked on is not a failure.
   The job's failed-upload summary skips these until their work settles. */
const activeCaptures = new Map<string, number>();
export function markCaptureActive(id: string) {
  activeCaptures.set(id, (activeCaptures.get(id) ?? 0) + 1); changed();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const count = (activeCaptures.get(id) ?? 1) - 1;
    if (count > 0) activeCaptures.set(id, count); else activeCaptures.delete(id);
    changed();
  };
}
export function isCaptureActive(id: string) { return activeCaptures.has(id); }

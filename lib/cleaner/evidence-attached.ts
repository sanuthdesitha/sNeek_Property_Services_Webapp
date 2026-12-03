"use client";
import type { EvidenceDestination } from "./evidence-destination";
import type { EvidenceReceipt, EvidenceScope } from "./evidence-store";

/**
 * A capture the server acknowledged, announced to whoever holds the job's form.
 *
 * Uploads keep running after a section collapses or the cleaner moves to
 * another stage, so the field that started one may no longer exist when it
 * finishes. The job workspace listens for this and adds the receipt to its
 * draft; the server has already recorded the same attachment, so applying it
 * twice is harmless (media are merged by key).
 */
export interface EvidenceAttachedDetail {
  scope: EvidenceScope;
  destination: EvidenceDestination;
  receipt: EvidenceReceipt;
}

export const EVIDENCE_ATTACHED_EVENT = "sneek:evidence-attached";

export function announceEvidenceAttached(detail: EvidenceAttachedDetail) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<EvidenceAttachedDetail>(EVIDENCE_ATTACHED_EVENT, { detail }));
}

export function subscribeEvidenceAttached(listener: (detail: EvidenceAttachedDetail) => void) {
  if (typeof window === "undefined") return () => {};
  const handle = (event: Event) => {
    const detail = (event as CustomEvent<EvidenceAttachedDetail>).detail;
    if (detail && detail.scope && detail.destination && detail.receipt) listener(detail);
  };
  window.addEventListener(EVIDENCE_ATTACHED_EVENT, handle);
  return () => window.removeEventListener(EVIDENCE_ATTACHED_EVENT, handle);
}

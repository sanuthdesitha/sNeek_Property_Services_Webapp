"use client";
/**
 * Is any upload still running in this tab?
 *
 * Background refreshes must wait while one is. A `router.refresh()` that lands
 * after a deployment makes Next.js reload the whole page (the new server's
 * build no longer matches the page's), and a whole-page reload kills every
 * request in flight. Cleaners saw this as "the website keeps refreshing and my
 * photos have to be uploaded again" (owner report, 2026-12-07).
 *
 * Three sources, because evidence uploads keep running after the field that
 * started them unmounts (its activity batch ends with the field, the
 * evidence tracker does not), and Retry all runs outside any field.
 */
import { getAnyActiveEvidenceUploadCount, subscribeVolatileEvidence } from "@/lib/cleaner/evidence-volatile";
import { hasLiveActivityBatch, subscribeActivityBatches } from "@/lib/client/activity-batches";
import { isRetryingFailedUploads, subscribeFailedUploads } from "@/lib/uploads/failed-uploads";

export function uploadsInProgress(): boolean {
  return getAnyActiveEvidenceUploadCount() > 0 || hasLiveActivityBatch() || isRetryingFailedUploads();
}

/**
 * Run `callback` once no upload is running: now if none is, otherwise as soon
 * as the last one settles. Returns a cancel function.
 */
export function whenUploadsSettle(callback: () => void): () => void {
  if (!uploadsInProgress()) {
    callback();
    return () => undefined;
  }
  let done = false;
  const unsubscribers: Array<() => void> = [];
  const stop = () => {
    done = true;
    unsubscribers.splice(0).forEach((unsubscribe) => unsubscribe());
  };
  const check = () => {
    if (done || uploadsInProgress()) return;
    stop();
    callback();
  };
  unsubscribers.push(subscribeVolatileEvidence(check));
  unsubscribers.push(subscribeActivityBatches({ onLive: check, onEnd: check }));
  unsubscribers.push(subscribeFailedUploads(check));
  return stop;
}

/** Calls `listener` whenever any of the three upload sources changes. Returns an unsubscribe function. */
export function subscribeUploadsInProgress(listener: () => void): () => void {
  const unsubscribers = [
    subscribeVolatileEvidence(listener),
    subscribeActivityBatches({ onLive: listener, onEnd: listener }),
    subscribeFailedUploads(listener),
  ];
  return () => unsubscribers.forEach((unsubscribe) => unsubscribe());
}

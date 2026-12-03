"use client";
import * as React from "react";
import { getEvidence, listEvidence, putEvidence, sameEvidenceScope, type EvidenceRecord, type EvidenceReceipt, type EvidenceScope } from "@/lib/cleaner/evidence-store";
import { beginActiveEvidenceUpload, getVolatileEvidence, isCaptureActive, releaseVolatileEvidence, subscribeVolatileEvidence } from "@/lib/cleaner/evidence-volatile";
import { destinationOf, type EvidenceDestination } from "@/lib/cleaner/evidence-destination";
import { subscribeEvidenceAttached } from "@/lib/cleaner/evidence-attached";
import { clearFailedUploadGroup, replaceFailedUploadGroup, type FailedUploadEntry, type FailedUploadRetryResult } from "@/lib/uploads/failed-uploads";
import { classifyUploadError, isUploadFailureKind, type UploadFailureKind } from "@/lib/uploads/upload-errors";
import { prepareAndUploadFiles } from "./media-capture";

/** Re-reading device copies on every storage write would thrash; settle first. */
const SCAN_DEBOUNCE_MS = 300;

export function jobUploadGroup(scope: Pick<EvidenceScope, "draftIdentity" | "jobId">) {
  return `evidence:${scope.draftIdentity}:${scope.jobId}`;
}

function recordFailureKind(record: EvidenceRecord): UploadFailureKind {
  if (isUploadFailureKind(record.errorKind)) return record.errorKind;
  if (!record.error) return "cancelled";
  return classifyUploadError(new Error(record.error)).kind;
}

/** The same prepared bytes are refused again for these; the cleaner must take the photo again. */
function retryableKind(kind: UploadFailureKind) {
  return kind !== "too_large" && kind !== "unsupported_type";
}

const NOT_FINISHED = "The upload stopped before it finished. The original is saved on this phone.";

/** The original's bytes can still be read; a browser may evict them after a long time. */
async function originalReadable(blob: Blob | undefined): Promise<boolean> {
  if (!blob || blob.size === 0) return false;
  const head = blob.slice(0, 1);
  // Older engines without Blob.arrayBuffer: the upload itself reports a read failure.
  if (typeof head.arrayBuffer !== "function") return true;
  try {
    await head.arrayBuffer();
    return true;
  } catch {
    return false;
  }
}

/** Retries one device copy of job evidence. Never reports success unless the server attached it. */
export async function retryEvidenceCapture(id: string, scope: EvidenceScope, volatile?: EvidenceRecord): Promise<FailedUploadRetryResult> {
  let record = volatile ?? await getEvidence(id).catch(() => undefined);
  if (!record) {
    return { ok: false, kind: "file_gone", retryable: false, message: "This photo is no longer saved on this phone. Take it again." };
  }
  if (!sameEvidenceScope(record, scope)) {
    return { ok: false, kind: "needs_review", retryable: false, message: "This file belongs to an older version of the form. Keep it for the office to review." };
  }
  if (record.status === "attached" || record.status === "detached") return { ok: true };
  if (!(await originalReadable(record.blob))) {
    return { ok: false, kind: "file_gone", retryable: false, message: "The original is no longer readable on this phone. Take it again." };
  }
  // Counted as running work, so submission waits for it like any other upload.
  const finish = beginActiveEvidenceUpload(scope);
  let result: Awaited<ReturnType<typeof prepareAndUploadFiles>>;
  try {
    if (volatile) {
      // Save the in-memory original first; processing reads it back by id.
      await putEvidence(record);
      releaseVolatileEvidence(record.id);
      record = await getEvidence(record.id) ?? record;
    }
    result = await prepareAndUploadFiles([new File([record.blob], record.filename, { type: record.mime })], {
      folder: record.folder,
      source: record.source,
      stamp: record.stamp,
      evidence: { ...scope, fieldId: record.fieldId, destination: record.destination },
      recoveryRecords: [record],
    });
  } finally {
    finish();
  }
  if (result.results[0]) return { ok: true };
  const failure = result.failed[0];
  return failure
    ? { ok: false, kind: failure.kind, retryable: failure.retryable, message: failure.reason }
    : { ok: false, kind: "needs_review", retryable: true, message: "The upload was not confirmed." };
}

/**
 * The job's failed uploads, from the device copies, listed once in the
 * activity bar; and every acknowledged capture applied to the job's draft,
 * including those that finished after their field closed.
 */
export function useJobUploadRecovery({ scope, locked, labelFor, onAttached }: {
  scope: EvidenceScope | null | undefined;
  locked: boolean;
  labelFor: (destination: EvidenceDestination) => string | null;
  onAttached: (destination: EvidenceDestination, receipt: EvidenceReceipt) => void;
}) {
  const labelRef = React.useRef(labelFor);
  labelRef.current = labelFor;
  const attachedRef = React.useRef(onAttached);
  attachedRef.current = onAttached;
  const scopeKey = scope ? JSON.stringify([scope.draftIdentity, scope.jobId, scope.templateId, scope.formRevision]) : null;

  // Receipts for this job only; a late answer for another job is ignored.
  React.useEffect(() => {
    if (!scope) return;
    return subscribeEvidenceAttached(detail => {
      if (!sameEvidenceScope(detail.scope, scope)) return;
      attachedRef.current(detail.destination, detail.receipt);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey]);

  React.useEffect(() => {
    if (!scope) return;
    const group = jobUploadGroup(scope);
    if (locked) { clearFailedUploadGroup(group); return; }
    let disposed = false;
    let generation = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const toEntry = (record: EvidenceRecord, volatile: boolean): FailedUploadEntry => {
      const kind: UploadFailureKind = volatile ? "not_saved" : recordFailureKind(record);
      return {
        id: record.id, group, name: record.filename, where: labelRef.current(destinationOf(record)),
        kind, retryable: retryableKind(kind),
        message: volatile ? "Not saved on this phone yet. Keep this page open." : record.error || NOT_FINISHED,
        retry: () => retryEvidenceCapture(record.id, scope, volatile ? record : undefined),
        // A camera shot that never reached device storage exists only in this page.
        ...(volatile && record.source === "camera" ? { original: new File([record.blob], record.filename, { type: record.mime }) } : {}),
      };
    };

    const scan = async () => {
      const own = ++generation;
      let records: EvidenceRecord[];
      try {
        records = await listEvidence();
      } catch {
        // An unreadable device store is not an empty one: keep what is listed.
        return;
      }
      if (disposed || own !== generation) return;
      const pending = records.filter(record => sameEvidenceScope(record, scope)
        && record.status !== "attached" && record.status !== "detached" && !isCaptureActive(record.id));
      const volatile = getVolatileEvidence(scope).filter(record => sameEvidenceScope(record, scope) && !isCaptureActive(record.id)
        && !pending.some(item => item.id === record.id));
      replaceFailedUploadGroup(group, [...pending.map(record => toEntry(record, false)), ...volatile.map(record => toEntry(record, true))]);
    };
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { timer = null; void scan(); }, SCAN_DEBOUNCE_MS);
    };

    void scan();
    window.addEventListener("cleaner-evidence-changed", schedule);
    window.addEventListener("focus", schedule);
    const unsubscribe = subscribeVolatileEvidence(schedule);
    return () => {
      disposed = true;
      if (timer) clearTimeout(timer);
      window.removeEventListener("cleaner-evidence-changed", schedule);
      window.removeEventListener("focus", schedule);
      unsubscribe();
      clearFailedUploadGroup(group);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey, locked]);
}

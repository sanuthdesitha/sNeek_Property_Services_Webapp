"use client";
/**
 * Every upload in this tab that did not finish, in one list, retried together.
 *
 * Failed uploads used to be listed under each capture field, each with its own
 * "Retry upload: <file>" and "Save original: <file>" buttons, so a bad signal
 * during a 40-photo clean produced a long red column per question. They are now
 * reported here and shown once, in the activity bar, with a single Retry all.
 *
 * Entries are owned by a group: the job workspace (device evidence for that
 * job) or one capture control (uploads that are not job evidence). A group is
 * cleared when its owner goes away, so a late scan or retry can never show one
 * job's files on another job's screen.
 */
import { endActivityBatch, publishActivityBatch } from "@/lib/client/activity-batches";
import type { UploadFailureKind } from "./upload-errors";

export type FailedUploadRetryResult =
  | { ok: true }
  | { ok: false; kind: UploadFailureKind; retryable: boolean; message: string };

export interface FailedUploadEntry {
  /** Stable per file: the capture id for job evidence. */
  id: string;
  /** Owner of the entry (see module comment). */
  group: string;
  name: string;
  /** Question, task or form the file belongs to, when known. */
  where: string | null;
  kind: UploadFailureKind;
  /** False when trying the same file again cannot help (too large, wrong type, gone). */
  retryable: boolean;
  message: string;
  retry: () => Promise<FailedUploadRetryResult>;
  /**
   * Set only when this page holds the cleaner's only copy: a photo or video
   * taken with the camera (not picked from the gallery) that could not be
   * saved on the phone. Closing the page would lose it, so the bar offers one
   * "Save originals" for these. Device-saved evidence never sets it.
   */
  original?: File;
}

export interface RetryAllProgress {
  total: number;
  settled: number;
  succeeded: number;
}

export interface FailedUploadsSnapshot {
  entries: FailedUploadEntry[];
  retrying: RetryAllProgress | null;
}

/** Files retried at once by Retry all. Each still goes through the bounded upload lanes. */
export const RETRY_ALL_CONCURRENCY = 3;
const RETRY_BATCH_ID = "failed-upload-retry-all";

const entries = new Map<string, FailedUploadEntry>();
/** Entry ids currently being retried; scans leave these alone. */
const inRetry = new Set<string>();
const listeners = new Set<() => void>();
let retrying: RetryAllProgress | null = null;
let running: Promise<void> | null = null;
let snapshot: FailedUploadsSnapshot = { entries: [], retrying: null };

function emit() {
  snapshot = { entries: Array.from(entries.values()), retrying: retrying ? { ...retrying } : null };
  listeners.forEach(listener => listener());
}

export function subscribeFailedUploads(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getFailedUploadsSnapshot(): FailedUploadsSnapshot {
  return snapshot;
}

const SERVER_SNAPSHOT: FailedUploadsSnapshot = { entries: [], retrying: null };
export function getServerFailedUploadsSnapshot(): FailedUploadsSnapshot {
  return SERVER_SNAPSHOT;
}

/** Adds or updates entries (by id). */
export function reportFailedUploads(next: FailedUploadEntry[]) {
  if (!next.length) return;
  for (const entry of next) entries.set(entry.id, entry);
  emit();
}

export function clearFailedUpload(id: string) {
  if (entries.delete(id)) emit();
}

/** Removes every entry the group owns, for example when its job closes. */
export function clearFailedUploadGroup(group: string) {
  let changed = false;
  entries.forEach((entry, id) => {
    if (entry.group === group) { entries.delete(id); changed = true; }
  });
  if (changed) emit();
}

/**
 * Replaces the group's entries with a fresh scan. Entries being retried right
 * now are kept as they are; their retry decides what happens to them.
 */
export function replaceFailedUploadGroup(group: string, next: FailedUploadEntry[]) {
  const incoming = new Map(next.map(entry => [entry.id, entry]));
  let changed = false;
  entries.forEach((entry, id) => {
    if (entry.group !== group || inRetry.has(id)) return;
    if (!incoming.has(id)) { entries.delete(id); changed = true; }
  });
  incoming.forEach((entry, id) => {
    if (inRetry.has(id)) return;
    const current = entries.get(id);
    if (current && current.group === group && current.kind === entry.kind && current.message === entry.message
      && current.where === entry.where && current.name === entry.name && current.retryable === entry.retryable) {
      entries.set(id, { ...current, retry: entry.retry });
      return;
    }
    entries.set(id, entry);
    changed = true;
  });
  if (changed) emit();
}

export function isRetryingFailedUploads() {
  return running !== null;
}

/**
 * One tap: every failed upload that can be retried is tried again together.
 * A file that succeeds leaves the list; one that fails again stays with its
 * new reason. Nothing is dropped and nothing is reported as done unless its
 * own retry confirmed it.
 */
export function retryAllFailedUploads(): Promise<void> {
  if (running) return running;
  const targets = Array.from(entries.values()).filter(entry => entry.retryable);
  if (!targets.length) return Promise.resolve();
  targets.forEach(entry => inRetry.add(entry.id));
  retrying = { total: targets.length, settled: 0, succeeded: 0 };
  // The bar shows this retry itself; its upload requests are not counted again.
  publishActivityBatch({ id: RETRY_BATCH_ID, total: targets.length, done: 0, failed: 0, inFlight: [] });
  emit();
  let next = 0;
  const worker = async () => {
    while (next < targets.length) {
      const target = targets[next++];
      let result: FailedUploadRetryResult;
      try {
        result = await target.retry();
      } catch (error) {
        result = { ok: false, kind: "needs_review", retryable: true, message: error instanceof Error ? error.message : "The upload was not confirmed." };
      }
      inRetry.delete(target.id);
      const current = entries.get(target.id);
      if (result.ok) entries.delete(target.id);
      else if (current) entries.set(target.id, { ...current, kind: result.kind, retryable: result.retryable, message: result.message });
      if (retrying) {
        retrying = { ...retrying, settled: retrying.settled + 1, succeeded: retrying.succeeded + (result.ok ? 1 : 0) };
        publishActivityBatch({ id: RETRY_BATCH_ID, total: retrying.total, done: retrying.settled, failed: 0, inFlight: [] });
      }
      emit();
    }
  };
  running = Promise.all(Array.from({ length: Math.min(RETRY_ALL_CONCURRENCY, targets.length) }, worker)).then(() => {
    const succeeded = retrying?.succeeded ?? 0;
    retrying = null;
    running = null;
    targets.forEach(entry => inRetry.delete(entry.id));
    // Failures stay listed here, so the ended batch reports only what finished.
    endActivityBatch(RETRY_BATCH_ID, { done: succeeded, failed: 0 });
    emit();
  });
  return running;
}

/** The listed files whose only copy is this page (see `FailedUploadEntry.original`). */
export function onlyCopyEntries(list: FailedUploadEntry[]): FailedUploadEntry[] {
  return list.filter(entry => entry.original instanceof Blob && entry.original.size > 0);
}

/**
 * Hands every only-copy original to the browser to keep (Files, Photos or
 * Downloads, depending on the phone). Returns how many were offered.
 */
export function saveOnlyCopyOriginals(list: FailedUploadEntry[] = snapshot.entries): number {
  if (typeof document === "undefined") return 0;
  const targets = onlyCopyEntries(list);
  for (const entry of targets) {
    const file = entry.original!;
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = file.name || entry.name;
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    link.remove();
    // Long enough for a slow phone to start the save.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
  return targets.length;
}

/** Test helper: forget everything. */
export function resetFailedUploadsForTests() {
  entries.clear();
  inRetry.clear();
  retrying = null;
  running = null;
  endActivityBatch(RETRY_BATCH_ID, { done: 0, failed: 0 });
  emit();
}

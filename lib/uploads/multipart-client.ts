import { uploadRequest } from "./request";
import { PartTransferError, sendPart, type PartTransferResponse } from "./part-transport";
import { SERVER_SETUP_CODES, UploadHttpError, parseRetryAfter } from "./upload-errors";
import { chooseMultipartPartSize } from "./video-limits";

export interface MultipartUploadInit {
  uploadId: string;
  key: string;
  partUrls: string[]; // pre-signed URLs for each part
  uploadedParts?: { PartNumber: number; ETag: string; Size: number }[];
}

export interface UploadProgress {
  bytesUploaded: number;
  totalBytes: number;
  partsCompleted: number;
  partsTotal: number;
}

/** Why the last part attempt of a failed upload did not succeed. */
export type UploadFailureMode = "stalled" | "refused" | "network" | "offline" | "receipt" | "setup";

/**
 * Diagnostic summary of one multipart transfer. Contains no URLs, keys or
 * signatures, so it is safe to attach to upload-failure telemetry.
 */
export interface UploadTransferStats {
  /** Measured throughput while parts were moving, or null before any bytes moved. */
  bytesPerSecond: number | null;
  partsCompleted: number;
  partsTotal: number;
  /** Route the most recent part attempt used. */
  route: "direct" | "proxy";
  /** Parallel parts in use when the upload settled. */
  concurrency: number;
  stalls: number;
  failureMode: UploadFailureMode | null;
  /** HTTP status of the last refused attempt, when there was one. */
  lastStatus: number | null;
}

export type ConnectionAdvice = "slow" | "offline";

export interface MultipartTransferOptions {
  /** Plain-language connection advice for the person waiting. Fires at most once per kind. */
  onConnectionAdvice?: (advice: ConnectionAdvice) => void;
  /** Called with diagnostics when an upload fails for any reason other than cancellation. */
  onFailureStats?: (stats: UploadTransferStats) => void;
}

/**
 * A part fails only when no bytes move for this long. Mobile handovers and
 * brief signal loss pause transfers for tens of seconds; a dead socket is
 * still released in about a minute.
 */
export const PART_STALL_MS = 60_000;
/** Absolute bound per part attempt: 5 MB at about 5.7 KB/s still completes. */
export const PART_CEILING_MS = 15 * 60_000;
/** Attempts per part, with this backoff between them. Offline waits do not count. */
export const PART_ATTEMPTS = 5;
export const PART_BACKOFF_MS = [1_000, 2_000, 4_000, 8_000] as const;
/** How long to wait for the browser to report it is back online before failing. */
export const OFFLINE_WAIT_MS = 5 * 60_000;
/**
 * Parts in flight, chosen from the measured speed of the whole upload and
 * re-chosen after every part, so a fast connection is used fully
 * (2026-12-19: three parts at most left fast uplinks mostly idle).
 * - at least 2 MB/s (about 16 Mbps): 6 parts at once
 * - at least 1 MB/s (about 8 Mbps): 5
 * - at least 512 KB/s (about 4 Mbps): 4
 * - at least 256 KB/s (about 2 Mbps): 3
 * - at least 96 KB/s (about 0.8 Mbps): 2
 * - slower: 1 part at a time, so each part keeps the whole uplink and is
 *   exposed to a dropout for the shortest time.
 * A stall halves the parts in flight; after STALL_RECOVERY_PARTS parts finish
 * without another stall, one more part is allowed again. A single stall no
 * longer slows the rest of a long upload to one part at a time.
 */
export const MAX_CONCURRENCY = 6;
export const CONCURRENCY_SIX_BYTES_PER_SECOND = 2 * 1024 * 1024;
export const CONCURRENCY_FIVE_BYTES_PER_SECOND = 1024 * 1024;
export const CONCURRENCY_FOUR_BYTES_PER_SECOND = 512 * 1024;
export const CONCURRENCY_THREE_BYTES_PER_SECOND = 256 * 1024;
export const CONCURRENCY_TWO_BYTES_PER_SECOND = 96 * 1024;
export const STALL_RECOVERY_PARTS = 3;
/** Parts relayed through the application server at once (the fallback route). */
export const PROXY_MAX_CONCURRENCY = 3;
/** Below about 0.4 Mbps a long video takes many minutes; say so in plain words. */
export const SLOW_CONNECTION_BYTES_PER_SECOND = 48 * 1024;
/** A flapping connection may skip the attempt count this many times per part. */
const MAX_OFFLINE_FAILURES_PER_PART = 20;
/** Signed part URLs last an hour; refresh them at most this often on a 403. */
const URL_REFRESH_MIN_INTERVAL_MS = 5 * 60_000;

export function chooseConcurrency(bytesPerSecond: number | null): number {
  if (bytesPerSecond === null) return 1;
  if (bytesPerSecond >= CONCURRENCY_SIX_BYTES_PER_SECOND) return 6;
  if (bytesPerSecond >= CONCURRENCY_FIVE_BYTES_PER_SECOND) return 5;
  if (bytesPerSecond >= CONCURRENCY_FOUR_BYTES_PER_SECOND) return 4;
  if (bytesPerSecond >= CONCURRENCY_THREE_BYTES_PER_SECOND) return 3;
  if (bytesPerSecond >= CONCURRENCY_TWO_BYTES_PER_SECOND) return 2;
  return 1;
}

// Control requests are bounded too; setup/completion must never hold the
// capture lock forever. Never blindly retry allocating or completing an upload.
function jsonRequest(url: string, options: RequestInit, signal?: AbortSignal) {
  return uploadRequest(url, options, async response => {
    const body = await response.json().catch(() => ({}));
    // Keep the status: a storage outage (503) is retried, a refused file (400) is not.
    if (!response.ok) {
      throw new UploadHttpError(response.status, body.error || `Upload request failed (${response.status})`, {
        code: typeof body.code === "string" ? body.code : undefined,
        retryAfterMs: parseRetryAfter(response.headers?.get?.("retry-after")),
      });
    }
    return body;
  }, signal);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return; }
    const timer = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolve(); }, ms);
    function onAbort() { clearTimeout(timer); reject(signal!.reason); }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function browserIsOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

class OfflineUploadError extends Error {}

/** Wait (bounded, cancellable) for the browser to report it is back online. */
function waitForOnline(signal: AbortSignal | undefined, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return; }
    if (!browserIsOffline() || typeof window === "undefined") { resolve(); return; }
    const finish = (error?: unknown) => {
      clearTimeout(timer);
      window.removeEventListener("online", onOnline);
      signal?.removeEventListener("abort", onAbort);
      if (error === undefined) resolve(); else reject(error);
    };
    const onOnline = () => finish();
    const onAbort = () => finish(signal!.reason);
    const timer = setTimeout(() => finish(new OfflineUploadError(
      "This phone has been offline for too long. Retry the saved upload when connected."
    )), timeoutMs);
    window.addEventListener("online", onOnline);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Storage closes idle or short sockets with HTTP 400; those are worth retrying. */
function isTransientStorageRejection(response: PartTransferResponse): boolean {
  return response.status === 400 && /RequestTimeout|IncompleteBody/.test(response.body);
}

/** The application's own answer to a proxied part ({ error, code }), when it sent one. */
type PartRefusal = { message?: string; code?: string };

function readPartRefusal(response: PartTransferResponse): PartRefusal {
  if (!response.body) return {};
  try {
    const parsed = JSON.parse(response.body) as { error?: unknown; code?: unknown };
    return {
      message: typeof parsed.error === "string" && parsed.error.trim() ? parsed.error : undefined,
      code: typeof parsed.code === "string" ? parsed.code : undefined,
    };
  } catch {
    return {};
  }
}

function isRetryableStatus(response: PartTransferResponse): boolean {
  // Disk full or storage keys refused: another attempt cannot help (2026-12-21).
  const { code } = readPartRefusal(response);
  if (code && SERVER_SETUP_CODES.has(code)) return false;
  return response.status >= 500 || response.status === 408 || response.status === 429 || isTransientStorageRejection(response);
}

/** Tracks bytes moving on the wire and the time any part was in flight. */
class ThroughputMeter {
  private movedBytes = 0;
  private activeMs = 0;
  private activeSince: number | null = null;
  private inFlight = 0;

  begin() {
    if (this.inFlight++ === 0) this.activeSince = Date.now();
  }
  end() {
    if (--this.inFlight === 0 && this.activeSince !== null) {
      this.activeMs += Date.now() - this.activeSince;
      this.activeSince = null;
    }
  }
  moved(bytes: number) {
    this.movedBytes += bytes;
  }
  bytesPerSecond(): number | null {
    const elapsed = this.activeMs + (this.activeSince !== null ? Date.now() - this.activeSince : 0);
    if (this.movedBytes <= 0 || elapsed <= 0) return null;
    return Math.round(this.movedBytes / (elapsed / 1000));
  }
  elapsedMs(): number {
    return this.activeMs + (this.activeSince !== null ? Date.now() - this.activeSince : 0);
  }
}

/**
 * How long a direct-to-storage refusal is remembered for this page (2026-12-18).
 * Ten minutes: long enough for one batch, short enough that a storage fix made
 * meanwhile is used again soon.
 */
export const DIRECT_REFUSAL_MEMORY_MS = 10 * 60 * 1000;
let directRefusedAt: number | null = null;

function directRecentlyRefused(now: number = Date.now()): boolean {
  return directRefusedAt !== null && now - directRefusedAt < DIRECT_REFUSAL_MEMORY_MS;
}

function rememberDirectRefusal() {
  directRefusedAt = Date.now();
}

/** Tests only: forget an earlier refusal. */
export function resetDirectRefusalMemory() {
  directRefusedAt = null;
}

export async function uploadMultipart(
  blob: Blob,
  filename: string,
  contentType: string,
  onProgress?: (p: UploadProgress) => void,
  signal?: AbortSignal,
  /**
   * Where the file belongs. Was never sent, so every large upload landed in
   * the default `uploads/` prefix while its small siblings went to the right
   * folder — the same job's photos and its walkthrough video ended up in two
   * different places.
   */
  folder?: string,
  /** Durable callers must commit this identity before the first byte is sent. */
  onAllocated?: (allocation: { key: string; uploadId: string }) => Promise<void>,
  resume?: { key: string; uploadId: string },
  options: MultipartTransferOptions = {}
): Promise<{ url: string; key: string }> {
  if (!blob.size) throw new Error("Cannot upload an empty file.");
  signal?.throwIfAborted();
  // 5 MiB parts up to about 9.8 GiB, larger above (lib/uploads/video-limits):
  // any file to 50 GB and far beyond stays within storage's 10,000 parts.
  const partSize = chooseMultipartPartSize(blob.size);
  const parts = Math.ceil(blob.size / partSize);

  const stats: UploadTransferStats = {
    bytesPerSecond: null, partsCompleted: 0, partsTotal: parts, route: "direct",
    concurrency: 1, stalls: 0, failureMode: null, lastStatus: null,
  };
  const reportFailure = () => {
    if (signal?.aborted) return;
    try { options.onFailureStats?.({ ...stats }); } catch { /* Diagnostics never change the outcome. */ }
  };

  // Initiate
  let response: any;
  try {
    response = await jsonRequest(resume ? "/api/uploads/resume-multipart" : "/api/uploads/presign-multipart", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(resume ? { ...resume, size: blob.size, partSize, contentType } : { filename, contentType, partsCount: parts, size: blob.size, ...(folder ? { folder } : {}) }),
    }, signal);
  } catch (error) {
    stats.failureMode = "setup";
    reportFailure();
    throw error;
  }
  if (resume && response.key !== resume.key) throw new Error("Upload recovery returned a different file. No bytes were sent.");
  if (resume && response.completed === true) {
    if (typeof response.url !== "string" || !response.url) throw new Error("Completed upload receipt is missing.");
    onProgress?.({ bytesUploaded: blob.size, totalBytes: blob.size, partsCompleted: parts, partsTotal: parts });
    return { key: response.key, url: response.url };
  }
  const init: MultipartUploadInit = response;
  if (typeof init.key !== "string" || !init.key.trim() || typeof init.uploadId !== "string" || !init.uploadId.trim() ||
    !Array.isArray(init.partUrls) || init.partUrls.length !== parts || init.partUrls.some(url => typeof url !== "string" || !url.trim())) {
    throw new Error("Storage returned an invalid upload allocation. No file bytes were sent.");
  }

  const partETags: { PartNumber: number; ETag: string }[] = new Array(parts);
  let confirmedBytes = 0;
  let partsCompleted = 0;
  // A refusal seen on an earlier file means storage still has no browser
  // access: start on the proxy instead of failing a direct send first for
  // every file of a 114-photo batch (2026-12-18).
  let useProxy = directRecentlyRefused();
  for (const part of init.uploadedParts ?? []) {
    const expectedSize = Math.min(partSize, blob.size - (part.PartNumber - 1) * partSize);
    if (!Number.isInteger(part.PartNumber) || part.PartNumber < 1 || part.PartNumber > parts || !part.ETag || part.Size !== expectedSize || partETags[part.PartNumber - 1]) {
      throw new Error("Storage returned invalid saved video parts. No bytes were sent.");
    }
    partETags[part.PartNumber - 1] = { PartNumber: part.PartNumber, ETag: part.ETag.replaceAll('"', "") };
    confirmedBytes += part.Size;
    partsCompleted++;
  }
  stats.partsCompleted = partsCompleted;

  // Live byte progress: confirmed parts plus bytes of attempts in flight. A
  // failed attempt's bytes are removed, and the reported value never moves
  // backwards, so a retry neither double counts nor makes the bar jump back.
  const inFlightBytes = new Map<number, number>();
  let reportedBytes = 0;
  const publishProgress = () => {
    let moving = 0;
    inFlightBytes.forEach(bytes => { moving += bytes; });
    const actual = Math.min(blob.size, confirmedBytes + moving);
    reportedBytes = Math.max(reportedBytes, actual);
    onProgress?.({ bytesUploaded: reportedBytes, totalBytes: blob.size, partsCompleted, partsTotal: parts });
  };

  const meter = new ThroughputMeter();
  let concurrency = 1;
  // Upper bound set by stalls: halved on each stall, raised by one after
  // STALL_RECOVERY_PARTS clean parts (see MAX_CONCURRENCY).
  let stallCeiling = MAX_CONCURRENCY;
  let cleanPartsSinceStall = 0;
  // Parts relayed through the application share its small server, so that
  // route keeps the earlier limit of three.
  const concurrencyFor = (bytesPerSecond: number | null) =>
    Math.max(1, Math.min(chooseConcurrency(bytesPerSecond), stallCeiling, useProxy ? PROXY_MAX_CONCURRENCY : MAX_CONCURRENCY));
  const rechooseConcurrency = () => {
    concurrency = concurrencyFor(meter.bytesPerSecond());
    stats.concurrency = concurrency;
  };
  const advised = new Set<ConnectionAdvice>();
  const advise = (advice: ConnectionAdvice) => {
    if (advised.has(advice)) return;
    advised.add(advice);
    try { options.onConnectionAdvice?.(advice); } catch { /* Advice is best effort. */ }
  };
  const checkSlowConnection = () => {
    const speed = meter.bytesPerSecond();
    stats.bytesPerSecond = speed;
    // Judge only after enough movement to be meaningful.
    if (speed !== null && speed < SLOW_CONNECTION_BYTES_PER_SECOND && meter.elapsedMs() >= 15_000) advise("slow");
  };

  // Signed URLs expire after an hour; a long slow upload refreshes them through
  // the existing owned-allocation recovery route instead of abandoning the bucket.
  let partUrls = init.partUrls;
  let lastRefreshAt = Date.now();
  let refreshing: Promise<boolean> | null = null;
  const refreshPartUrls = (): Promise<boolean> => {
    if (refreshing) return refreshing;
    if (Date.now() - lastRefreshAt < URL_REFRESH_MIN_INTERVAL_MS) return Promise.resolve(false);
    refreshing = (async () => {
      try {
        const fresh = await jsonRequest("/api/uploads/resume-multipart", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ key: init.key, uploadId: init.uploadId, size: blob.size, partSize, contentType }),
        }, signal);
        // Only the same live allocation may be continued. Anything else keeps
        // the authenticated proxy fallback; recovery stays with explicit Retry.
        if (fresh?.key !== init.key || fresh?.uploadId !== init.uploadId || !Array.isArray(fresh.partUrls) ||
          fresh.partUrls.length !== parts || fresh.partUrls.some((url: unknown) => typeof url !== "string" || !url)) return false;
        partUrls = fresh.partUrls;
        return true;
      } catch {
        signal?.throwIfAborted();
        return false;
      } finally {
        lastRefreshAt = Date.now();
        refreshing = null;
      }
    })();
    return refreshing;
  };

  async function transfer(index: number, slice: Blob, route: "direct" | "proxy"): Promise<PartTransferResponse> {
    stats.route = route;
    let attemptBytes = 0;
    inFlightBytes.set(index, 0);
    meter.begin();
    try {
      const request = route === "direct"
        ? { url: partUrls[index] }
        : {
            url: `/api/uploads/part?${new URLSearchParams({ key: init.key, uploadId: init.uploadId, partNumber: String(index + 1) })}`,
            headers: { "x-upload-size": String(slice.size) },
            parseJson: true,
          };
      return await sendPart({
        ...request, body: slice, signal, stallMs: PART_STALL_MS, ceilingMs: PART_CEILING_MS,
        onBytes: loaded => {
          if (loaded > attemptBytes) meter.moved(loaded - attemptBytes);
          attemptBytes = loaded;
          inFlightBytes.set(index, loaded);
          publishProgress();
          checkSlowConnection();
        },
      });
    } finally {
      meter.end();
      // Removed whatever the outcome: success moves them into confirmed bytes.
      inFlightBytes.delete(index);
    }
  }

  /** One attempt; proxy only for refusals the proxy was built for. */
  async function attemptPart(index: number, slice: Blob): Promise<PartTransferResponse> {
    if (useProxy) return proxyAttempt(index, slice);
    let result: PartTransferResponse;
    try {
      result = await transfer(index, slice, "direct");
    } catch (error) {
      signal?.throwIfAborted();
      // An immediate failure with no bytes sent while online looks like a CORS
      // or blocked-host refusal: stream through the application instead. A
      // stall, a timeout or a drop after bytes moved is retried on this route.
      // A network error after the whole part left is storage answering without
      // CORS headers (a refused signature or policy): the bytes reached it and
      // were turned away, so the same URL will fail again (2026-12-17).
      const unreadableRefusal = error instanceof PartTransferError && error.kind === "network"
        && (error.bytesSent === 0 || error.bytesSent >= slice.size) && !browserIsOffline();
      if (unreadableRefusal) {
        useProxy = true;
        rememberDirectRefusal();
        return proxyAttempt(index, slice);
      }
      throw error;
    }
    if (result.status === 403 && await refreshPartUrls()) {
      result = await transfer(index, slice, "direct");
    }
    if (result.status === 403 || (result.status >= 200 && result.status < 300 && !result.etag)) {
      useProxy = true;
      rememberDirectRefusal();
      return proxyAttempt(index, slice);
    }
    return result;
  }

  async function proxyAttempt(index: number, slice: Blob): Promise<PartTransferResponse> {
    const result = await transfer(index, slice, "proxy");
    if (result.status >= 200 && result.status < 300) {
      const receipt = result.json as { etag?: unknown } | undefined;
      return { ...result, etag: typeof receipt?.etag === "string" ? receipt.etag : "" };
    }
    return result;
  }

  async function uploadPart(index: number): Promise<number | null> {
    if (partETags[index]) return null;
    const start = index * partSize;
    const end = Math.min(start + partSize, blob.size);
    const slice = blob.slice(start, end);
    let res: PartTransferResponse | undefined;
    let lastError: unknown;
    let attempt = 0;
    let offlineFailures = 0;
    let attemptStartedAt = Date.now();
    while (attempt < PART_ATTEMPTS) {
      signal?.throwIfAborted();
      if (browserIsOffline()) {
        advise("offline");
        try {
          await waitForOnline(signal, OFFLINE_WAIT_MS);
        } catch (error) {
          if (error instanceof OfflineUploadError) stats.failureMode = "offline";
          throw error;
        }
      }
      attemptStartedAt = Date.now();
      lastError = undefined;
      try {
        res = await attemptPart(index, slice);
        if (res.status >= 200 && res.status < 300) break;
        stats.lastStatus = res.status;
        stats.failureMode = "refused";
        if (!isRetryableStatus(res)) break;
      } catch (error) {
        signal?.throwIfAborted();
        lastError = error;
        res = undefined;
        if (error instanceof PartTransferError && (error.kind === "stall" || error.kind === "ceiling")) {
          stats.stalls++;
          stats.failureMode = "stalled";
          stallCeiling = Math.max(1, Math.floor(concurrency / 2));
          cleanPartsSinceStall = 0;
          concurrency = Math.min(concurrency, stallCeiling);
          advise("slow");
        } else {
          stats.failureMode = "network";
        }
        // A dropout reported by the browser waits for the connection instead
        // of spending an attempt.
        if (browserIsOffline() && ++offlineFailures <= MAX_OFFLINE_FAILURES_PER_PART) continue;
      }
      attempt++;
      if (attempt < PART_ATTEMPTS) await sleep(PART_BACKOFF_MS[Math.min(attempt - 1, PART_BACKOFF_MS.length - 1)], signal);
    }
    if (lastError !== undefined && !res) throw lastError;
    if (!res || res.status < 200 || res.status >= 300) {
      const message = `Part ${index + 1} upload failed (${res?.status ?? "network error"}). Please retry.`;
      if (!res) throw new Error(message);
      const refusal = readPartRefusal(res);
      throw new UploadHttpError(res.status, refusal.message ?? message, { code: refusal.code });
    }
    const etag = res.etag?.replaceAll('"', "") ?? "";
    if (!etag) {
      stats.failureMode = "receipt";
      throw new Error("Storage did not return an upload receipt. Its CORS settings must expose the ETag header.");
    }
    partETags[index] = { PartNumber: index + 1, ETag: etag };
    confirmedBytes += slice.size;
    partsCompleted++;
    stats.partsCompleted = partsCompleted;
    stats.failureMode = null;
    stats.lastStatus = null;
    if (++cleanPartsSinceStall >= STALL_RECOVERY_PARTS && stallCeiling < MAX_CONCURRENCY) {
      stallCeiling++;
      cleanPartsSinceStall = 0;
    }
    publishProgress();
    const elapsed = Date.now() - attemptStartedAt;
    return elapsed > 0 ? Math.round(slice.size / (elapsed / 1000)) : null;
  }

  /**
   * The first outstanding part goes alone so its speed can be measured; the
   * rest run with a concurrency chosen from that speed. On the first failure
   * nothing new starts, parts already moving settle, and the first error wins.
   */
  async function uploadOutstandingParts(): Promise<void> {
    const pending: number[] = [];
    for (let index = 0; index < parts; index++) if (!partETags[index]) pending.push(index);
    const probe = pending.shift();
    if (probe === undefined) return;
    const probeSpeed = await uploadPart(probe);
    concurrency = concurrencyFor(probeSpeed ?? meter.bytesPerSecond());
    stats.concurrency = concurrency;
    await new Promise<void>((resolve, reject) => {
      let active = 0;
      let failure: { error: unknown } | null = null;
      const launch = () => {
        if (failure) {
          if (active === 0) reject(failure.error);
          return;
        }
        if (pending.length === 0 && active === 0) { resolve(); return; }
        while (pending.length > 0 && active < concurrency) {
          const index = pending.shift()!;
          active++;
          uploadPart(index).then(
            () => { active--; rechooseConcurrency(); launch(); },
            error => { active--; failure ??= { error }; launch(); },
          );
        }
        stats.concurrency = concurrency;
      };
      launch();
    });
  }

  let allocationRetained = false;
  try {
    // A rejected durable write stops all transfer. The catch below aborts this
    // empty multipart allocation using its own cleanup request.
    await onAllocated?.({ key: init.key, uploadId: init.uploadId });
    allocationRetained = Boolean(onAllocated);
    signal?.throwIfAborted();
    publishProgress();
    try {
      await uploadOutstandingParts();
    } finally {
      stats.bytesPerSecond = meter.bytesPerSecond();
      stats.concurrency = concurrency;
    }

    let completed: any;
    try {
      completed = await jsonRequest("/api/uploads/complete-multipart", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ uploadId: init.uploadId, key: init.key, parts: partETags }),
      }, signal);
    } catch (error) {
      stats.failureMode = "setup";
      throw error;
    }
    if (completed.key !== init.key || typeof completed.url !== "string" || !completed.url.trim()) {
      stats.failureMode = "receipt";
      throw new Error("Storage returned an invalid completion receipt. Retry the saved upload to verify it.");
    }
    return { key: completed.key as string, url: completed.url as string };
  } catch (error) {
    reportFailure();
    // Durable evidence keeps its allocation and acknowledged parts for Retry.
    // Clean up only new allocations without recovery metadata. A resumed
    // allocation already has saved identity/parts even if this save failed.
    if (!allocationRetained && !resume) await fetch("/api/uploads/abort-multipart", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ uploadId: init.uploadId, key: init.key }),
      signal: AbortSignal.timeout(10_000),
    }).catch(() => {});
    throw error;
  }
}

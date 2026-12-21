"use client";

/**
 * Estate media capture — native photo/video capture + file picker that posts to
 * the SAME upload endpoint v1 uses (`POST /api/uploads/direct`, multipart with
 * `file` + `folder`, returns `{ key, url }`). Stores the returned S3 *keys*,
 * which is exactly what the job submit endpoint expects under
 * `data.uploads[fieldId]`.
 *
 * Evidence stamping (parity with v1): photos taken with the in-app CAMERA are
 * burned with the same `stampImage` overlay v1 uses (big time, date, weekday,
 * address/GPS, company logo, context tag) via `prepareUploadFile` from
 * `lib/uploads/compress`. GALLERY picks already carry their own timestamp, so
 * they are compressed only — never stamped (v1's no-double-stamp rule). Videos
 * are compressed on the device before multipart upload; documents are unchanged.
 *
 * On mobile the `capture` attribute opens the camera directly; on desktop it
 * falls back to the file picker. Multiple files upload in parallel; each shows a
 * live thumbnail (video fields get a real inline <video> preview) with a remove
 * control, and every committed shot opens in a swipeable lightbox.
 * Zero dependency on v1 UI.
 */
import { endActivityBatch, publishActivityBatch } from "@/lib/client/activity-batches";
import * as React from "react";
import {
  Camera,
  Video,
  Upload,
  X,
  Loader2,
  FileText,
  Play,
  ChevronLeft,
  ChevronRight,
  Film,
  Ban,
  Check,
  ListChecks,
  Trash2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { EVIDENCE_GALLERY_SIZING, prepareUploadFile } from "@/lib/uploads/compress";
import { isStampableImage, type StampGps, type StampOptions } from "@/lib/uploads/stamp";
import { getAccuratePosition } from "@/lib/geo/get-position";
import { uploadMultipart, type ConnectionAdvice, type MultipartTransferOptions, type UploadTransferStats } from "@/lib/uploads/multipart-client";
import { compressVideo, isVideoFile } from "@/lib/uploads/compress-video";
import { getEvidence, listEvidence, putEvidence, isEvidenceVolatile, isTooLargeForDeviceCopy, type EvidenceRecord, type EvidenceScope } from "@/lib/cleaner/evidence-store";
import { processEvidence } from "@/lib/cleaner/evidence-client";
import { useEvidenceScope } from "./evidence-context";
import { getVolatileEvidence, retainVolatileEvidence, releaseVolatileEvidence, beginActiveEvidenceUpload, markCaptureActive } from "@/lib/cleaner/evidence-volatile";
import { announceEvidenceAttached } from "@/lib/cleaner/evidence-attached";
import { AUTO_RETRY_ATTEMPTS, UploadHttpError, autoRetryDelayMs, classifyUploadError, parseRetryAfter, type UploadFailureKind } from "@/lib/uploads/upload-errors";
import { clearFailedUploadGroup, reportFailedUploads, type FailedUploadEntry, type FailedUploadRetryResult } from "@/lib/uploads/failed-uploads";
import { destinationKey, destinationOf, type EvidenceDestination } from "@/lib/cleaner/evidence-destination";
import { deviceStorageAdvice, inspectImageCapture } from "@/lib/uploads/capture-advice";
import { CaptureAdviceNotice } from "./capture-advice-notice";

export interface CapturedMedia {
  key: string;
  url: string;
  kind: "image" | "video" | "file";
  name?: string;
}

const IMAGE_RE = /\.(jpe?g|png|gif|webp|heic|heif|avif)$/i;
const VIDEO_RE = /\.(mp4|mov|m4v|webm|avi|mkv|3gp|mpe?g)$/i;

function kindForFile(file: File): CapturedMedia["kind"] {
  if (file.type.startsWith("image/") || IMAGE_RE.test(file.name)) return "image";
  if (file.type.startsWith("video/") || VIDEO_RE.test(file.name)) return "video";
  return "file";
}

/** Best-effort media kind from a stored key/url when the File is long gone. */
export function kindForUrl(url: string): CapturedMedia["kind"] {
  if (VIDEO_RE.test(url)) return "video";
  if (IMAGE_RE.test(url)) return "image";
  return "file";
}

/* ── Evidence-stamp plumbing (same sources as v1: /api/public/branding + GPS) ── */

type Branding = {
  companyName?: string;
  logoUrl?: string;
  evidenceStamp?: { dateFormat?: string; timeFormat?: string; showWeekday?: boolean };
};

let brandingPromise: Promise<Branding> | null = null;
function getBranding(): Promise<Branding> {
  if (!brandingPromise) {
    brandingPromise = fetch("/api/public/branding", { cache: "force-cache" })
      .then((res) => (res.ok ? res.json() : {}))
      .catch(() => ({}));
  }
  return brandingPromise;
}

/** Cached GPS fix — reused across shots so a burst of captures shares one fix. */
const GPS_TTL_MS = 5 * 60 * 1000;
let gpsCache: { fix: StampGps | null; at: number } | null = null;
let gpsPromise: Promise<StampGps | null> | null = null;
function resolveStampGps(): Promise<StampGps | null> {
  if (gpsCache && Date.now() - gpsCache.at < GPS_TTL_MS) return Promise.resolve(gpsCache.fix);
  if (!gpsPromise) {
    gpsPromise = getAccuratePosition()
      .then((fix) => {
        const value =
          Number.isFinite(fix?.lat) && Number.isFinite(fix?.lng)
            ? { lat: fix.lat, lng: fix.lng, accuracy: fix.accuracy ?? null }
            : null;
        gpsCache = { fix: value, at: Date.now() };
        return value;
      })
      .catch(() => {
        gpsCache = { fix: null, at: Date.now() };
        return null;
      })
      .finally(() => {
        gpsPromise = null;
      });
  }
  return gpsPromise;
}

/**
 * Base evidence-stamp options (branding + timestamp format + GPS), merged with
 * caller context. Exported so other v2 capture paths (e.g. QA workspace) can
 * stamp identically without duplicating the branding/GPS plumbing.
 */
export async function buildEvidenceStamp(extra?: StampOptions | null): Promise<StampOptions> {
  const [branding, gps] = await Promise.all([getBranding(), resolveStampGps()]);
  return {
    companyName: branding.companyName?.trim() || "sNeek Property Services",
    logoUrl: branding.logoUrl || "",
    timezone: "Australia/Sydney",
    dateFormat: branding.evidenceStamp?.dateFormat,
    timeFormat: branding.evidenceStamp?.timeFormat,
    showWeekday: typeof branding.evidenceStamp?.showWeekday === "boolean" ? branding.evidenceStamp.showWeekday : undefined,
    gps,
    ...(extra ?? {}),
  };
}

export type CaptureSource = "camera" | "gallery";

/**
 * v1-parity preprocessing: camera photos get the evidence stamp burnt in;
 * gallery images are compressed only (they already carry their own timestamp);
 * videos/documents pass through untouched. Never throws.
 */
async function prepareCapturedFile(
  file: File,
  source: CaptureSource,
  stamp: StampOptions | null | undefined
): Promise<File> {
  if (!isStampableImage(file)) return file;
  try {
    if (source === "camera" && stamp !== null) {
      return await prepareUploadFile(file, await buildEvidenceStamp(stamp));
    }
    // Uploaded image — don't double-stamp; size it like camera evidence.
    return await prepareUploadFile(file, null, EVIDENCE_GALLERY_SIZING);
  } catch {
    return file;
  }
}

/**
 * A failure that could not possibly succeed on a retry — the server rejected
 * the file itself (too large, wrong type, not signed in).
 */
class PermanentUploadError extends Error {}

/** Above this, an automatic retry costs more than it saves on mobile data. */
const AUTO_RETRY_MAX_BYTES = 25 * 1024 * 1024;
function uploadContentType(file: File): string {
  if (file.type && file.type.toLowerCase() !== "application/octet-stream") return file.type;
  const extension = file.name.split(".").pop()?.toLowerCase();
  const videoTypes: Record<string, string> = { mp4: "video/mp4", mov: "video/quicktime", m4v: "video/x-m4v", webm: "video/webm", avi: "video/x-msvideo", mkv: "video/x-matroska", "3gp": "video/3gpp", mpg: "video/mpeg", mpeg: "video/mpeg" };
  return videoTypes[extension ?? ""] ?? file.type ?? "application/octet-stream";
}

/**
 * One upload, over XHR rather than fetch.
 *
 * fetch cannot report UPLOAD progress — only download. A cleaner sending a
 * 100MB clip therefore watched a spinner that never moved, decided the app had
 * hung, and killed it partway through. XHR exposes upload.onprogress, so the
 * bar reflects bytes actually leaving the phone.
 */
/**
 * The large-file path: presigned multipart, straight to the bucket.
 *
 * Reuses lib/uploads/multipart-client, which v1 already relies on, rather
 * than growing a second implementation — the two would drift, and the one
 * used by the portal nobody tests on a 4G phone is the one that would rot.
 */
async function uploadLargeFile(
  file: File,
  folder: string,
  onBytes?: (sent: number, total: number) => void,
  signal?: AbortSignal,
  onAllocated?: (allocation: { key: string; uploadId: string }) => Promise<void>,
  resume?: { key: string; uploadId: string },
  transfer?: MultipartTransferOptions
): Promise<CapturedMedia> {
  try {
    const { url, key } = await uploadMultipart(
      file,
      file.name,
      uploadContentType(file) || "application/octet-stream",
      (progress) => onBytes?.(progress.bytesUploaded, progress.totalBytes),
      signal,
      folder,
      onAllocated,
      resume,
      transfer
    );
    if (typeof key !== "string" || !key.trim() || typeof url !== "string" || !url.trim()) {
      throw new PermanentUploadError("Upload response is incomplete. The file was not attached.");
    }
    return { key, url, name: file.name, kind: kindForFile(file) };
  } catch (err: any) {
    // An aborted upload is a decision, not a failure — it must not be offered
    // for automatic retry alongside genuine errors.
    if (signal?.aborted) throw new PermanentUploadError("Upload cancelled");
    if (err instanceof PermanentUploadError) throw err;
    // Keep the original error (HTTP status, timeout, stall) so its retry rule
    // and plain reason survive; it used to be rewrapped as a bare Error.
    if (err instanceof Error) throw err;
    throw new Error("Upload failed");
  }
}

/**
 * Above this, the file goes straight to the bucket in parts instead of
 * through our own server.
 *
 * `/api/uploads/direct` parses the request with `req.formData()`, which
 * buffers the WHOLE body into memory before the handler can stream it
 * anywhere. The web container runs on a 512MB heap and the video limit is
 * 300MB, so a long arrival walkthrough could not fit through that path at all
 * — it died as an out-of-memory or a dead socket rather than as an error
 * anyone could read.
 *
 * v1's upload-dropzone has switched to multipart above 10MB for a long time.
 * This component was written against the direct endpoint alone, so the v2
 * cleaner portal — the one cleaners actually use — silently lost the only
 * path that could carry a big video.
 */
const MULTIPART_THRESHOLD_BYTES = 10 * 1024 * 1024;

function uploadOne(
  file: File,
  folder: string,
  onBytes?: (sent: number, total: number) => void,
  signal?: AbortSignal,
  transfer?: MultipartTransferOptions
): Promise<CapturedMedia> {
  // Big files bypass our server entirely: presigned parts, straight to S3.
  // Progress and cancellation both survive, so the UI is unchanged.
  if (isVideoFile(file) || file.size > MULTIPART_THRESHOLD_BYTES) {
    return uploadLargeFile(file, folder, onBytes, signal, undefined, undefined, transfer);
  }
  return new Promise((resolve, reject) => {
    // Cancel has to reach the socket, not just the UI. Hiding the progress bar
    // while the phone keeps pushing a 90MB clip spends exactly the mobile data
    // the cancel button exists to save.
    if (signal?.aborted) {
      reject(new PermanentUploadError("Upload cancelled"));
      return;
    }

    const fd = new FormData();
    fd.append("file", file);
    fd.append("folder", folder);

    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/uploads/direct");

    // No total deadline: a slow uplink is not a failure. A socket on which no
    // bytes move for DIRECT_STALL_MS is, and is aborted so it can be retried
    // instead of spinning forever (the request used to have no limit at all).
    let stalled = false;
    let stallTimer: ReturnType<typeof setTimeout> | undefined;
    const armStall = (ms: number) => {
      if (stallTimer) clearTimeout(stallTimer);
      stallTimer = setTimeout(() => { stalled = true; xhr.abort(); }, ms);
    };
    armStall(DIRECT_STALL_MS);

    const onAbortSignal = () => xhr.abort();
    signal?.addEventListener("abort", onAbortSignal);
    // Fires after load, error, abort and timeout alike — anything narrower
    // leaks a listener per cancelled file onto a long-lived controller.
    xhr.onloadend = () => {
      if (stallTimer) clearTimeout(stallTimer);
      signal?.removeEventListener("abort", onAbortSignal);
    };

    xhr.upload.onprogress = (event) => {
      // After the last byte the server still stores the file; allow longer.
      armStall(event.lengthComputable && event.loaded >= event.total ? DIRECT_STALL_MS * 2 : DIRECT_STALL_MS);
      if (event.lengthComputable) onBytes?.(event.loaded, event.total);
    };

    xhr.onload = () => {
      if (stallTimer) clearTimeout(stallTimer);
      let body: any = {};
      try {
        body = JSON.parse(xhr.responseText || "{}");
      } catch {
        body = {};
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        if (typeof body?.key !== "string" || !body.key.trim() || typeof body?.url !== "string" || !body.url.trim()) {
          reject(new PermanentUploadError("Upload response is incomplete. The file was not attached."));
          return;
        }
        resolve({
          key: body.key,
          url: body.url,
          kind: kindForFile(file),
          name: file.name,
        });
        return;
      }
      const message = body?.error || `Upload failed (${xhr.status})`;
      // The status decides: 408/425/429/5xx are passing conditions and are
      // retried; any other 4xx is the server refusing this file.
      reject(new UploadHttpError(xhr.status, message, {
        code: typeof body?.code === "string" ? body.code : undefined,
        retryAfterMs: parseRetryAfter(xhr.getResponseHeader?.("retry-after")),
      }));
    };

    xhr.onerror = () => { if (stallTimer) clearTimeout(stallTimer); reject(new Error("Network dropped during upload")); };
    xhr.ontimeout = () => { if (stallTimer) clearTimeout(stallTimer); reject(new Error("Upload timed out")); };
    xhr.onabort = () => reject(stalled && !signal?.aborted
      ? new Error("Upload stalled: no data moved for a minute")
      : new PermanentUploadError("Upload cancelled"));
    xhr.send(fd);
  });
}

/**
 * One upload with automatic retries for passing failures (a dropped or
 * stalled connection, a timeout, 408/425/429/5xx), waiting about 2, 5 and 12
 * seconds between attempts and for the phone to come back online. A refused
 * file (any other 4xx) is reported at once with its reason.
 *
 * A big video is deliberately NOT auto-retried here: re-sending 100MB over
 * mobile data to fix a blip that may well repeat is worse than surfacing it.
 * Large files go through multipart, which already retries each part and
 * resumes from finished parts.
 */
async function uploadWithRetry(
  file: File,
  folder: string,
  onBytes?: (sent: number, total: number) => void,
  signal?: AbortSignal,
  transfer?: MultipartTransferOptions
): Promise<CapturedMedia> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await uploadOne(file, folder, onBytes, signal, transfer);
    } catch (err) {
      // A cancelled upload surfaces as PermanentUploadError, so the retry below
      // is skipped without needing its own abort check.
      if (err instanceof PermanentUploadError || signal?.aborted) throw err;
      if (isVideoFile(file) || file.size > AUTO_RETRY_MAX_BYTES) throw err;
      if (!classifyUploadError(err).transient || attempt >= AUTO_RETRY_ATTEMPTS) throw err;
      await waitBeforeRetry(attempt, err, signal);
    }
  }
}

/** A direct upload with no bytes moving for this long is treated as a dropped connection. */
const DIRECT_STALL_MS = 60_000;
/** While the phone reports it is offline, wait this long for it to return before giving up. */
const OFFLINE_WAIT_MS = 2 * 60_000;

function cancellableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new PermanentUploadError("Upload cancelled")); return; }
    const onAbort = () => { clearTimeout(timer); reject(new PermanentUploadError("Upload cancelled")); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolve(); }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function waitForConnection(signal?: AbortSignal): Promise<void> {
  if (typeof navigator === "undefined" || navigator.onLine !== false || typeof window === "undefined") return Promise.resolve();
  return new Promise((resolve, reject) => {
    const finish = (error?: Error) => {
      clearTimeout(timer);
      window.removeEventListener("online", onOnline);
      signal?.removeEventListener("abort", onAbort);
      if (error) reject(error); else resolve();
    };
    const onOnline = () => finish();
    const onAbort = () => finish(new PermanentUploadError("Upload cancelled"));
    // Give up waiting, not the file: the attempt that follows reports the outcome.
    const timer = setTimeout(() => finish(), OFFLINE_WAIT_MS);
    window.addEventListener("online", onOnline);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function waitBeforeRetry(attempt: number, error: unknown, signal?: AbortSignal) {
  await cancellableSleep(autoRetryDelayMs(attempt, error), signal);
  await waitForConnection(signal);
}

/**
 * Job evidence, processed with automatic retries for passing failures.
 *
 * processEvidence is idempotent by design: a capture with a saved allocation
 * resumes that exact upload (finished parts are not sent again), a lost
 * completion answer is found by checking storage, and a known receipt is only
 * attached again, never uploaded again. So an automatic retry cannot create a
 * second object or attach the same photo twice.
 */
async function processEvidenceWithRetry(
  record: EvidenceRecord,
  scope: EvidenceScope,
  upload: Parameters<typeof processEvidence>[2],
  signal?: AbortSignal
): Promise<CapturedMedia> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await processEvidence(record, scope, upload);
    } catch (error) {
      if (signal?.aborted) throw error;
      if (!classifyUploadError(error).transient || attempt >= AUTO_RETRY_ATTEMPTS) throw error;
      await waitBeforeRetry(attempt, error, signal);
    }
  }
}

/**
 * How many job-evidence captures are processed at once.
 *
 * Was one: forty photos ran one after another, each with its own allocation,
 * transfer, completion and attachment round trip, so a batch took minutes and
 * stayed exposed to every dropout for that whole time. Then three (2026-12-03).
 * Four from 2026-12-08: attachments that finish together now share one server
 * transaction (lib/cleaner/evidence-client.ts), so a fourth photo no longer
 * just queues on the job lock. Part transfers go to the storage host, so the
 * application host keeps room for draft saves under the browser's six
 * connections per host.
 */
export const EVIDENCE_PHOTO_CONCURRENCY = 4;
export const EVIDENCE_VIDEO_CONCURRENCY = 1;
/** Phones that report 3GB of memory or less process two photos at a time (2026-12-18). */
export const EVIDENCE_PHOTO_CONCURRENCY_LOW_MEMORY = 2;

/** Photo lane width for this device: four, or two where the browser reports little memory. */
export function evidencePhotoConcurrency(deviceMemory: number | undefined = typeof navigator === "undefined" ? undefined : (navigator as Navigator & { deviceMemory?: number }).deviceMemory): number {
  return typeof deviceMemory === "number" && deviceMemory > 0 && deviceMemory <= 3 ? EVIDENCE_PHOTO_CONCURRENCY_LOW_MEMORY : EVIDENCE_PHOTO_CONCURRENCY;
}

/**
 * How many uploads run at once.
 *
 * Was unbounded: thirty photos opened thirty simultaneous POSTs and thirty
 * canvas compressions on a phone. Browsers run about six connections per host,
 * so the rest queued at the socket layer where a flaky mobile connection killed
 * them silently.
 *
 * Videos get a lane of their own. Three 80MB uploads sharing one phone's uplink
 * each take three times as long and all three stay exposed to the same dropout,
 * so a video batch runs one at a time and finishes sooner in practice.
 */
const PHOTO_CONCURRENCY = 4;
const VIDEO_CONCURRENCY = 1;
const VIDEO_BYTES_THRESHOLD = 8 * 1024 * 1024;

function isHeavyUpload(file: File): boolean {
  return isVideoFile(file) || file.size > VIDEO_BYTES_THRESHOLD;
}

/** What the browser sent for a video: its own compression or the original. */
type VideoEncoding = "compressed" | "original_not_smaller" | "original_unsupported" | "original_too_large" | "original_low_memory" | "original_already_small" | "original_too_slow" | "saved_compressed" | "saved_original";

/** Plain-language connection advice, shown through the existing capture advice. */
function connectionAdviceMessage(advice: ConnectionAdvice, file: File): string {
  const subject = isVideoFile(file) ? "the video" : "the upload";
  return advice === "slow"
    ? `Your connection is slow. Keep this page open; ${subject} is still uploading.`
    : `This phone is offline. Keep this page open; ${subject} will continue when the connection returns.`;
}

/** Shown when a file is too big to keep a second copy on the phone. */
const LARGE_VIDEO_NO_DEVICE_COPY_ADVICE = "This video is too large to keep a spare copy on the phone. It uploads straight from your gallery: keep this page open until it finishes. If the page closes, add the video again.";

/** Shown when a video is too big for the phone to re-encode; it uploads as it is. */
const LARGE_VIDEO_ADVICE = "Large video: uploading it as it is, in parts. Keep this page open; the server makes it smaller afterwards.";
const SLOW_ENCODE_ADVICE = "This phone was slow to make the video smaller, so it is uploading as it is. Keep this page open; the server makes it smaller afterwards.";

const CONNECTION_FAILED_MESSAGE = "The connection was too slow to finish. Retry the saved upload with a better signal or on Wi-Fi; finished parts are not sent again.";

function uploadFailureReason(stats: UploadTransferStats | null): string {
  switch (stats?.failureMode) {
    case "stalled": return "S3_TIMEOUT";
    case "offline":
    case "network": return "NETWORK_ERROR";
    case "refused": return "PART_REJECTED";
    case "setup": return "PRESIGN_REJECTED";
    case "receipt": return "RECEIPT_INVALID";
    default: return "UPLOAD_FAILED";
  }
}

function effectiveConnectionType(): string | null {
  const connection = (navigator as Navigator & { connection?: { effectiveType?: unknown } }).connection;
  return typeof connection?.effectiveType === "string" ? connection.effectiveType.slice(0, 20) : null;
}

/**
 * Best-effort telemetry for a video that finally failed, so the office can see
 * why one phone fails where another succeeds. Diagnostics only: no URLs,
 * storage keys or signatures, and nothing beyond the existing log fields.
 */
function recordVideoUploadFailure(input: {
  original: File;
  sent: File;
  message: string;
  encoding: VideoEncoding;
  stats: UploadTransferStats | null;
  jobId?: string;
}) {
  const { original, sent, message, encoding, stats, jobId } = input;
  const context: Record<string, string | number | boolean | null> = {
    kind: "video",
    encoding,
    originalBytes: original.size,
    speedKbps: stats?.bytesPerSecond != null ? Math.round((stats.bytesPerSecond * 8) / 1000) : null,
    partsDone: stats?.partsCompleted ?? null,
    partsTotal: stats?.partsTotal ?? null,
    failure: stats?.failureMode ?? "unknown",
    route: stats?.route ?? null,
    concurrency: stats?.concurrency ?? null,
    stalls: stats?.stalls ?? null,
    lastStatus: stats?.lastStatus ?? null,
    effectiveType: effectiveConnectionType(),
    online: typeof navigator.onLine === "boolean" ? navigator.onLine : null,
  };
  try {
    void fetch("/api/admin/system/uploads/log-failure", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        filename: sent.name.slice(0, 300),
        size: sent.size,
        mime: (sent.type || original.type || "video").slice(0, 200),
        reason: uploadFailureReason(stats),
        message: message.slice(0, 2_000),
        ...(jobId ? { jobId } : {}),
        context,
      }),
      signal: AbortSignal.timeout(10_000),
    }).catch(() => {});
  } catch {
    // Telemetry never affects the upload outcome.
  }
}

/** At most this many photo failures are logged per batch; the rest share the reason. */
const PHOTO_FAILURE_LOGS_PER_BATCH = 5;

/**
 * Best-effort log of a photo that finally failed (2026-12-21). Until now only
 * videos were logged, so the office could not see why photos failed. The
 * reason is the server's code when it sent one, else the classified kind.
 */
function recordPhotoUploadFailure(input: { file: File; failure: Pick<UploadFailure, "reason" | "kind" | "error">; jobId?: string }) {
  const { file, failure, jobId } = input;
  const serverCode = failure.error instanceof UploadHttpError ? failure.error.code : undefined;
  const status = failure.error instanceof UploadHttpError ? failure.error.status : null;
  try {
    void fetch("/api/admin/system/uploads/log-failure", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        filename: (file.name || "photo").slice(0, 300),
        size: file.size,
        mime: (file.type || "image").slice(0, 200),
        reason: (serverCode ?? `PHOTO_${failure.kind.toUpperCase()}`).slice(0, 200),
        message: failure.reason.slice(0, 2_000),
        ...(jobId ? { jobId } : {}),
        context: {
          kind: "photo",
          lastStatus: status,
          effectiveType: effectiveConnectionType(),
          online: typeof navigator.onLine === "boolean" ? navigator.onLine : null,
        },
      }),
      signal: AbortSignal.timeout(10_000),
    }).catch(() => {});
  } catch {
    // Telemetry never affects the upload outcome.
  }
}

/** One file's outcome in a durable (evidence) batch, as soon as it is known. */
export type EvidenceFileSettled =
  | { index: number; name: string; status: "uploaded"; media: CapturedMedia }
  | { index: number; name: string; status: "failed"; failure: UploadFailure }
  /** The batch was stopped before this file started; its original is kept on the phone. */
  | { index: number; name: string; status: "not_started"; captureId: string };

export interface UploadFailure {
  captureId?: string;
  volatileId?: string;
  name: string;
  reason: string;
  /** Classified reason (lib/uploads/upload-errors). */
  kind: UploadFailureKind;
  /** False when another attempt with the same file cannot help. */
  retryable: boolean;
  /** The original error, so a caller can classify it the same way. */
  error?: unknown;
  /** Kept so the caller can retry exactly this file without re-picking it. */
  file: File;
}

function failureFrom(error: unknown, fallback: string): Pick<UploadFailure, "reason" | "kind" | "retryable" | "error"> {
  const failure = classifyUploadError(error);
  return {
    reason: error instanceof Error && error.message ? error.message : fallback,
    kind: failure.kind,
    retryable: failure.retryable,
    error,
  };
}

export interface UploadProgress {
  name: string;
  phase?: "compressing" | "uploading";
  /** 0-100, or null before the first progress event. */
  percent: number | null;
}

/**
 * Shared stamp → compress → upload pipeline. Reused by MediaCapture and the
 * guided capture surface so evidence stamping is never bypassed.
 *
 * Bounded pool, but each result is written to its ORIGINAL index, so the
 * gallery ends up in the order the cleaner picked the files rather than the
 * order the network happened to finish them.
 *
 * Never rejects: it reports which files failed, why, and hands back the File
 * itself so a retry does not mean re-picking thirty photos to find the two
 * that did not make it.
 */
export async function prepareAndUploadFiles(
  files: File[],
  opts: {
    folder: string;
    stamp?: StampOptions | null;
    source: CaptureSource;
    evidence?: EvidenceScope & { fieldId: string; destination?: EvidenceDestination };
    recoveryRecords?: EvidenceRecord[];
    /** Internal recovery hooks: persist prepared bytes before network. */
    prepared?: File;
    resume?: { key: string; uploadId: string };
    onPrepared?: (file: File) => Promise<void>;
    beforeNetwork?: () => Promise<void>;
    onAllocated?: (allocation: { key: string; uploadId: string }) => Promise<void>;
    noAutoRetry?: boolean;
    /** Job a failed video upload is logged against (durable evidence only). */
    telemetryJobId?: string;
    /** Fires as each file settles. */
    onProgress?: (done: number, total: number) => void;
    /** Durable batches: each file's outcome (uploaded or failed with its reason) as soon as it is known. */
    onFileSettled?: (event: EvidenceFileSettled) => void;
    /** Fires as bytes move, so a big video shows movement rather than a spinner. */
    onFileProgress?: (inFlight: UploadProgress[]) => void;
    /** Advisory checks never replace review of the original or block an upload. */
    onAdvice?: (filename: string, messages: string[]) => void;
    /**
     * Abort the batch. Files already uploaded stay in `results` — a cancel that
     * threw away thirty finished photos to stop the thirty-first would be worse
     * than the wait it saved.
     */
    signal?: AbortSignal;
  }
): Promise<{ results: CapturedMedia[]; failed: UploadFailure[]; failedCount: number }> {
  if (opts.evidence) {
    const results: CapturedMedia[] = []; const failed: UploadFailure[] = [];
    const records: EvidenceRecord[] = opts.recoveryRecords ?? files.map(file => getVolatileEvidence(opts.evidence!).find(record => record.blob === file && destinationKey(destinationOf(record)) === destinationKey(destinationOf(opts.evidence!))) ?? ({
      ...opts.evidence!, id: crypto.randomUUID(), fieldId: opts.evidence!.fieldId,
      filename: file.name, mime: file.type, blob: file, createdAt: Date.now(),
      folder: opts.folder, source: opts.source, stamp: opts.stamp, status: "captured",
    }));
    if (!opts.recoveryRecords) records.forEach(retainVolatileEvidence);
    // Retain originals before asking the browser about available storage.
    if (opts.onAdvice) {
      const advice = await deviceStorageAdvice(files.reduce((total, file) => total + file.size, 0));
      if (advice.length) opts.onAdvice("Device storage", advice);
    }
    /** Saves one original on the device; true once it is durable. */
    const saveOriginal = async (index: number): Promise<boolean> => {
      try {
        if (!opts.recoveryRecords) await putEvidence(records[index]);
        if (isTooLargeForDeviceCopy(records[index].blob)) opts.onAdvice?.(files[index].name, [LARGE_VIDEO_NO_DEVICE_COPY_ADVICE]);
        else if (isEvidenceVolatile(records[index].id)) opts.onAdvice?.(files[index].name, ["Device storage is full or unavailable. Keep this page open until the upload finishes."]);
        releaseVolatileEvidence(records[index].id);
        return true;
      } catch (error) {
        const failure: UploadFailure = { volatileId: records[index].id, name: files[index].name, file: files[index], kind: "not_saved", retryable: true, error,
          reason: `Not saved on this device. Keep this page open and save the original: ${error instanceof Error ? error.message : "storage unavailable"}` };
        failed.push(failure);
        opts.onFileSettled?.({ index, name: files[index].name, status: "failed", failure });
        return false;
      }
    };
    // Originals are saved one after another, in picking order, and each file
    // starts as soon as its own original is durable (2026-12-08: a bulk pick
    // used to wait for every original before the first upload began). Each
    // original still enters durable storage before its compression, stamping
    // or upload.
    const durableReady = new Array<Promise<boolean>>(records.length);
    let previousSave: Promise<unknown> = Promise.resolve();
    for (let index = 0; index < records.length; index++) {
      const saved = previousSave.then(() => saveOriginal(index));
      durableReady[index] = saved;
      previousSave = saved;
    }
    // Each receipt is acknowledged independently, even if later files fail.
    // Bounded lanes (photos, and one for videos); results keep picking order.
    const evidence = opts.evidence;
    const slots: Array<CapturedMedia | null> = new Array(files.length).fill(null);
    let settled = 0;
    let photoFailuresLogged = 0;
    const processOne = async (index: number) => {
      const file = files[index];
      const record = records[index];
      if (!(await durableReady[index])) return;
      const release = markCaptureActive(record.id);
      try {
        const receipt = await processEvidenceWithRetry(record, evidence, async (current, beforeNetwork) => {
          const prepared = current.prepared ? new File([current.prepared], current.preparedName ?? current.filename, { type: current.prepared.type }) : undefined;
          const uploaded = await prepareAndUploadFiles([new File([current.blob], current.filename, { type: current.mime })], {
            folder: `forms/${current.jobId}/${current.id}`, source: current.source, signal: opts.signal,
            stamp: current.stamp === null ? null : { ...current.stamp, capturedAt: current.createdAt },
            prepared, resume: current.allocation, onFileProgress: opts.onFileProgress, onAdvice: opts.onAdvice,
            beforeNetwork, noAutoRetry: true, telemetryJobId: current.jobId,
            onAllocated: async allocation => {
              const parts = allocation.key.split("/");
              if (parts.length !== 5 || parts[0] !== "forms" || parts[1] !== current.jobId || parts[2] !== current.id || !parts[3] || !parts[4]) {
                throw new Error("Upload allocation belongs to another capture. No file bytes were sent.");
              }
              const latest = await getEvidence(current.id);
              if (!latest) throw new Error("Device evidence recovery record disappeared.");
              await putEvidence({ ...latest, allocation });
            },
            onPrepared: async bytes => {
              const latest = await getEvidence(current.id);
              if (!latest) throw new Error("Device evidence recovery record disappeared.");
              await putEvidence({ ...latest, prepared: bytes, preparedName: bytes.name });
            },
          });
          if (!uploaded.results[0]) throw uploaded.failed[0]?.error ?? new Error(uploaded.failed[0]?.reason || "Upload interrupted. Retry the upload.");
          return uploaded.results[0];
        }, opts.signal);
        slots[index] = receipt;
        opts.onFileSettled?.({ index, name: file.name, status: "uploaded", media: receipt });
        const latest = await getEvidence(record.id).catch(() => undefined);
        announceEvidenceAttached({
          scope: { draftIdentity: evidence.draftIdentity, jobId: evidence.jobId, templateId: evidence.templateId, formRevision: evidence.formRevision },
          destination: destinationOf(latest ?? record),
          receipt,
        });
      } catch (error) {
        const failure: UploadFailure = { captureId: record.id, name: file.name, file, ...failureFrom(error, "The upload was not confirmed.") };
        failed.push(failure);
        opts.onFileSettled?.({ index, name: file.name, status: "failed", failure });
        // Videos are logged with transfer detail by the inner upload; photos here.
        if (failure.kind !== "cancelled" && !isVideoFile(file) && photoFailuresLogged < PHOTO_FAILURE_LOGS_PER_BATCH) {
          photoFailuresLogged += 1;
          recordPhotoUploadFailure({ file, failure, jobId: evidence.jobId });
        }
      } finally {
        release();
        settled += 1;
        opts.onProgress?.(settled, files.length);
      }
    };
    const heavyIndexes: number[] = [];
    const lightIndexes: number[] = [];
    files.forEach((file, index) => (isHeavyUpload(file) ? heavyIndexes : lightIndexes).push(index));
    const runEvidenceLane = async (queue: number[], width: number) => {
      let next = 0;
      const worker = async () => {
        while (next < queue.length && !opts.signal?.aborted) await processOne(queue[next++]);
      };
      await Promise.all(Array.from({ length: Math.min(width, queue.length) }, worker));
    };
    await Promise.all([runEvidenceLane(lightIndexes, evidencePhotoConcurrency()), runEvidenceLane(heavyIndexes, EVIDENCE_VIDEO_CONCURRENCY)]);
    // A cancelled batch stops starting files, but every original being saved still finishes saving.
    const durable = await Promise.all(durableReady);
    if (opts.signal?.aborted && opts.onFileSettled) {
      const reported = new Set(failed.map(item => item.captureId ?? item.volatileId));
      records.forEach((record, index) => {
        if (slots[index] || !durable[index] || reported.has(record.id)) return;
        opts.onFileSettled?.({ index, name: files[index].name, status: "not_started", captureId: record.id });
      });
    }
    results.push(...slots.filter((item): item is CapturedMedia => item !== null));
    return { results, failed, failedCount: failed.length };
  }
  const slots: Array<CapturedMedia | null> = new Array(files.length).fill(null);
  const failed: UploadFailure[] = [];
  const inFlight = new Map<number, UploadProgress>();
  let done = 0;

  function publish() {
    opts.onFileProgress?.(Array.from(inFlight.values()));
  }

  // Heavy files run in their own single-file lane; photos run several at a
  // time. Splitting them means a 90MB video never starves a batch of photos,
  // and the photos never fragment the video's bandwidth.
  const heavy: number[] = [];
  const light: number[] = [];
  files.forEach((file, index) => (isHeavyUpload(file) ? heavy : light).push(index));

  async function runLane(queue: number[], width: number) {
    let next = 0;
    async function worker() {
      // Queued files are dropped on cancel rather than started and killed:
      // stamping a photo burns CPU on the phone before a single byte moves.
      while (next < queue.length && !opts.signal?.aborted) {
        const index = queue[next++];
        const file = files[index];
        inFlight.set(index, { name: file.name, percent: null, phase: isVideoFile(file) ? "compressing" : "uploading" });
        publish();
        let dispose: (() => Promise<void>) | undefined;
        let sent: File = file;
        let encoding: VideoEncoding | null = null;
        let transferStats: UploadTransferStats | null = null;
        let connectionAdvised = false;
        try {
          if (opts.onAdvice && !opts.prepared) {
            const advice = await inspectImageCapture(file);
            if (advice.length) opts.onAdvice(file.name, advice);
            opts.signal?.throwIfAborted();
          }
          let prepared: File;
          if (opts.prepared) {
            prepared = opts.prepared;
            if (isVideoFile(file)) encoding = prepared.size < file.size ? "saved_compressed" : "saved_original";
          } else if (isVideoFile(file)) {
            try {
              const result = await compressVideo(file, {
                signal: opts.signal,
                onProgress: (percent) => {
                  inFlight.set(index, { name: file.name, phase: "compressing", percent });
                  publish();
                },
              });
              prepared = result.file;
              dispose = result.dispose;
              encoding = result.skipped ? `original_${result.skipped}` : prepared === file ? "original_not_smaller" : "compressed";
              // A very large video goes up as it is (in parts) and is made
              // smaller on the server; say so instead of failing.
              if (result.skipped === "too_large" || result.skipped === "low_memory") {
                opts.onAdvice?.(file.name, [LARGE_VIDEO_ADVICE]);
              } else if (result.skipped === "too_slow") {
                opts.onAdvice?.(file.name, [SLOW_ENCODE_ADVICE]);
              }
            } catch (error) {
              opts.signal?.throwIfAborted();
              // Encoding support varies by phone/browser. Keep every track by
              // uploading the original instead of discarding valid evidence.
              prepared = file;
              encoding = "original_unsupported";
              opts.onAdvice?.(file.name, ["This phone could not make the video smaller. Uploading the original; the server makes it smaller afterwards. It may take longer and use more data."]);
            }
          } else {
            prepared = await prepareCapturedFile(file, opts.source, opts.stamp);
          }
          sent = prepared;
          inFlight.set(index, { name: file.name, phase: "uploading", percent: 0 });
          publish();
          await opts.onPrepared?.(prepared);
          opts.signal?.throwIfAborted();
          if (!opts.noAutoRetry) await opts.beforeNetwork?.();
          // Durable captures use the settings-aware multipart transport even
          // for small files. Legacy direct uploads use environment-only storage.
          const onBytes = (sent: number, total: number) => {
              inFlight.set(index, {
                name: file.name,
                percent: total > 0 ? Math.round((sent / total) * 100) : null,
                phase: "uploading",
              });
              publish();
            };
          // Slow or offline connections are explained in plain words; failed
          // transfer diagnostics are kept for the failure log below.
          const transfer: MultipartTransferOptions = {
            onConnectionAdvice: advice => {
              connectionAdvised = true;
              opts.onAdvice?.("Connection", [connectionAdviceMessage(advice, file)]);
            },
            onFailureStats: stats => { transferStats = stats; },
          };
          slots[index] = opts.noAutoRetry
            ? await uploadLargeFile(prepared, opts.folder, onBytes, opts.signal, async allocation => {
                await opts.onAllocated?.(allocation);
                await opts.beforeNetwork?.();
              }, opts.resume, transfer)
            : await uploadWithRetry(prepared, opts.folder, onBytes, opts.signal, transfer);
        } catch (err: any) {
          // A file the cleaner cancelled is not a file that failed. Putting it
          // in the red retry box invites them to re-send what they just stopped.
          // "Still uploading" must not outlive the upload it described.
          if (!opts.signal?.aborted && connectionAdvised) {
            opts.onAdvice?.("Connection", [CONNECTION_FAILED_MESSAGE]);
          }
          if (!opts.signal?.aborted && encoding !== null) {
            recordVideoUploadFailure({
              original: file, sent, message: err?.message || "Upload failed",
              encoding, stats: transferStats, jobId: opts.telemetryJobId,
            });
          }
          if (!opts.signal?.aborted) {
            failed.push({
              name: file.name || `File ${index + 1}`,
              file,
              ...failureFrom(err, "Upload failed"),
            });
          }
        } finally {
          // Temporary-file cleanup must not discard upload receipts or stop the lane.
          try { await dispose?.(); } catch { /* Browser storage cleanup is best effort. */ }
          inFlight.delete(index);
          done += 1;
          opts.onProgress?.(done, files.length);
          publish();
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(width, queue.length) }, () => worker()));
  }

  await Promise.all([runLane(light, PHOTO_CONCURRENCY), runLane(heavy, VIDEO_CONCURRENCY)]);

  return {
    results: slots.filter((m): m is CapturedMedia => m !== null),
    failed,
    failedCount: failed.length,
  };
}

/* ── Swipeable media lightbox (shared with the form renderer) ───────────────── */

export interface LightboxItem {
  url: string;
  kind?: CapturedMedia["kind"];
  caption?: string;
}

export function MediaLightbox({
  items,
  index,
  onIndexChange,
  onClose,
}: {
  items: LightboxItem[];
  index: number;
  onIndexChange: (next: number) => void;
  onClose: () => void;
}) {
  const count = items.length;
  const current = items[index];
  const touchX = React.useRef<number | null>(null);

  const go = React.useCallback(
    (delta: number) => {
      if (count === 0) return;
      onIndexChange((index + delta + count) % count);
    },
    [count, index, onIndexChange]
  );

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowRight") go(1);
      else if (e.key === "ArrowLeft") go(-1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, onClose]);

  if (!current) return null;
  const kind = current.kind ?? kindForUrl(current.url);

  return (
    <div
      role="dialog"
      aria-modal="true"
      onClick={onClose}
      className="fixed inset-0 z-[120] flex items-center justify-center bg-black/85 p-4"
      onTouchStart={(e) => {
        touchX.current = e.touches[0]?.clientX ?? null;
      }}
      onTouchEnd={(e) => {
        if (touchX.current == null) return;
        const dx = (e.changedTouches[0]?.clientX ?? touchX.current) - touchX.current;
        if (Math.abs(dx) > 48) go(dx < 0 ? 1 : -1);
        touchX.current = null;
      }}
    >
      <button
        type="button"
        onClick={onClose}
        aria-label="Close"
        className="absolute right-4 top-4 rounded-full bg-white/10 p-2 text-white hover:bg-white/20"
      >
        <X className="h-5 w-5" />
      </button>

      {count > 1 ? (
        <>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              go(-1);
            }}
            aria-label="Previous"
            className="absolute left-3 top-1/2 -translate-y-1/2 rounded-full bg-white/10 p-2.5 text-white hover:bg-white/20"
          >
            <ChevronLeft className="h-6 w-6" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              go(1);
            }}
            aria-label="Next"
            className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full bg-white/10 p-2.5 text-white hover:bg-white/20"
          >
            <ChevronRight className="h-6 w-6" />
          </button>
        </>
      ) : null}

      <figure
        className="flex max-h-full max-w-full flex-col items-center gap-2"
        onClick={(e) => e.stopPropagation()}
      >
        {kind === "video" ? (
          <video
            src={current.url}
            controls
            playsInline
            autoPlay
            className="max-h-[80vh] max-w-full rounded-[var(--e-radius)] bg-black object-contain"
          />
        ) : kind === "file" ? (
          <a
            href={current.url}
            target="_blank"
            rel="noreferrer"
            className="flex flex-col items-center gap-2 rounded-[var(--e-radius)] bg-white/10 px-8 py-10 text-white"
          >
            <FileText className="h-10 w-10" />
            <span className="text-[0.8125rem] underline">Open file</span>
          </a>
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={current.url}
            alt={current.caption || "media"}
            className="max-h-[80vh] max-w-full rounded-[var(--e-radius)] object-contain"
          />
        )}
        <figcaption className="flex items-center gap-3 text-[0.8125rem] text-white/80">
          {count > 1 ? (
            <span className="tabular-nums">
              {index + 1} / {count}
            </span>
          ) : null}
          {current.caption ? <span>{current.caption}</span> : null}
        </figcaption>
      </figure>
    </div>
  );
}

export function MediaCapture({
  evidenceFieldId: suppliedFieldId,
  evidenceDestination,
  value,
  onChange,
  mode = "photo",
  folder = "uploads",
  multiple = true,
  maxFiles,
  minPhotos,
  disabled = false,
  onBusyChange,
  stamp,
  error = false,
}: {
  evidenceFieldId?: string;
  evidenceDestination?: EvidenceDestination;
  value: CapturedMedia[];
  onChange: (next: CapturedMedia[]) => void;
  /** photo → camera + gallery; video → recorder + library; both → all; file → any document. */
  mode?: "photo" | "video" | "both" | "file";
  folder?: string;
  multiple?: boolean;
  /** The field's cap: a pick beyond it uploads only what fits, before any byte moves (2026-12-18). */
  maxFiles?: number;
  minPhotos?: number;
  disabled?: boolean;
  /** Allows the containing action to wait for selected uploads before saving. */
  onBusyChange?: (busy: boolean) => void;
  /**
   * Extra evidence-stamp context (address, reference, contextLabel, tag…)
   * merged over the branding/GPS base. Omit for the default stamp; pass `null`
   * to disable stamping (non-evidence uploads).
   */
  stamp?: StampOptions | null;
  /** Draw an error ring (required-field validation failed). */
  error?: boolean;
}) {
  const evidenceScope = useEvidenceScope();
  const evidenceFieldId = suppliedFieldId ?? (evidenceDestination ? destinationKey(evidenceDestination) : undefined);
  const [busy, setBusy] = React.useState(0);
  const busyRef = React.useRef(0);
  busyRef.current = busy;
  React.useEffect(() => { onBusyChange?.(busy > 0); }, [busy, onBusyChange]);
  // Counting up beats a spinner: on a slow connection a lump spinner is
  // indistinguishable from a hang, and cleaners kill the tab.
  const [progress, setProgress] = React.useState<{ done: number; total: number } | null>(null);
  const [uploadError, setUploadError] = React.useState<string | null>(null);
  const [captureAdvice, setCaptureAdvice] = React.useState<Record<string, string[]>>({});

  const latestValue = React.useRef(value);
  latestValue.current = value;
  const onChangeRef = React.useRef(onChange);
  onChangeRef.current = onChange;
  const mountedRef = React.useRef(true);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const [inFlight, setInFlight] = React.useState<UploadProgress[]>([]);
  // The one activity bar shows this batch; this component draws no spinner
  // or per-file bars of its own.
  const batchId = React.useId();
  React.useEffect(() => {
    if (busy === 0) return;
    publishActivityBatch({
      id: batchId,
      total: progress?.total ?? busy,
      done: progress?.done ?? 0,
      failed: 0,
      inFlight: inFlight.map((item) => ({ percent: item.percent, phase: item.phase })),
    });
  }, [batchId, busy, progress, inFlight]);
  React.useEffect(() => () => endActivityBatch(batchId, { done: 0, failed: 0 }), [batchId]);
  const [lightbox, setLightbox] = React.useState<number | null>(null);
  // Cancelling is not an error, so it must not land in the red error line —
  // a cleaner who deliberately stopped an upload should not be told off.
  const [notice, setNotice] = React.useState<string | null>(null);
  const [selecting, setSelecting] = React.useState(false);
  const [selected, setSelected] = React.useState<Set<string>>(() => new Set());
  // Every live batch, so Cancel stops all of them (a second batch started
  // while the first was running used to leave the first uncancellable).
  const controllersRef = React.useRef(new Map<AbortController, { evidence: boolean }>());

  // Uploads that are not job evidence belong to this control: leaving the
  // screen stops them (they have nowhere to go) and clears their failures
  // from the shared list. Job evidence keeps uploading when a section
  // collapses or the cleaner changes stage: its original is on the device and
  // the job workspace receives the result, so stopping it here only turned a
  // working upload into a failed one.
  const failureGroup = `capture:${batchId}`;
  React.useEffect(() => () => {
    controllersRef.current.forEach((meta, controller) => { if (!meta.evidence) controller.abort(); });
    clearFailedUploadGroup(failureGroup);
  }, [failureGroup]);

  const deliver = React.useCallback((results: CapturedMedia[]) => {
    if (!results.length) return;
    // An unmounted field's job evidence reaches the form through the
    // workspace; a stale onChange here could overwrite newer media.
    if (!mountedRef.current) return;
    onChangeRef.current(multiple ? Array.from(new Map([...latestValue.current, ...results].map(item => [item.key, item])).values()) : results.slice(-1));
  }, [multiple]);

  const runUpload = React.useCallback(
    async (list: File[], source: CaptureSource, recoveryRecords?: EvidenceRecord[]) => {
      if (list.length === 0) return { results: [] as CapturedMedia[], failed: [] as UploadFailure[] };
      if (evidenceFieldId && evidenceScope === null) {
        setUploadError("The form's recovery context is unavailable. Reload or contact the office before capturing evidence.");
        return { results: [] as CapturedMedia[], failed: [] as UploadFailure[] };
      }
      setUploadError(null);
      setNotice(null);
      setBusy((n) => n + list.length);
      const controller = new AbortController();
      const evidence = Boolean(evidenceScope && evidenceFieldId);
      controllersRef.current.set(controller, { evidence });
      const finishActiveUpload = evidenceScope ? beginActiveEvidenceUpload(evidenceScope) : () => {};
      // Cancelled files are neither done nor failed, so they are not counted.
      const outcome = { done: 0, failed: 0 };
      let results: CapturedMedia[] = [];
      let failed: UploadFailure[] = [];
      try {
        // Legacy non-job uploads still keep the selected File objects for retry.
        if (!evidenceScope) void deviceStorageAdvice(list.reduce((total, file) => total + file.size, 0)).then(messages => {
          if (messages.length && !controller.signal.aborted && mountedRef.current) setCaptureAdvice(previous => ({ ...previous, "Device storage": messages }));
        });
        ({ results, failed } = await prepareAndUploadFiles(list, {
          folder,
          stamp,
          source,
          evidence: evidenceScope && evidenceFieldId ? { ...evidenceScope, fieldId: evidenceFieldId, destination: evidenceDestination } : undefined,
          recoveryRecords,
          signal: controller.signal,
          onProgress: (uploadDone, total) => {
            if (mountedRef.current) setProgress(total > 1 ? { done: uploadDone, total } : null);
          },
          onFileProgress: (items) => { if (mountedRef.current) setInFlight(items); },
          onAdvice: (filename, messages) => { if (mountedRef.current) setCaptureAdvice(previous => ({ ...previous, [filename]: messages })); },
        }));
        outcome.done = results.length;
        outcome.failed = failed.length;
        deliver(results);
        if (controller.signal.aborted && mountedRef.current) {
          setNotice(
            results.length > 0
              ? `Upload cancelled — ${results.length} already finished and ${
                  results.length === 1 ? "was" : "were"
                } kept.`
              : "Upload cancelled."
          );
        }
      } catch (e: any) {
        outcome.failed = list.length;
        if (mountedRef.current) setUploadError(e?.message || "Upload failed");
      } finally {
        endActivityBatch(batchId, outcome);
        finishActiveUpload();
        controllersRef.current.delete(controller);
        if (mountedRef.current) {
          setBusy((n) => Math.max(0, n - list.length));
          setProgress(null);
          setInFlight([]);
        }
      }
      return { results, failed };
    },
    [folder, stamp, evidenceScope, evidenceFieldId, evidenceDestination, batchId, deliver]
  );

  // Failures of uploads that are not job evidence go to the shared list in the
  // activity bar (job evidence is listed there by the job workspace from the
  // device copies). Retry all sends the same File again; nothing is re-picked.
  const runUploadRef = React.useRef(runUpload);
  runUploadRef.current = runUpload;
  const reportOwnedFailures = React.useCallback((failed: UploadFailure[], source: CaptureSource) => {
    const owned = failed.filter(item => !item.captureId && !item.volatileId);
    if (!owned.length || !mountedRef.current) return;
    reportFailedUploads(owned.map((item, index): FailedUploadEntry => {
      const id = `${failureGroup}:${Date.now().toString(36)}:${index}:${item.name}`;
      return {
        id, group: failureGroup, name: item.name, where: stamp?.contextLabel ?? null,
        kind: item.kind, retryable: item.retryable, message: item.reason,
        // A camera shot is not in the phone's gallery; this page holds the only copy.
        ...(source === "camera" ? { original: item.file } : {}),
        retry: async (): Promise<FailedUploadRetryResult> => {
          if (!mountedRef.current) return { ok: false, kind: "file_gone", retryable: false, message: "The form this file belonged to was closed. Choose the file again there." };
          const again = await runUploadRef.current([item.file], source);
          if (again.results.length) return { ok: true };
          const next = again.failed[0];
          return next
            ? { ok: false, kind: next.kind, retryable: next.retryable, message: next.reason }
            : { ok: false, kind: "cancelled", retryable: true, message: "Upload cancelled." };
        },
      };
    }));
  }, [failureGroup, stamp?.contextLabel]);

  const cancelUpload = React.useCallback(() => {
    controllersRef.current.forEach((_meta, controller) => controller.abort());
  }, []);

  const handleFiles = React.useCallback(
    async (files: FileList | null, source: CaptureSource) => {
      if (!files || files.length === 0) return;
      let picked = Array.from(files);
      let capNotice: string | null = null;
      // Check the cap before uploading: extra files used to upload in full and
      // then be refused by the server (2026-12-18).
      if (maxFiles && maxFiles > 0) {
        const room = Math.max(0, maxFiles - latestValue.current.length - busyRef.current);
        if (picked.length > room) {
          capNotice = room === 0
            ? `This field holds ${maxFiles}. Remove one before adding more.`
            : `This field holds ${maxFiles}. Uploading the first ${room} of the ${picked.length} you picked; the other ${picked.length - room} were not uploaded.`;
          picked = picked.slice(0, room);
        }
      }
      if (picked.length === 0) {
        if (capNotice) setNotice(capNotice);
        return;
      }
      // runUpload clears the notice before its first await, so set it after the call starts.
      const pending = runUpload(picked, source);
      if (capNotice) setNotice(capNotice);
      const { failed } = await pending;
      reportOwnedFailures(failed, source);
    },
    [runUpload, reportOwnedFailures, maxFiles]
  );



  /**
   * Detach acknowledged media from the draft while retaining the remote object.
   */
  const removeKeys = React.useCallback(
    async (keys: Set<string>) => {
      if (keys.size === 0) return;
      if (evidenceScope && evidenceFieldId) {
        try {
          for (const key of Array.from(keys)) {
            const records = (await listEvidence()).filter(record => record.draftIdentity === evidenceScope.draftIdentity && record.receipt?.key === key);
            const detach = async () => {
            const response = await fetch(`/api/cleaner/jobs/${encodeURIComponent(evidenceScope.jobId)}/evidence`, {
              method: "DELETE", headers: { "Content-Type": "application/json", "X-Cleaner-Draft-Identity": evidenceScope.draftIdentity },
              body: JSON.stringify({ key, formRevision: evidenceScope.formRevision }),
            });
            const body = await response.json();
            if (!response.ok || body?.ok !== true || body.key !== key) throw new Error(body?.error || "Evidence removal was not confirmed.");
            for (const record of records) {
              const latest = await getEvidence(record.id);
              if (latest) await putEvidence({ ...latest, status: "detached" });
            }
            };
            const lockedIds = records.map(record => record.id).sort();
            const withLocks = async (index: number): Promise<void> => {
              if (index === lockedIds.length) return detach();
              if (!navigator.locks?.request) throw new Error("Evidence coordination is unavailable. Reload before removing evidence.");
              return navigator.locks.request(`cleaner-evidence:${lockedIds[index]}`, () => withLocks(index + 1));
            };
            await withLocks(0);
          }
        } catch (error) { setUploadError(error instanceof Error ? error.message : "Evidence removal was not confirmed."); return; }
      }
      onChange(value.filter((m) => !keys.has(m.key)));
      setSelected((prev) => {
        const next = new Set(prev);
        keys.forEach((key) => next.delete(key));
        return next;
      });
      // The index the lightbox is holding refers to a list that no longer
      // exists, so it would open on the wrong shot.
      setLightbox(null);
    },
    [onChange, value, evidenceScope, evidenceFieldId]
  );

  const toggleSelected = React.useCallback((key: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const exitSelecting = React.useCallback(() => {
    setSelecting(false);
    setSelected(new Set());
  }, []);

  // Selection mode with nothing left to select hides its own exit, so the next
  // batch of photos would land straight into a mode the cleaner never chose.
  React.useEffect(() => {
    if (value.length === 0 && selecting) exitSelecting();
  }, [value.length, selecting, exitSelecting]);

  const wantPhoto = mode === "photo" || mode === "both";
  const wantVideo = mode === "video" || mode === "both";
  const wantFile = mode === "file";
  const need = minPhotos ?? 0;
  const short = need > 0 && value.filter((m) => m.kind === "image").length < need;
  const selectedCount = value.filter((m) => selected.has(m.key)).length;
  const allSelected = value.length > 0 && selectedCount === value.length;

  const lightboxItems: LightboxItem[] = value.map((m) => ({
    url: m.url,
    kind: m.kind,
    caption: m.name,
  }));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {wantPhoto ? (
          <CaptureButton
            label="Take photo"
            icon={<Camera className="h-4 w-4" />}
            accept="image/*"
            capture="environment"
            multiple={multiple}
            disabled={disabled}
            onFiles={handleFiles}
          />
        ) : null}
        {wantPhoto ? (
          <CaptureButton
            label="Choose image"
            icon={<Upload className="h-4 w-4" />}
            accept="image/*"
            multiple={multiple}
            disabled={disabled}
            onFiles={handleFiles}
          />
        ) : null}
        {wantVideo ? (
          <CaptureButton
            label="Record video"
            icon={<Video className="h-4 w-4" />}
            accept="video/*"
            capture="environment"
            multiple={multiple}
            disabled={disabled}
            onFiles={handleFiles}
          />
        ) : null}
        {wantVideo ? (
          <CaptureButton
            label="Choose video"
            icon={<Film className="h-4 w-4" />}
            accept="video/*"
            multiple={multiple}
            disabled={disabled}
            onFiles={handleFiles}
          />
        ) : null}
        {wantFile ? (
          <CaptureButton
            label="Attach file"
            icon={<FileText className="h-4 w-4" />}
            accept="*/*"
            multiple={multiple}
            disabled={disabled}
            onFiles={handleFiles}
          />
        ) : null}
        {busy > 0 ? (
          <button
            type="button"
            onClick={cancelUpload}
            className="inline-flex h-9 items-center gap-1.5 rounded-[var(--e-radius-sm)] border border-[hsl(var(--e-danger))] px-3 text-[0.8125rem] font-[550] text-[hsl(var(--e-danger))] transition-colors duration-[160ms] hover:bg-[hsl(var(--e-danger)/0.08)]"
          >
            <Ban className="h-4 w-4" />
            Cancel upload
          </button>
        ) : null}
      </div>

      {wantVideo ? (
        <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
          Any length is fine. Large videos upload in parts and are made smaller automatically.
        </p>
      ) : null}

      {short ? (
        <p className="text-[0.75rem] text-[hsl(var(--e-warning))]">
          At least {need} {need === 1 ? "photo" : "photos"} required —{" "}
          {value.filter((m) => m.kind === "image").length} added.
        </p>
      ) : null}

      {uploadError ? <p className="text-[0.75rem] text-[hsl(var(--e-danger))]">{uploadError}</p> : null}
      <CaptureAdviceNotice advice={captureAdvice} onDismiss={() => setCaptureAdvice({})}/>

      {notice ? (
        <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">{notice}</p>
      ) : null}

      {/* Bulk removal lives above the strip, not inside it. Deleting thirty
          mis-shot photos one X at a time on a phone is the reason cleaners
          submitted jobs with the wrong evidence attached. */}
      {value.length > 0 && !disabled ? (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => (selecting ? exitSelecting() : setSelecting(true))}
            className="inline-flex h-8 items-center gap-1.5 rounded-[var(--e-radius-sm)] border border-[hsl(var(--e-border-strong))] bg-[hsl(var(--e-surface))] px-2.5 text-[0.75rem] font-[550] text-[hsl(var(--e-foreground))] transition-colors duration-[160ms] hover:bg-[hsl(var(--e-muted))]"
          >
            <ListChecks className="h-3.5 w-3.5" />
            {selecting ? "Done" : "Select"}
          </button>
          {selecting ? (
            <>
              <button
                type="button"
                onClick={() =>
                  setSelected(allSelected ? new Set() : new Set(value.map((m) => m.key)))
                }
                className="text-[0.75rem] text-[hsl(var(--e-text-faint))] underline"
              >
                {allSelected ? "Clear all" : "Select all"}
              </button>
              <button
                type="button"
                disabled={selectedCount === 0}
                onClick={() => removeKeys(new Set(selected))}
                className="inline-flex h-8 items-center gap-1.5 rounded-[var(--e-radius-sm)] border border-[hsl(var(--e-danger))] px-2.5 text-[0.75rem] font-[550] text-[hsl(var(--e-danger))] transition-colors duration-[160ms] hover:bg-[hsl(var(--e-danger)/0.08)] disabled:opacity-40"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Remove {selectedCount > 0 ? `${selectedCount} ` : ""}selected
              </button>
            </>
          ) : null}
        </div>
      ) : null}

      {value.length > 0 ? (
        // Horizontally scrollable "recent shots" strip — reviews the whole batch
        // (not a truncated few) so cleaners can scan what they captured.
        <div
          className={cn(
            "flex snap-x gap-2 overflow-x-auto rounded-[var(--e-radius)] pb-1",
            error && "ring-1 ring-[hsl(var(--e-danger))] ring-offset-2"
          )}
        >
          {value.map((m, i) => (
            <div
              key={m.key}
              className={cn(
                "group relative h-24 w-24 shrink-0 snap-start overflow-hidden rounded-[var(--e-radius)] border bg-[hsl(var(--e-surface-sunken))]",
                selecting && selected.has(m.key)
                  ? "border-[hsl(var(--e-gold))] ring-2 ring-[hsl(var(--e-gold))]"
                  : "border-[hsl(var(--e-border))]"
              )}
            >
              <button
                type="button"
                onClick={() => (selecting ? toggleSelected(m.key) : setLightbox(i))}
                className="block h-full w-full"
                aria-pressed={selecting ? selected.has(m.key) : undefined}
                aria-label={
                  selecting
                    ? `${selected.has(m.key) ? "Deselect" : "Select"} ${m.name || "item"}`
                    : m.kind === "video"
                      ? "Play video"
                      : "View photo"
                }
              >
                {m.kind === "image" ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={m.url} alt={m.name || "upload"} loading="lazy" decoding="async" className="h-full w-full object-cover" />
                ) : m.kind === "video" ? (
                  <>
                    <video
                      src={m.url}
                      muted
                      playsInline
                      preload="metadata"
                      className="h-full w-full object-cover"
                    />
                    <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/25 text-white">
                      <Play className="h-6 w-6 drop-shadow" fill="currentColor" />
                    </span>
                  </>
                ) : (
                  <span className="flex h-full w-full flex-col items-center justify-center gap-1 p-1 text-center text-[hsl(var(--e-muted-foreground))]">
                    <FileText className="h-5 w-5" />
                    <span className="line-clamp-2 text-[0.625rem]">{m.name || "file"}</span>
                  </span>
                )}
              </button>
              {selecting ? (
                <span
                  aria-hidden="true"
                  className={cn(
                    "pointer-events-none absolute left-1 top-1 flex h-5 w-5 items-center justify-center rounded-[var(--e-radius-sm)] border",
                    selected.has(m.key)
                      ? "border-[hsl(var(--e-gold))] bg-[hsl(var(--e-gold))] text-[hsl(var(--e-gold-foreground))]"
                      : "border-[hsl(var(--e-border-strong))] bg-[hsl(var(--e-background)/0.85)]"
                  )}
                >
                  {selected.has(m.key) ? <Check className="h-3.5 w-3.5" /> : null}
                </span>
              ) : null}
              {/* Always visible, never hover-revealed: a phone has no hover, and
                  this control being invisible on touch is why cleaners could
                  not drop a bad shot without wiping the whole field. */}
              {!disabled && !selecting ? (
                <button
                  type="button"
                  onClick={() => removeKeys(new Set([m.key]))}
                  aria-label={`Remove ${m.name || "item"}`}
                  className="absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-full bg-[hsl(var(--e-background)/0.85)] text-[hsl(var(--e-foreground))] shadow-[var(--e-elevation-1)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}

      {lightbox != null ? (
        <MediaLightbox
          items={lightboxItems}
          index={lightbox}
          onIndexChange={setLightbox}
          onClose={() => setLightbox(null)}
        />
      ) : null}
    </div>
  );
}

function CaptureButton({
  label,
  icon,
  accept,
  capture,
  multiple,
  disabled,
  onFiles,
}: {
  label: string;
  icon: React.ReactNode;
  accept: string;
  capture?: "environment" | "user";
  multiple?: boolean;
  disabled?: boolean;
  onFiles: (files: FileList | null, source: CaptureSource) => void;
}) {
  return (
    <label
      className={cn(
        "inline-flex h-9 cursor-pointer items-center gap-2 rounded-[var(--e-radius-sm)] border border-[hsl(var(--e-border-strong))] bg-[hsl(var(--e-surface))] px-3 text-[0.8125rem] font-[550] text-[hsl(var(--e-foreground))] transition-colors duration-[160ms] hover:bg-[hsl(var(--e-muted))]",
        disabled && "pointer-events-none opacity-50"
      )}
    >
      <input
        type="file"
        accept={accept}
        // capture is a valid attribute on file inputs (camera/mic). React types
        // accept a string here.
        {...(capture ? { capture } : {})}
        multiple={multiple}
        disabled={disabled}
        className="hidden"
        onChange={(e) => {
          // A `capture` input = fresh camera shot (stamped); plain picker = gallery.
          onFiles(e.target.files, capture ? "camera" : "gallery");
          e.currentTarget.value = "";
        }}
      />
      {icon}
      {label}
    </label>
  );
}

/**
 * Why an upload did not finish, in terms a cleaner can act on, and whether
 * trying the same bytes again can possibly help.
 *
 * Before this module every caller decided on its own: the direct path treated
 * every 4xx as final (so a 429 or 408 was never retried), the evidence path
 * never retried anything automatically, and the storage routes answered 400 for
 * a storage outage, which made a passing problem look like a rejected file.
 *
 * Pure and framework-free so the rules are testable on their own.
 */

/** An HTTP answer from one of our upload or evidence routes. */
export class UploadHttpError extends Error {
  readonly status: number;
  readonly code?: string;
  /** Server-requested wait before another attempt, when it sent one. */
  readonly retryAfterMs?: number;
  constructor(status: number, message: string, options: { code?: string; retryAfterMs?: number } = {}) {
    super(message);
    this.name = "UploadHttpError";
    this.status = status;
    this.code = options.code;
    this.retryAfterMs = options.retryAfterMs;
  }
}

/** A control request (allocation, completion, attachment) that did not answer in time. */
export class UploadTimeoutError extends Error {
  constructor(message = "Upload connection timed out. Retry the saved upload to continue.") {
    super(message);
    this.name = "UploadTimeoutError";
  }
}

export type UploadFailureKind =
  | "too_large"
  | "unsupported_type"
  | "signed_out"
  | "not_allowed"
  | "offline"
  | "network"
  | "timeout"
  | "busy"
  | "server"
  /** The server or its storage needs fixing by the office (disk full, storage keys refused). */
  | "server_setup"
  | "not_saved"
  /** The original is no longer on this phone (a reload, or the browser cleared it). */
  | "file_gone"
  | "needs_review"
  | "cancelled";

export interface UploadFailureClass {
  kind: UploadFailureKind;
  /** True when the same bytes may succeed on another attempt without anyone changing anything. */
  transient: boolean;
  /** True when a person pressing Retry all can possibly help. */
  retryable: boolean;
}

/** Statuses that describe a passing condition rather than the file itself. */
export const TRANSIENT_STATUSES: ReadonlySet<number> = new Set([408, 425, 429, 500, 502, 503, 504]);

/** Evidence attachment codes that clear on their own once the draft catches up. */
const TRANSIENT_CODES: ReadonlySet<string> = new Set(["EVIDENCE_FIELD_INACTIVE"]);

/**
 * Server answers that no automatic retry can fix: someone in the office must
 * free disk space or repair the storage settings first. Mirrors the permanent
 * codes in lib/uploads/server-failure.ts.
 */
export const SERVER_SETUP_CODES: ReadonlySet<string> = new Set([
  "SERVER_DISK_FULL",
  "STORAGE_KEYS_REFUSED",
  "STORAGE_BUCKET_MISSING",
  "STORAGE_NOT_CONFIGURED",
]);

const NETWORK_MESSAGE = /network|failed to fetch|load failed|networkerror|connection (?:lost|reset|dropped|closed)|dropped during upload|ECONNRESET|socket/i;
const TIMEOUT_MESSAGE = /timed out|timeout|stalled|too slow to finish/i;
const CANCELLED_MESSAGE = /^upload cancelled/i;

export function classifyUploadError(error: unknown): UploadFailureClass {
  if (error instanceof UploadHttpError) return classifyStatus(error.status, error.code);
  if (error instanceof UploadTimeoutError) return { kind: "timeout", transient: true, retryable: true };
  const name = error instanceof Error || (typeof DOMException !== "undefined" && error instanceof DOMException) ? (error as Error).name : "";
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  if (name === "AbortError" || CANCELLED_MESSAGE.test(message)) return { kind: "cancelled", transient: false, retryable: true };
  if (name === "TimeoutError") return { kind: "timeout", transient: true, retryable: true };
  if (name === "PartTransferError") {
    const kind = (error as { kind?: string }).kind;
    return kind === "network"
      ? { kind: "network", transient: true, retryable: true }
      : { kind: "timeout", transient: true, retryable: true };
  }
  if (/offline/i.test(message)) return { kind: "offline", transient: true, retryable: true };
  if (name === "TypeError" && message) return { kind: "network", transient: true, retryable: true };
  if (TIMEOUT_MESSAGE.test(message)) return { kind: "timeout", transient: true, retryable: true };
  if (NETWORK_MESSAGE.test(message)) return { kind: "network", transient: true, retryable: true };
  if (/not saved on this device|storage is full|storage (?:is )?unavailable/i.test(message)) {
    return { kind: "not_saved", transient: false, retryable: true };
  }
  // Anything else (a changed form, an uncertain earlier outcome, a removed
  // capture) is never retried automatically; a person may still try again.
  return { kind: "needs_review", transient: false, retryable: true };
}

export function classifyStatus(status: number, code?: string): UploadFailureClass {
  if (code && TRANSIENT_CODES.has(code)) return { kind: "busy", transient: true, retryable: true };
  if (code && SERVER_SETUP_CODES.has(code)) return { kind: "server_setup", transient: false, retryable: true };
  if (status === 413) return { kind: "too_large", transient: false, retryable: false };
  if (status === 415) return { kind: "unsupported_type", transient: false, retryable: false };
  if (status === 401) return { kind: "signed_out", transient: false, retryable: true };
  if (status === 403) return { kind: "not_allowed", transient: false, retryable: true };
  if (status === 408 || status === 504) return { kind: "timeout", transient: true, retryable: true };
  if (status === 425 || status === 429 || status === 503) return { kind: "busy", transient: true, retryable: true };
  if (status >= 500) return { kind: "server", transient: true, retryable: true };
  return { kind: "needs_review", transient: false, retryable: true };
}

/** Reads a Retry-After header (seconds or an HTTP date), bounded to 60 seconds. */
export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - now;
  if (!Number.isFinite(ms) || ms < 0) return undefined;
  return Math.min(ms, 60_000);
}

/**
 * Automatic attempts before the cleaner is asked: the first try plus three
 * retries, waiting about 2, 5 and 12 seconds. Long enough to ride out a lift,
 * a tunnel or a storage hiccup; short enough that a real problem is reported
 * within about twenty seconds of the last failure.
 */
export const AUTO_RETRY_ATTEMPTS = 4;
export const AUTO_RETRY_DELAYS_MS = [2_000, 5_000, 12_000] as const;

/** Wait before automatic retry `attempt` (1-based), with ±20% jitter so a batch does not retry in lockstep. */
export function autoRetryDelayMs(attempt: number, error?: unknown, random: () => number = Math.random): number {
  const base = AUTO_RETRY_DELAYS_MS[Math.min(Math.max(attempt, 1), AUTO_RETRY_DELAYS_MS.length) - 1];
  const jittered = Math.round(base * (0.8 + random() * 0.4));
  const requested = error instanceof UploadHttpError ? error.retryAfterMs : undefined;
  return requested !== undefined ? Math.max(jittered, requested) : jittered;
}

const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

/** One short sentence for the failures that a retry cannot fix, or null when all can be retried. */
export function blockingReasonSentence(kinds: UploadFailureKind[]): string | null {
  const tooLarge = kinds.filter(kind => kind === "too_large").length;
  const wrongType = kinds.filter(kind => kind === "unsupported_type").length;
  const gone = kinds.filter(kind => kind === "file_gone").length;
  const parts: string[] = [];
  if (tooLarge) parts.push(`${tooLarge} ${plural(tooLarge, "file is", "files are")} too large`);
  if (wrongType) parts.push(`${wrongType} ${plural(wrongType, "file is", "files are")} not a photo or video`);
  if (gone) parts.push(`${gone} ${plural(gone, "file is", "files are")} no longer on this phone`);
  const count = tooLarge + wrongType + gone;
  return parts.length ? `${parts.join(", ")}. Take ${plural(count, "it", "them")} again.` : null;
}

/** Plain words for one failure kind, shown beside the file name. */
export function failureKindLabel(kind: UploadFailureKind): string {
  switch (kind) {
    case "too_large": return "Too large";
    case "unsupported_type": return "Not a photo or video";
    case "signed_out": return "Signed out — sign in again";
    case "not_allowed": return "Not allowed for this account";
    case "offline": return "No connection";
    case "network": return "Connection dropped";
    case "timeout": return "Connection too slow";
    case "busy": return "Server busy";
    case "server": return "Server problem";
    case "server_setup": return "Server needs fixing — tell the office";
    case "not_saved": return "Not saved on this phone";
    case "file_gone": return "No longer on this phone — take it again";
    case "cancelled": return "Stopped";
    case "needs_review": return "Not confirmed";
  }
}

export function isUploadFailureKind(value: unknown): value is UploadFailureKind {
  return typeof value === "string" && [
    "too_large", "unsupported_type", "signed_out", "not_allowed", "offline", "network", "timeout",
    "busy", "server", "server_setup", "not_saved", "file_gone", "needs_review", "cancelled",
  ].includes(value);
}

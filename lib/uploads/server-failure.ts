/**
 * Why an upload failed on the server, in words a cleaner and the office can
 * act on (2026-12-21).
 *
 * Owner report: uploads failing everywhere, images and videos, and "it is hard
 * to track what failed, why failed". Every server-side failure in the upload
 * routes was answered "Storage did not answer. The upload will be retried."
 * with a 503: refused storage keys, a missing bucket, a full server disk and a
 * database outage all looked the same, and phones retried failures that no
 * retry could fix.
 *
 * Pure: no server imports, so routes, the storage check and tests share it.
 */

export type UploadServerFailureCode =
  | "STORAGE_KEYS_REFUSED"
  | "STORAGE_BUCKET_MISSING"
  | "STORAGE_NOT_CONFIGURED"
  | "SERVER_DISK_FULL"
  | "DATABASE_UNAVAILABLE"
  | "UPLOAD_STORAGE_UNAVAILABLE";

export type UploadServerFailure = {
  code: UploadServerFailureCode;
  /** HTTP status the route answers with. 503 = try again; 500/507 = fix first. */
  status: number;
  /** Whether the same upload can succeed without someone changing something. */
  retryable: boolean;
  /** Shown to the person uploading. */
  message: string;
  /** For the office (System health, the failure log). */
  officeDetail: string;
};

type ErrorShape = { code?: unknown; name?: unknown; message?: unknown; statusCode?: unknown; errorCode?: unknown; meta?: unknown };

function shape(error: unknown): ErrorShape {
  return error && typeof error === "object" ? (error as ErrorShape) : {};
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

const KEY_CODES = new Set([
  "InvalidAccessKeyId", "SignatureDoesNotMatch", "AccessDenied", "InvalidToken", "ExpiredToken",
  "AuthorizationHeaderMalformed", "Unauthorized", "Forbidden",
]);
const CONFIG_CODES = new Set(["CredentialsError", "ConfigError", "UnknownEndpoint"]);

/** Classify an error thrown inside an upload route. */
export function classifyUploadServerFailure(error: unknown): UploadServerFailure {
  const e = shape(error);
  const code = text(e.code) || text(e.errorCode);
  const message = text(e.message);
  const statusCode = typeof e.statusCode === "number" ? e.statusCode : null;

  // The server's own disk (temp files for videos, the database's disk).
  if (code === "ENOSPC" || /no space left on device|could not extend file|disk full/i.test(message) || code === "53100") {
    return {
      code: "SERVER_DISK_FULL", status: 507, retryable: false,
      message: "The server is out of disk space, so uploads cannot be saved. Your file is kept on this phone. Tell the office.",
      officeDetail: "The server disk is full. Remove old deploy images and build cache on the server (System health shows free space).",
    };
  }

  // Database unreachable or out of connections (Prisma codes).
  if (["P1001", "P1002", "P1008", "P1017", "P2024"].includes(code) || /Can't reach database server|Timed out fetching a new connection/i.test(message)) {
    return {
      code: "DATABASE_UNAVAILABLE", status: 503, retryable: true,
      message: "The server's database is busy. The upload will be retried.",
      officeDetail: "The database did not answer the upload route (unreachable or out of connections).",
    };
  }

  if (code === "NoSuchBucket") {
    return {
      code: "STORAGE_BUCKET_MISSING", status: 500, retryable: false,
      message: "Photo storage is not set up on the server (the storage bucket was not found). Your file is kept on this phone. Tell the office.",
      officeDetail: "Storage answered NoSuchBucket. Check the bucket name in Settings › Integrations › Storage.",
    };
  }

  if (KEY_CODES.has(code) || statusCode === 401 || (statusCode === 403 && code !== "RequestTimeTooSkewed")) {
    return {
      code: "STORAGE_KEYS_REFUSED", status: 500, retryable: false,
      message: "Photo storage refused the server's keys, so nothing can upload. Your file is kept on this phone. Tell the office.",
      officeDetail: `Storage refused the access keys (${code || statusCode}). Check or re-enter the storage keys in Settings › Integrations › Storage, then run Test storage.`,
    };
  }

  if (CONFIG_CODES.has(code) || /Missing credentials in config|Missing region in config|Bucket is required|Invalid bucket name/i.test(message)) {
    return {
      code: "STORAGE_NOT_CONFIGURED", status: 500, retryable: false,
      message: "Photo storage is not set up on the server. Your file is kept on this phone. Tell the office.",
      officeDetail: `Storage is not configured (${code || message.slice(0, 120)}). Enter the storage keys, bucket and endpoint in Settings › Integrations › Storage.`,
    };
  }

  return {
    code: "UPLOAD_STORAGE_UNAVAILABLE", status: 503, retryable: true,
    message: "Storage did not answer. The upload will be retried.",
    officeDetail: `Storage did not answer${code ? ` (${code})` : ""}.`,
  };
}

/** Codes a phone should not retry automatically: something must be fixed first. */
export function isPermanentUploadServerCode(code: unknown): boolean {
  return code === "STORAGE_KEYS_REFUSED" || code === "STORAGE_BUCKET_MISSING" || code === "STORAGE_NOT_CONFIGURED" || code === "SERVER_DISK_FULL";
}

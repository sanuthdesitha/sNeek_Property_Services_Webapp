import "server-only";
import { resolveS3 } from "@/lib/s3";
import { fetchPublicUrlBytes, type SafeFetchRefusal } from "@/lib/security/safe-fetch";
import { allowedUploadKind } from "@/lib/uploads/validate";

/**
 * Bytes of a saved file the server attaches to an email (quote reference
 * images, shopping receipts). Security review 2026-12-14.
 *
 * These records hold our own upload key and a display URL. The key was
 * checked when the record was saved; the URL was not. So the file is read
 * from storage BY KEY and the saved URL is never requested. Only an old
 * record without a usable key falls back to its URL: a link under our public
 * storage address is read from storage too, and anything else goes through
 * the address-checked fetch (https, public addresses, no redirects, limits).
 */

export type AttachmentKind = "image" | "file" | "video";

export type AttachmentSource = { key?: string | null; url?: string | null };

export type AttachmentLimits = {
  maxBytes: number;
  timeoutMs: number;
  acceptKinds: readonly AttachmentKind[];
};

export type AttachmentRefusal = "NO_SOURCE" | "NOT_FOUND" | "TOO_LARGE" | "WRONG_TYPE" | "EMPTY" | "TIMEOUT" | "STORAGE_ERROR";

export type AttachmentLoad =
  | { ok: true; bytes: Buffer; contentType: string | null; from: "storage" | "external" }
  | { ok: false; reason: AttachmentRefusal | SafeFetchRefusal };

const UNSAFE_KEY_CHARACTERS = /[\\\u0000-\u001f\u007f]/;

function isStorageKey(value: string): boolean {
  if (!value || value.length > 1000 || value.includes("://") || value.startsWith("/")) return false;
  if (UNSAFE_KEY_CHARACTERS.test(value)) return false;
  return value.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/** The storage key a record points at, or null when it names none. */
export function attachmentStorageKey(source: AttachmentSource, publicBase = process.env.S3_PUBLIC_BASE_URL): string | null {
  const key = typeof source.key === "string" ? source.key.trim() : "";
  if (isStorageKey(key)) return key;
  const url = typeof source.url === "string" ? source.url.trim() : "";
  const base = (publicBase ?? "").replace(/\/+$/, "");
  if (!base || !url.startsWith(`${base}/`)) return null;
  let derived: string;
  try {
    derived = url.slice(base.length + 1).split(/[?#]/)[0].split("/").map((segment) => decodeURIComponent(segment)).join("/");
  } catch {
    return null;
  }
  return isStorageKey(derived) ? derived : null;
}

function kindAccepted(contentType: string | null, name: string, accept: readonly AttachmentKind[]): boolean {
  const kind = allowedUploadKind(contentType, name);
  return kind !== null && accept.includes(kind);
}

function withTimeout<T>(work: Promise<T>, timeoutMs: number, onTimeout: () => void): Promise<T | "TIMEOUT"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"TIMEOUT">((resolve) => {
    timer = setTimeout(() => {
      onTimeout();
      resolve("TIMEOUT");
    }, timeoutMs);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

function storageErrorReason(error: unknown): AttachmentRefusal {
  const record = error as { code?: string; statusCode?: number } | null;
  if (record?.code === "NotFound" || record?.code === "NoSuchKey" || record?.statusCode === 404) return "NOT_FOUND";
  return "STORAGE_ERROR";
}

async function readFromStorage(key: string, limits: AttachmentLimits): Promise<AttachmentLoad> {
  const { client, bucket } = await resolveS3();
  try {
    const head = await client.headObject({ Bucket: bucket, Key: key }).promise();
    const size = Number(head.ContentLength ?? NaN);
    if (!Number.isFinite(size) || size <= 0) return { ok: false, reason: "EMPTY" };
    if (size > limits.maxBytes) return { ok: false, reason: "TOO_LARGE" };
    const contentType = head.ContentType ?? null;
    if (!kindAccepted(contentType, key, limits.acceptKinds)) return { ok: false, reason: "WRONG_TYPE" };

    const request = client.getObject({ Bucket: bucket, Key: key, IfMatch: head.ETag });
    const object = await withTimeout(request.promise(), limits.timeoutMs, () => request.abort());
    if (object === "TIMEOUT") return { ok: false, reason: "TIMEOUT" };
    const body = object.Body;
    const bytes = Buffer.isBuffer(body) ? body : body instanceof Uint8Array ? Buffer.from(body) : typeof body === "string" ? Buffer.from(body) : null;
    if (!bytes || bytes.length === 0) return { ok: false, reason: "EMPTY" };
    if (bytes.length > limits.maxBytes) return { ok: false, reason: "TOO_LARGE" };
    return { ok: true, bytes, contentType, from: "storage" };
  } catch (error) {
    return { ok: false, reason: storageErrorReason(error) };
  }
}

export async function loadAttachmentBytes(source: AttachmentSource, limits: AttachmentLimits): Promise<AttachmentLoad> {
  const key = attachmentStorageKey(source);
  if (key) return readFromStorage(key, limits);
  const url = typeof source.url === "string" ? source.url.trim() : "";
  if (!url) return { ok: false, reason: "NO_SOURCE" };
  const path = (() => {
    try {
      return new URL(url).pathname;
    } catch {
      return url;
    }
  })();
  const fetched = await fetchPublicUrlBytes(url, {
    maxBytes: limits.maxBytes,
    timeoutMs: limits.timeoutMs,
    acceptContentType: (contentType) => kindAccepted(contentType, path, limits.acceptKinds),
  });
  if (!fetched.ok) return { ok: false, reason: fetched.reason };
  return { ok: true, bytes: fetched.bytes, contentType: fetched.contentType, from: "external" };
}

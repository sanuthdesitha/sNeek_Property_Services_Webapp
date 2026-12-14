/**
 * Who uploaded a stored file.
 *
 * Every upload route (`presign`, `direct`, `presign-multipart`) builds its
 * object key on the server as `<folder>/<uploader user id>/<random>.<ext>`.
 * The uploader never chooses that middle segment, so it is a trustworthy
 * record of who put the file there. A route that accepts a key as evidence
 * can therefore check that the person submitting it is the person who
 * uploaded it, instead of trusting any string the browser sends.
 *
 * Pure: the database lookups that widen "own" to co-workers on the same job
 * live in `ownership-server.ts`.
 */

import { sanitizeUploadFolder } from "./validate";

const UNSAFE_CHARACTERS = /[\\\u0000- \u007f]/;
const MAX_KEY_LENGTH = 1000;

/** The uploader's user id, or null when the key is not an upload-route key. */
export function uploadKeyOwnerId(key: unknown): string | null {
  if (typeof key !== "string") return null;
  if (!key || key.length > MAX_KEY_LENGTH || UNSAFE_CHARACTERS.test(key)) return null;
  const parts = key.split("/");
  if (parts.length < 3) return null;
  if (parts.some((part) => !part || part === "." || part === "..")) return null;
  return parts[parts.length - 2];
}

export function isOwnUploadKey(key: unknown, userId: string): boolean {
  const owner = uploadKeyOwnerId(key);
  return owner !== null && owner === userId;
}

/** Keys whose uploader is not one of the allowed people (or cannot be read). */
export function uploadKeysNotOwnedBy(keys: readonly unknown[], allowedOwnerIds: readonly string[]): string[] {
  const allowed = new Set(allowedOwnerIds);
  const foreign: string[] = [];
  for (const key of keys) {
    const owner = uploadKeyOwnerId(key);
    if (owner === null || !allowed.has(owner)) foreign.push(String(key));
  }
  return foreign;
}

export const FOREIGN_UPLOAD_CODE = "FOREIGN_UPLOAD_REFERENCE";
export const FOREIGN_UPLOAD_MESSAGE =
  "One of the attached files was not uploaded from your account, so it cannot be used here. Remove it and attach the file again.";

/**
 * Folders only the office writes to: branding, website, property guides,
 * form references and similar. Field roles upload evidence, never these.
 */
const OFFICE_ONLY_FOLDERS = [
  "branding",
  "website",
  "property-access",
  "property-setup",
  "property-custom",
  "onboarding-access",
  "form-references",
  "form-theme",
  "task-references",
  "final-checkup",
  "jobs/reference",
  "jobs/notices",
  "quote-references",
  "laundry-confirmations",
  "reports",
  "public",
];

const FIELD_ROLES = new Set(["CLEANER", "CLIENT", "LAUNDRY", "MAINTENANCE"]);

/** False when a field role tries to upload into an office-owned folder. */
export function uploadFolderAllowedForRole(folder: string, role: string | null | undefined): boolean {
  if (!role || !FIELD_ROLES.has(role)) return true;
  const normalized = folder.toLowerCase();
  return !OFFICE_ONLY_FOLDERS.some((reserved) => normalized === reserved || normalized.startsWith(`${reserved}/`));
}

/** The random file name every upload route writes: `<uuid>.<extension>`. */
const UPLOAD_FILE_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[^./]{1,64}$/;

export type UploadKeyCaller = { id: string; role: string | null | undefined };

export type UploadKeyScope =
  | { allowed: true; folder: string }
  | { allowed: false; status: 403; reason: "NOT_AN_UPLOAD_KEY" | "NOT_THE_UPLOADER" | "FOLDER_NOT_ALLOWED" };

/**
 * Whether a key sent back to the multipart part / complete / abort / resume
 * routes is one the allocation step could have made for this caller
 * (security review 2026-12-14: these routes checked only the uploader segment).
 *
 * The allocation route builds `<folder>/<caller id>/<uuid>.<extension>` after
 * checking the folder's characters and that the caller's role may write
 * there. The same rules are checked again here against the caller's CURRENT
 * role, so a key outside that layout, someone else's key, or a folder the
 * caller may no longer write to is refused. Storage itself ties an upload id
 * to its key (`NoSuchUpload` for any other key).
 */
export function checkMultipartUploadKey(key: unknown, caller: UploadKeyCaller): UploadKeyScope {
  const owner = uploadKeyOwnerId(key);
  if (owner === null || typeof key !== "string") return { allowed: false, status: 403, reason: "NOT_AN_UPLOAD_KEY" };
  const segments = key.split("/");
  const fileName = segments[segments.length - 1];
  const folder = segments.slice(0, -2).join("/");
  if (!UPLOAD_FILE_NAME.test(fileName) || sanitizeUploadFolder(folder) !== folder) {
    return { allowed: false, status: 403, reason: "NOT_AN_UPLOAD_KEY" };
  }
  if (owner !== caller.id) return { allowed: false, status: 403, reason: "NOT_THE_UPLOADER" };
  if (!uploadFolderAllowedForRole(folder, caller.role)) return { allowed: false, status: 403, reason: "FOLDER_NOT_ALLOWED" };
  return { allowed: true, folder };
}

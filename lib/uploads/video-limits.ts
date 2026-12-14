/**
 * Upload size rules shared by the browser and the upload routes (2026-12-03).
 *
 * Videos have no application size limit unless the owner sets one with
 * `VIDEO_MAX_UPLOAD_MB`. The only hard limits are the storage service's own
 * multipart ceilings (S3-compatible: at most 10,000 parts of 5 MiB to 5 GiB,
 * the last part may be smaller). Photos keep their own limits elsewhere.
 */

const MIB = 1024 * 1024;

/** Storage minimum for every part except the last. */
export const MULTIPART_MIN_PART_BYTES = 5 * MIB;
/** Storage maximum for one part. */
export const MULTIPART_MAX_PART_BYTES = 5 * 1024 * MIB;
/** Storage maximum number of parts in one upload. */
export const MULTIPART_MAX_PARTS = 10_000;
/**
 * Parts stay at the 5 MiB minimum up to this many parts (about 9.8 GiB), so a
 * slow phone finishes a part every few seconds and a resume repeats little.
 * Larger files use bigger parts so one allocation never signs more than this
 * many part URLs (each about 500 bytes in the allocation response).
 */
export const MULTIPART_TARGET_PARTS = 2_000;

/** Largest file the part rule can carry: 10,000 parts of 5 GiB. */
export const MULTIPART_MAX_FILE_BYTES = MULTIPART_MAX_PARTS * MULTIPART_MAX_PART_BYTES;

/**
 * Part size for a file of `size` bytes.
 *
 * - Up to 2,000 parts of 5 MiB (about 9.8 GiB): 5 MiB, exactly as before, so a
 *   saved upload allocated by an older page resumes with the same parts.
 * - Above that: the size divided over 2,000 parts, rounded up to a whole MiB
 *   (6 GB uses 5 MiB parts; 50 GB uses 24 MiB parts, under 2,000 of them).
 * - Never more than 10,000 parts and never more than 5 GiB per part; a file
 *   that cannot fit even then is refused before any byte is sent.
 */
export function chooseMultipartPartSize(size: number): number {
  if (!Number.isFinite(size) || size <= 0) throw new Error("Cannot upload an empty file.");
  if (size > MULTIPART_MAX_FILE_BYTES) throw new Error("This file is larger than storage can accept in one upload (about 50 TB).");
  if (size <= MULTIPART_TARGET_PARTS * MULTIPART_MIN_PART_BYTES) return MULTIPART_MIN_PART_BYTES;
  const spread = Math.ceil(Math.ceil(size / MULTIPART_TARGET_PARTS) / MIB) * MIB;
  const withinPartLimit = Math.ceil(size / MULTIPART_MAX_PARTS);
  return Math.min(MULTIPART_MAX_PART_BYTES, Math.max(MULTIPART_MIN_PART_BYTES, spread, withinPartLimit));
}

export function multipartPartCount(size: number, partSize = chooseMultipartPartSize(size)): number {
  return Math.ceil(size / partSize);
}

/**
 * The owner's optional safety ceiling for one video, from `VIDEO_MAX_UPLOAD_MB`.
 * Unset, empty, 0 or not a positive number: null, meaning no application limit.
 */
export function videoUploadCeilingBytes(raw: string | undefined = process.env.VIDEO_MAX_UPLOAD_MB): number | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const megabytes = Number(trimmed);
  if (!Number.isFinite(megabytes) || megabytes <= 0) return null;
  return Math.floor(megabytes * MIB);
}

/** Plain refusal for a video above the owner's ceiling (answered with HTTP 413). */
export function videoCeilingMessage(ceilingBytes: number): string {
  const megabytes = Math.floor(ceilingBytes / MIB);
  const amount = megabytes >= 1024 ? `${(megabytes / 1024).toFixed(megabytes % 1024 === 0 ? 0 : 1)} GB` : `${megabytes} MB`;
  return `This video is larger than the ${amount} limit set for this business. Record a shorter video or ask the office to raise the limit.`;
}

/**
 * Photos and documents sent in one request: the direct route's long-standing
 * 20 MB limit (larger photos and PDFs from the upload drop zone go in parts).
 */
export const SINGLE_UPLOAD_MAX_PHOTO_OR_DOCUMENT_BYTES = 20 * MIB;
/** Storage maximum for one single-request (PUT) upload. */
export const SINGLE_UPLOAD_MAX_STORAGE_BYTES = 5 * 1024 * MIB;

export type UploadSizeKind = "image" | "video" | "file";

/**
 * Largest file `/api/uploads/presign` signs a single PUT for (security review
 * 2026-12-14). Photos and documents keep the direct route's 20 MB; a video
 * keeps "any size" up to storage's single-PUT maximum (5 GiB) or the owner's
 * `VIDEO_MAX_UPLOAD_MB`, whichever is lower. Larger videos go in parts.
 */
export function singleUploadLimitBytes(kind: UploadSizeKind, ceiling = videoUploadCeilingBytes()): number {
  if (kind !== "video") return SINGLE_UPLOAD_MAX_PHOTO_OR_DOCUMENT_BYTES;
  return ceiling === null ? SINGLE_UPLOAD_MAX_STORAGE_BYTES : Math.min(ceiling, SINGLE_UPLOAD_MAX_STORAGE_BYTES);
}

/** Bytes of part `partNumber` (1-based) of a `size`-byte file split into `partSize` parts. */
export function multipartPartBytes(size: number, partSize: number, partNumber: number): number {
  return Math.min(partSize, size - (partNumber - 1) * partSize);
}

import imageCompression from "browser-image-compression";
import { downscaleImage, isStampableImage, stampImage, type StampOptions } from "./stamp";

const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/heic"]);
const MAX_SIZE_MB = 0.8;
const MAX_WIDTH_OR_HEIGHT = 2400;

export interface CompressResult {
  blob: Blob;
  originalSize: number;
  finalSize: number;
  durationMs: number;
  skipped: boolean;
}

/** Overrides for one caller; the defaults suit general uploads (2400 px, 0.8 MB). */
export interface ImageSizing {
  maxDimension?: number;
  targetBytes?: number;
}

/**
 * Job-evidence photos chosen from the gallery: the same 1600 px long side that
 * camera evidence is stamped at (lib/uploads/stamp.ts), and about 0.6 MB.
 * Gallery photos used to go up at 2400 px, about twice the bytes of a camera
 * shot, so a bulk upload spent most of its time on the phone's uplink (owner
 * report 2026-12-08: about one photo per second).
 */
export const EVIDENCE_GALLERY_SIZING: Required<ImageSizing> = { maxDimension: 1600, targetBytes: 0.6 * 1024 * 1024 };

export async function compressImage(file: File, sizing: ImageSizing = {}): Promise<CompressResult> {
  const start = typeof performance !== "undefined" ? performance.now() : Date.now();
  const maxDimension = sizing.maxDimension ?? MAX_WIDTH_OR_HEIGHT;
  const targetBytes = sizing.targetBytes ?? MAX_SIZE_MB * 1024 * 1024;
  if (!IMAGE_TYPES.has(file.type)) {
    return { blob: file, originalSize: file.size, finalSize: file.size, durationMs: 0, skipped: true };
  }
  // Skip files already smaller than target
  if (file.size <= targetBytes) {
    return { blob: file, originalSize: file.size, finalSize: file.size, durationMs: 0, skipped: true };
  }
  // ROOT CAUSE of "picking a photo flashes/reloads the page on phones":
  // `browser-image-compression` decodes the image at FULL resolution before
  // shrinking it — a 48–108MP phone photo is 190–430MB of RGBA the moment the
  // picker returns, and Android kills the tab for it. `downscaleImage` decodes
  // AT the target size (createImageBitmap resize), capping peak memory at the
  // ~2400px working bitmap regardless of the source. The library remains only
  // as a fallback for files the scaled decoder refuses (some HEIC paths) —
  // those rarely decode in-canvas at all, so the fallback risk is unchanged.
  try {
    const shrunk = await downscaleImage(file, { maxDimension, targetBytes });
    const end = typeof performance !== "undefined" ? performance.now() : Date.now();
    return {
      blob: shrunk,
      originalSize: file.size,
      finalSize: shrunk.size,
      durationMs: end - start,
      skipped: false,
    };
  } catch {
    // Fall through to the legacy full-decode path below.
  }
  const compressed = await imageCompression(file, {
    maxSizeMB: targetBytes / (1024 * 1024),
    maxWidthOrHeight: maxDimension,
    useWebWorker: true,
    initialQuality: 0.8,
  });
  const end = typeof performance !== "undefined" ? performance.now() : Date.now();
  return {
    blob: compressed,
    originalSize: file.size,
    finalSize: compressed.size,
    durationMs: end - start,
    skipped: false,
  };
}

/**
 * Centralized evidence-upload preprocessing used across the app: stamp (when
 * the file is a stampable image AND a stamp context is supplied) then compress.
 *
 * `evidence` gates the stamp: pass stamp options for job/QA/maintenance photos;
 * omit `stamp` (or set it null) for non-evidence uploads (marketing assets,
 * report logos, avatars) so they are compressed but never stamped. The stamp
 * itself produces a sized JPEG, so when stamping succeeds we skip the second
 * compression pass. Stamping never throws out of here — a failure falls back to
 * the raw-then-compressed file.
 */
export async function prepareUploadFile(
  file: File,
  stamp?: StampOptions | null,
  sizing?: ImageSizing
): Promise<File> {
  if (stamp && isStampableImage(file)) {
    try {
      return await stampImage(file, stamp);
    } catch {
      // Stamp failed — fall through to plain compression below.
    }
  }
  try {
    const result = await compressImage(file, sizing);
    if (result.blob instanceof File) return result.blob;
    return new File([result.blob], file.name, { type: file.type || "image/jpeg", lastModified: Date.now() });
  } catch {
    return file;
  }
}

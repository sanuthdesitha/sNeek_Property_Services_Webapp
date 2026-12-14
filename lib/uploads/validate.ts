/**
 * Upload input validation shared by the presign / direct / multipart routes.
 *
 * - Folder: prevents path traversal / absolute paths / cross-namespace writes.
 *   All real folders in the app are lowercase `a/b-c` style paths, so a strict
 *   charset that forbids `..`, backslashes and leading `/` is safe.
 * - Content type: only images (not SVG), video, and PDF are accepted, so an
 *   attacker can't host active content (HTML/SVG/JS) under a trusted URL.
 */

const FOLDER_RE = /^[a-zA-Z0-9][a-zA-Z0-9/_-]*$/;

/** Returns a safe folder, or null if the value is unsafe (caller should 400). */
export function sanitizeUploadFolder(input: unknown): string | null {
  if (typeof input !== "string") return "uploads";
  const folder = input.trim();
  if (!folder) return "uploads";
  if (folder.includes("..") || folder.includes("\\") || folder.startsWith("/")) return null;
  if (!FOLDER_RE.test(folder)) return null;
  return folder;
}

const BLOCKED_EXTENSIONS = new Set([
  "svg", "html", "htm", "xhtml", "xml", "js", "mjs", "cjs", "css", "php", "sh", "exe", "bat",
]);

const ALLOWED_MEDIA_EXTENSIONS = new Set([
  "jpg", "jpeg", "png", "gif", "webp", "heic", "heif", "bmp", "tiff",
  "mp4", "mov", "m4v", "avi", "mkv", "webm", "3gp", "mpeg", "mpg",
  "pdf",
]);

/** True when the (contentType, filename) pair is an allowed image/video/pdf. */
export function isAllowedUploadContentType(
  contentType: string | undefined | null,
  filename: string | undefined | null
): boolean {
  const ext = (String(filename ?? "").split(".").pop() ?? "").toLowerCase();
  if (BLOCKED_EXTENSIONS.has(ext)) return false;

  const ct = String(contentType ?? "").toLowerCase().split(";")[0].trim();
  if (ct === "image/svg+xml") return false;
  if (ct.startsWith("image/")) return true;
  if (ct.startsWith("video/")) return true;
  if (ct === "application/pdf") return true;
  // Some phone/browser uploads arrive as octet-stream / empty — accept only when
  // the extension is a known media/doc type.
  if ((ct === "application/octet-stream" || ct === "") && ALLOWED_MEDIA_EXTENSIONS.has(ext)) return true;
  return false;
}

/** Match upload endpoint MIME fallback without overriding an explicit incompatible type. */
export function allowedUploadKind(contentType: string | undefined | null, filename: string): "image" | "video" | "file" | null {
  if (!isAllowedUploadContentType(contentType, filename)) return null;
  const type = String(contentType ?? "").toLowerCase().split(";")[0].trim();
  if (type.startsWith("image/")) return "image";
  if (type.startsWith("video/")) return "video";
  if (type === "application/pdf") return "file";
  const extension = filename.split(".").pop()?.toLowerCase();
  if (["jpg", "jpeg", "png", "gif", "webp", "heic", "heif", "bmp", "tiff"].includes(extension ?? "")) return "image";
  if (["mp4", "mov", "m4v", "avi", "mkv", "webm", "3gp", "mpeg", "mpg"].includes(extension ?? "")) return "video";
  return extension === "pdf" ? "file" : null;
}

/**
 * The file extension that goes into a stored key.
 *
 * The key is `<folder>/<uploader id>/<random>.<extension>` and the uploader
 * segment is what later proves who uploaded a file. A raw extension taken from
 * the file name could contain `/`, which let the uploader add segments of
 * their own and so name someone else as the owner (security review
 * 2026-12-14). Only short letters-and-digits extensions are kept.
 */
export function safeUploadExtension(filename: string): string {
  const raw = filename.includes(".") ? filename.split(".").pop() ?? "" : "";
  const extension = raw.toLowerCase();
  return /^[a-z0-9]{1,8}$/.test(extension) ? extension : "bin";
}

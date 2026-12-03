import { isVideoFile } from "./compress-video";
import { uploadMultipart } from "./multipart-client";
import { UploadHttpError } from "./upload-errors";

const VIDEO_TYPES: Record<string, string> = {
  mp4: "video/mp4", mov: "video/quicktime", m4v: "video/x-m4v", webm: "video/webm", avi: "video/x-msvideo",
  mkv: "video/x-matroska", "3gp": "video/3gpp", mpg: "video/mpeg", mpeg: "video/mpeg",
};

function videoContentType(file: File): string {
  if (file.type && file.type.toLowerCase() !== "application/octet-stream") return file.type;
  return VIDEO_TYPES[file.name.split(".").pop()?.toLowerCase() ?? ""] ?? "video/mp4";
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/**
 * Drop-in for `fetch("/api/uploads/direct", { method: "POST", body: form })`
 * (2026-12-03). Photos and documents still go to the direct route unchanged.
 * A video goes to storage in parts instead (any size; it streams through this
 * server only when the bucket refuses browser uploads), because the direct
 * route holds the whole request in server memory. The answer has the same
 * shape: `{ key, url }` on success, `{ error }` with the HTTP status otherwise.
 */
export async function postUploadForm(form: FormData, init: { signal?: AbortSignal } = {}): Promise<Response> {
  const file = form.get("file");
  if (!(file instanceof File) || !isVideoFile(file)) {
    return fetch("/api/uploads/direct", { method: "POST", body: form, signal: init.signal });
  }
  const folder = form.get("folder");
  try {
    const { key, url } = await uploadMultipart(file, file.name, videoContentType(file), undefined, init.signal, typeof folder === "string" && folder ? folder : undefined);
    return jsonResponse({ key, url, compressing: true }, 200);
  } catch (error) {
    if (init.signal?.aborted) throw error;
    const status = error instanceof UploadHttpError ? error.status : 503;
    return jsonResponse({ error: error instanceof Error ? error.message : "The video was not uploaded." }, status);
  }
}

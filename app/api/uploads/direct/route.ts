import { safeUploadExtension } from "@/lib/uploads/validate";
import { NextRequest, NextResponse } from "next/server";
import { uploadFolderAllowedForRole } from "@/lib/uploads/ownership";
import { randomUUID } from "crypto";
import { once } from "events";
import { createReadStream, createWriteStream } from "fs";
import { promises as fs } from "fs";
import { extname, join } from "path";
import { tmpdir } from "os";
import { requireSession } from "@/lib/auth/session";
import { publicUrl, resolveS3 } from "@/lib/s3";
import { enqueueVideoCompression } from "@/lib/media/video-compression-queue";
import { sanitizeUploadFolder, isAllowedUploadContentType } from "@/lib/uploads/validate";
import { SINGLE_UPLOAD_MAX_PHOTO_OR_DOCUMENT_BYTES, videoCeilingMessage, videoUploadCeilingBytes } from "@/lib/uploads/video-limits";
import { uploadRouteErrorResponse } from "@/lib/uploads/route-errors";

export const runtime = "nodejs";
// The request only carries bytes to S3; compression runs in the background
// worker (lib/media/video-compression-queue), never in this process's request.
export const maxDuration = 300;

const MAX_IMAGE_BYTES = SINGLE_UPLOAD_MAX_PHOTO_OR_DOCUMENT_BYTES; // 20MB, shared with /api/uploads/presign
/**
 * Transport bound for videos sent THROUGH this route. `req.formData()` holds
 * the whole body in server memory, so videos larger than this must use the
 * multipart routes (every capture page sends videos that way since
 * 2026-12-03). This is not a limit on video size: multipart has none unless
 * the owner sets VIDEO_MAX_UPLOAD_MB.
 */
const DIRECT_VIDEO_TRANSPORT_MAX_BYTES = 150 * 1024 * 1024;
const VIDEO_EXTENSIONS = new Set([".mp4", ".mov", ".m4v", ".avi", ".mkv", ".webm", ".3gp", ".mpeg", ".mpg"]);

function isVideoUpload(file: File): boolean {
  if (file.type.toLowerCase().startsWith("video/")) return true;
  const ext = extname(file.name ?? "").toLowerCase();
  return VIDEO_EXTENSIONS.has(ext);
}

async function writeUploadedFileToPath(file: File, targetPath: string) {
  const output = createWriteStream(targetPath);
  const reader = file.stream().getReader();
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (!chunk.value || chunk.value.length === 0) continue;
      if (!output.write(Buffer.from(chunk.value))) {
        await once(output, "drain");
      }
    }
  } finally {
    reader.releaseLock();
    output.end();
  }
  await once(output, "finish");
}

export async function POST(req: NextRequest) {
  try {
    const session = await requireSession();
    let form: globalThis.FormData;
    try {
      form = (await req.formData()) as globalThis.FormData;
    } catch {
      // The body stopped arriving (a dropped connection or a proxy cut it).
      return NextResponse.json({ error: "The upload was interrupted before the whole file arrived." }, { status: 408 });
    }

    const file = form.get("file");
    const folder = sanitizeUploadFolder(form.get("folder"));

    if (folder === null) {
      return NextResponse.json({ error: "Invalid upload folder." }, { status: 400 });
    }
    if (!uploadFolderAllowedForRole(folder, session.user.role)) {
      return NextResponse.json({ error: "Your account cannot upload to that folder." }, { status: 403 });
    }
    if (!(file instanceof File)) {
      return NextResponse.json({ error: "Missing file" }, { status: 400 });
    }
    if (!file.size) {
      return NextResponse.json({ error: "Empty file" }, { status: 400 });
    }
    if (!isAllowedUploadContentType(file.type, file.name)) {
      return NextResponse.json({ error: "Unsupported file type." }, { status: 415 });
    }

    const isVideo = isVideoUpload(file);
    if (isVideo) {
      const ceiling = videoUploadCeilingBytes();
      if (ceiling !== null && file.size > ceiling) {
        return NextResponse.json({ error: videoCeilingMessage(ceiling), code: "VIDEO_TOO_LARGE" }, { status: 413 });
      }
      if (file.size > DIRECT_VIDEO_TRANSPORT_MAX_BYTES) {
        return NextResponse.json({ error: "Large videos upload in parts. Reload the page and add the video again.", code: "USE_MULTIPART" }, { status: 413 });
      }
    } else if (file.size > MAX_IMAGE_BYTES) {
      const limitMb = Math.floor(MAX_IMAGE_BYTES / (1024 * 1024));
      return NextResponse.json({ error: `File too large (max ${limitMb}MB)` }, { status: 413 });
    }

    // Settings-first storage, the same bucket the multipart routes and the
    // evidence checks use. This route used the environment-only client, so a
    // deployment whose storage keys are saved in Settings failed every upload
    // that came through here (damage, lost property, maintenance photos…).
    const { client: storage, bucket } = await resolveS3();

    if (isVideo) {
      const tempFolder = join(tmpdir(), `upload-${randomUUID()}`);
      await fs.mkdir(tempFolder, { recursive: true });
      const ext = extname(file.name ?? "") || ".mp4";
      const inputPath = join(tempFolder, `input${ext.toLowerCase()}`);
      try {
        await writeUploadedFileToPath(file, inputPath);
        const inStat = await fs.stat(inputPath);
        // The original goes up and the response goes out immediately; the
        // background worker compresses it later and replaces it at this key.
        const key = `${folder}/${session.user.id}/${randomUUID()}.${ext.replace(/^\./, "")}`;
        await storage
          .putObject({
            Bucket: bucket,
            Key: key,
            Body: createReadStream(inputPath),
            ContentLength: inStat.size,
            ContentType: file.type || "video/mp4",
          })
          .promise();
        await enqueueVideoCompression({ key, bytes: inStat.size, contentType: file.type || "video/mp4", uploadedById: session.user.id });
        return NextResponse.json({
          key,
          url: publicUrl(key),
          // Compression is queued; the URL is final either way.
          compressing: true,
          originalBytes: file.size,
          storedBytes: inStat.size,
        });
      } finally {
        await fs.rm(tempFolder, { recursive: true, force: true }).catch(() => {});
      }
    }

    const extension = safeUploadExtension(file.name);
    const key = `${folder}/${session.user.id}/${randomUUID()}.${extension}`;

    const bytes = await file.arrayBuffer();
    const body = Buffer.from(bytes);

    await storage
      .putObject({
        Bucket: bucket,
        Key: key,
        Body: body,
        ContentType: file.type || "application/octet-stream",
      })
      .promise();

    return NextResponse.json({ key, url: publicUrl(key) });
  } catch (err: unknown) {
    return uploadRouteErrorResponse(err, "direct");
  }
}

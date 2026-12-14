import { safeUploadExtension } from "@/lib/uploads/validate";
import { NextRequest, NextResponse } from "next/server";
import { uploadFolderAllowedForRole } from "@/lib/uploads/ownership";
import { requireSession } from "@/lib/auth/session";
import { presignUploadPartUrl, resolveS3 } from "@/lib/s3";
import { z } from "zod";
import { randomUUID } from "crypto";
import { sanitizeUploadFolder, isAllowedUploadContentType, allowedUploadKind } from "@/lib/uploads/validate";
import {
  MULTIPART_MAX_FILE_BYTES,
  chooseMultipartPartSize,
  multipartPartBytes,
  videoCeilingMessage,
  videoUploadCeilingBytes,
} from "@/lib/uploads/video-limits";
import { uploadRouteErrorResponse } from "@/lib/uploads/route-errors";
import { DECLARED_BYTES_METADATA } from "@/lib/uploads/multipart-scope";

const schema = z.object({
  filename: z.string(),
  contentType: z.string(),
  partsCount: z.number().int().positive().max(10_000),
  /**
   * Whole file size. Required since 2026-12-14 (every page has sent it since
   * 2026-12-03): each part URL is signed for its exact size, so the stored
   * file cannot be larger than declared.
   */
  size: z.number().int().positive().max(MULTIPART_MAX_FILE_BYTES).optional(),
  folder: z.string().optional().default("uploads"),
});

export async function POST(req: NextRequest) {
  try {
    const session = await requireSession();
    const parsed = schema.parse(await req.json());

    // The same two checks /api/uploads/direct and /api/uploads/presign have
    // always applied. This route had neither, so the folder went straight
    // into the S3 key unsanitised — an authenticated caller could write
    // outside their prefix — and any content type was accepted.
    const folder = sanitizeUploadFolder(parsed.folder);
    if (folder === null) {
      return NextResponse.json({ error: "Invalid upload folder." }, { status: 400 });
    }
    if (!uploadFolderAllowedForRole(folder, session.user.role)) {
      return NextResponse.json({ error: "Your account cannot upload to that folder." }, { status: 403 });
    }
    if (!isAllowedUploadContentType(parsed.contentType, parsed.filename)) {
      return NextResponse.json({ error: "Unsupported file type." }, { status: 415 });
    }
    // A page from before 2026-12-03 did not declare the size; without it the
    // parts cannot be signed for their sizes, so it is refused with a reload
    // instruction rather than allocated without a bound.
    if (parsed.size === undefined) {
      return NextResponse.json({ error: "Reload the page and add the file again.", code: "UPLOAD_SIZE_REQUIRED" }, { status: 400 });
    }
    const size = parsed.size;
    // No application limit for videos unless the owner set VIDEO_MAX_UPLOAD_MB.
    // Completion checks the stored size again.
    const ceiling = videoUploadCeilingBytes();
    if (ceiling !== null && size > ceiling && allowedUploadKind(parsed.contentType, parsed.filename) === "video") {
      return NextResponse.json({ error: videoCeilingMessage(ceiling), code: "VIDEO_TOO_LARGE" }, { status: 413 });
    }
    // The parts must be the ones the shared part rule gives for this size
    // (lib/uploads/multipart-client.ts uses the same rule).
    const partSize = chooseMultipartPartSize(size);
    if (parsed.partsCount !== Math.ceil(size / partSize)) {
      return NextResponse.json({ error: "The upload parts do not match the file size. Reload the page and add the file again.", code: "UPLOAD_PARTS_MISMATCH" }, { status: 400 });
    }

    const ext = safeUploadExtension(parsed.filename);
    const key = `${folder}/${session.user.id}/${randomUUID()}.${ext}`;
    const storage = await resolveS3();

    const created = await storage.client
      .createMultipartUpload({
        Bucket: storage.bucket,
        Key: key,
        ContentType: parsed.contentType,
        // Completion compares the stored size with this, which also bounds
        // parts streamed through /api/uploads/part.
        Metadata: { [DECLARED_BYTES_METADATA]: String(size) },
      })
      .promise();
    if (!created.UploadId) throw new Error("S3 did not return UploadId");

    const partUrls: string[] = [];
    for (let partNumber = 1; partNumber <= parsed.partsCount; partNumber++) {
      partUrls.push(await presignUploadPartUrl(storage, {
        key,
        uploadId: created.UploadId,
        partNumber,
        contentLength: multipartPartBytes(size, partSize, partNumber),
      }));
    }

    return NextResponse.json({ uploadId: created.UploadId, key, partUrls });
  } catch (err: unknown) {
    return uploadRouteErrorResponse(err, "presign-multipart");
  }
}

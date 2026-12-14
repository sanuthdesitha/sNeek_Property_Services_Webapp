import { safeUploadExtension } from "@/lib/uploads/validate";
import { NextRequest, NextResponse } from "next/server";
import { uploadFolderAllowedForRole } from "@/lib/uploads/ownership";
import { requireSession } from "@/lib/auth/session";
import { resolveS3 } from "@/lib/s3";
import { z } from "zod";
import { randomUUID } from "crypto";
import { sanitizeUploadFolder, isAllowedUploadContentType, allowedUploadKind } from "@/lib/uploads/validate";
import { MULTIPART_MAX_FILE_BYTES, videoCeilingMessage, videoUploadCeilingBytes } from "@/lib/uploads/video-limits";
import { uploadRouteErrorResponse } from "@/lib/uploads/route-errors";

const schema = z.object({
  filename: z.string(),
  contentType: z.string(),
  partsCount: z.number().int().positive().max(10_000),
  /** Whole file size; sent by current pages so the owner's video ceiling can refuse early. */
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
    // No application limit for videos unless the owner set VIDEO_MAX_UPLOAD_MB.
    // Completion checks the stored size again, so an older page that does not
    // declare a size cannot pass a ceiling either.
    const ceiling = videoUploadCeilingBytes();
    if (ceiling !== null && parsed.size !== undefined && parsed.size > ceiling && allowedUploadKind(parsed.contentType, parsed.filename) === "video") {
      return NextResponse.json({ error: videoCeilingMessage(ceiling), code: "VIDEO_TOO_LARGE" }, { status: 413 });
    }

    const ext = safeUploadExtension(parsed.filename);
    const key = `${folder}/${session.user.id}/${randomUUID()}.${ext}`;
    const { client: s3, bucket: Bucket } = await resolveS3();

    const created = await s3
      .createMultipartUpload({ Bucket, Key: key, ContentType: parsed.contentType })
      .promise();
    if (!created.UploadId) throw new Error("S3 did not return UploadId");

    const partUrls: string[] = [];
    for (let i = 1; i <= parsed.partsCount; i++) {
      const url = await s3.getSignedUrlPromise("uploadPart", {
        Bucket,
        Key: key,
        UploadId: created.UploadId,
        PartNumber: i,
        Expires: 3600,
      });
      partUrls.push(url);
    }

    return NextResponse.json({ uploadId: created.UploadId, key, partUrls });
  } catch (err: unknown) {
    return uploadRouteErrorResponse(err, "presign-multipart");
  }
}

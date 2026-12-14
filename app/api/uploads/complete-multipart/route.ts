import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/auth/session";
import { logger } from "@/lib/logger";
import { checkDeclaredSize, multipartKeyRefusal } from "@/lib/uploads/multipart-scope";
import { resolveS3, publicUrl } from "@/lib/s3";
import { z } from "zod";
import { UploadRequestRefused, uploadRouteErrorResponse } from "@/lib/uploads/route-errors";
import { allowedUploadKind } from "@/lib/uploads/validate";
import { videoCeilingMessage, videoUploadCeilingBytes } from "@/lib/uploads/video-limits";
import { enqueueVideoCompression } from "@/lib/media/video-compression-queue";

const schema = z.object({
  uploadId: z.string(),
  key: z.string(),
  parts: z.array(z.object({ PartNumber: z.number().int(), ETag: z.string() })),
});

export async function POST(req: NextRequest) {
  try {
    const session = await requireSession();
    const parsed = schema.parse(await req.json());
    // Same scope as the allocation: layout, uploader and the caller's current
    // folder rights (security review 2026-12-14).
    const refusal = multipartKeyRefusal(parsed.key, session.user);
    if (refusal) return refusal;
    const { client: s3, bucket: Bucket } = await resolveS3();
    try {
      await s3
        .completeMultipartUpload({
          Bucket,
          Key: parsed.key,
          UploadId: parsed.uploadId,
          MultipartUpload: { Parts: parsed.parts },
        })
        .promise();
    } catch (error: any) {
      // These describe the request, not a passing outage: the client checks
      // storage for the finished object (a lost earlier answer) instead.
      if (["NoSuchUpload", "InvalidPart", "InvalidPartOrder", "EntityTooSmall"].includes(error?.code)) {
        throw new UploadRequestRefused("Storage could not finish this upload. Retry the saved upload to check it.");
      }
      throw error;
    }

    // One HEAD serves both checks below. The upload itself has completed, so
    // a failed HEAD must not turn it into an error the phone retries; the
    // compression worker reads the size again for videos.
    const keyKind = allowedUploadKind(null, parsed.key);
    const head = await s3.headObject({ Bucket, Key: parsed.key }).promise().catch((error: unknown) => {
      logger.warn({ err: error, key: parsed.key }, "Completed upload could not be measured; size checks skipped");
      return null;
    });

    // The stored file may not be larger than the size declared at allocation
    // (security review 2026-12-14). Parts sent straight to storage are signed
    // for their sizes; parts streamed through /api/uploads/part are bounded
    // here. Allocations from before that date carry no declaration.
    const declared = checkDeclaredSize(head?.Metadata, head?.ContentLength);
    if (declared.state === "EXCEEDED") {
      await s3.deleteObject({ Bucket, Key: parsed.key }).promise().catch(() => undefined);
      return NextResponse.json({ error: "The uploaded file is larger than the size it was started with. Add the file again.", code: "UPLOAD_SIZE_EXCEEDED" }, { status: 413 });
    }

    // Videos are queued for background compression (never inside this
    // request). The owner's optional ceiling is checked against the stored
    // size, so a page that did not declare its size cannot pass it either.
    const isVideo = keyKind === "video" || (keyKind === null && head !== null && allowedUploadKind(head.ContentType ?? null, parsed.key) === "video");
    if (isVideo) {
      const bytes = Number(head?.ContentLength ?? 0);
      const ceiling = videoUploadCeilingBytes();
      if (ceiling !== null && bytes > ceiling) {
        await s3.deleteObject({ Bucket, Key: parsed.key }).promise().catch(() => undefined);
        return NextResponse.json({ error: videoCeilingMessage(ceiling), code: "VIDEO_TOO_LARGE" }, { status: 413 });
      }
      await enqueueVideoCompression({ key: parsed.key, bytes, contentType: head?.ContentType ?? null, uploadedById: session.user.id });
    }

    return NextResponse.json({ url: publicUrl(parsed.key), key: parsed.key });
  } catch (err: unknown) {
    return uploadRouteErrorResponse(err, "complete-multipart");
  }
}

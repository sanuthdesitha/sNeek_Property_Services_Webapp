import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/auth/session";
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
    if (parsed.key.split("/").at(-2) !== session.user.id) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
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

    // Videos are queued for background compression (never inside this
    // request). The owner's optional ceiling is checked against the stored
    // size, so a page that did not declare its size cannot pass it either.
    const keyKind = allowedUploadKind(null, parsed.key);
    // The upload itself has completed; a failed size check must not turn it
    // into an error the phone retries. The worker reads the size again.
    const head = keyKind === "video" || keyKind === null
      ? await s3.headObject({ Bucket, Key: parsed.key }).promise().catch(() => (keyKind === "video" ? { ContentLength: undefined, ContentType: undefined } : null))
      : null;
    if (head && (keyKind === "video" || allowedUploadKind(head.ContentType ?? null, parsed.key) === "video")) {
      const bytes = Number(head.ContentLength ?? 0);
      const ceiling = videoUploadCeilingBytes();
      if (ceiling !== null && bytes > ceiling) {
        await s3.deleteObject({ Bucket, Key: parsed.key }).promise().catch(() => undefined);
        return NextResponse.json({ error: videoCeilingMessage(ceiling), code: "VIDEO_TOO_LARGE" }, { status: 413 });
      }
      await enqueueVideoCompression({ key: parsed.key, bytes, contentType: head.ContentType ?? null, uploadedById: session.user.id });
    }

    return NextResponse.json({ url: publicUrl(parsed.key), key: parsed.key });
  } catch (err: unknown) {
    return uploadRouteErrorResponse(err, "complete-multipart");
  }
}

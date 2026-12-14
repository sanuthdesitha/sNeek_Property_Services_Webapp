import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/auth/session";
import { presignUploadPartUrl, resolveS3, publicUrl } from "@/lib/s3";
import { allowedUploadKind, isAllowedUploadContentType } from "@/lib/uploads/validate";
import { DECLARED_BYTES_METADATA, checkDeclaredSize, multipartKeyRefusal } from "@/lib/uploads/multipart-scope";
import { MULTIPART_MAX_PART_BYTES, MULTIPART_MIN_PART_BYTES, multipartPartBytes, videoCeilingMessage, videoUploadCeilingBytes } from "@/lib/uploads/video-limits";
import { UploadRequestRefused, uploadRouteErrorResponse } from "@/lib/uploads/route-errors";
import { wasCompressedFrom } from "@/lib/media/video-compression-queue";

const schema = z.object({
  key: z.string().min(1).max(1000), uploadId: z.string().min(1),
  size: z.number().int().positive().max(5 * 1024 ** 4),
  partSize: z.number().int().min(MULTIPART_MIN_PART_BYTES).max(MULTIPART_MAX_PART_BYTES),
  contentType: z.string(),
});

/** Inspect one owned allocation; never infer success from a network failure. */
export async function POST(req: NextRequest) {
  try {
    const session = await requireSession();
    const data = schema.parse(await req.json());
    // The whole key must be one the allocation step could have made for this
    // caller: layout, uploader, folder characters and the folder rights of
    // the caller's current role (shared with part / complete / abort).
    const refusal = multipartKeyRefusal(data.key, session.user);
    if (refusal) return refusal;
    const count = Math.ceil(data.size / data.partSize);
    if (count > 10_000 || !isAllowedUploadContentType(data.contentType, data.key)) {
      return NextResponse.json({ error: "Invalid upload file." }, { status: 400 });
    }
    // The owner's optional video ceiling applies to a resumed upload too.
    const ceiling = videoUploadCeilingBytes();
    if (ceiling !== null && data.size > ceiling && allowedUploadKind(data.contentType, data.key) === "video") {
      return NextResponse.json({ error: videoCeilingMessage(ceiling), code: "VIDEO_TOO_LARGE" }, { status: 413 });
    }
    const storage = await resolveS3();
    const { client, bucket: Bucket } = storage;
    const Key = data.key;
    const completedObject = async () => {
      try {
        const head = await client.headObject({ Bucket, Key }).promise();
        if (checkDeclaredSize(head.Metadata, head.ContentLength).state === "EXCEEDED") {
          throw new UploadRequestRefused("Stored file is larger than the size it was started with. Keep the original for review.");
        }
        // The background worker may already have replaced this upload with its
        // compressed copy (same key, smaller): that is the same, finished upload.
        if (head.ContentLength !== data.size && !(await wasCompressedFrom(Key, data.size))) {
          throw new UploadRequestRefused("Stored file size differs from the retained video. Keep the original for review.");
        }
        return { completed: true, key: Key, url: publicUrl(Key) };
      } catch (error: any) {
        if (error.code === "NotFound" || error.code === "NoSuchKey" || error.statusCode === 404) return null;
        throw error;
      }
    };
    const existing = await completedObject();
    if (existing) return NextResponse.json(existing);
    let uploadId = data.uploadId;
    const uploadedParts: { PartNumber: number; ETag: string; Size: number }[] = [];
    try {
      let marker: number | undefined;
      do {
        const page = await client.listParts({ Bucket, Key, UploadId: uploadId, PartNumberMarker: marker }).promise();
        for (const part of page.Parts ?? []) {
          const number = part.PartNumber ?? 0;
          const expectedSize = Math.min(data.partSize, data.size - (number - 1) * data.partSize);
          if (number < 1 || number > count || !part.ETag || part.Size !== expectedSize) throw new UploadRequestRefused("Retained video does not match its uploaded parts. Keep the original for review.");
          uploadedParts.push({ PartNumber: number, ETag: part.ETag, Size: part.Size });
        }
        if (!page.IsTruncated) break;
        if (!page.NextPartNumberMarker || page.NextPartNumberMarker === marker) throw new Error("Storage returned an invalid parts page.");
        marker = page.NextPartNumberMarker;
      } while (true);
    } catch (error: any) {
      if (error.code !== "NoSuchUpload") throw error;
      // Completion may have succeeded just before ListParts. Check again before
      // replacing an expired/previously aborted allocation at the SAME key.
      const completed = await completedObject();
      if (completed) return NextResponse.json(completed);
      uploadedParts.length = 0;
      const created = await client.createMultipartUpload({
        Bucket, Key, ContentType: data.contentType,
        Metadata: { [DECLARED_BYTES_METADATA]: String(data.size) },
      }).promise();
      if (!created.UploadId) throw new Error("Storage did not allocate the resumed upload.");
      uploadId = created.UploadId;
    }
    const partUrls: string[] = [];
    for (let number = 1; number <= count; number++) {
      // Each URL is signed for its part's exact size (security review 2026-12-14).
      partUrls.push(await presignUploadPartUrl(storage, {
        key: Key, uploadId, partNumber: number,
        contentLength: multipartPartBytes(data.size, data.partSize, number),
      }));
    }
    return NextResponse.json({ key: Key, uploadId, partUrls, uploadedParts });
  } catch (error: unknown) {
    return uploadRouteErrorResponse(error, "resume-multipart");
  }
}

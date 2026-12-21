import { NextRequest, NextResponse } from "next/server";
import { Readable, Transform } from "node:stream";
import { z } from "zod";
import { requireSession } from "@/lib/auth/session";
import { resolveS3 } from "@/lib/s3";
import { multipartKeyRefusal } from "@/lib/uploads/multipart-scope";
import { MULTIPART_MAX_PART_BYTES } from "@/lib/uploads/video-limits";
import { uploadRouteErrorResponse } from "@/lib/uploads/route-errors";

export const runtime = "nodejs";
export const maxDuration = 300;
const schema = z.object({
  key: z.string().min(1), uploadId: z.string().min(1),
  partNumber: z.coerce.number().int().min(1).max(10_000),
  size: z.coerce.number().int().min(1).max(MULTIPART_MAX_PART_BYTES),
});

/** Bounded streaming fallback for buckets that cannot accept browser CORS PUTs. */
export async function PUT(req: NextRequest) {
  try {
    const session = await requireSession();
    const data = schema.parse({
      key: req.nextUrl.searchParams.get("key"),
      uploadId: req.nextUrl.searchParams.get("uploadId"),
      partNumber: req.nextUrl.searchParams.get("partNumber"),
      size: req.headers.get("x-upload-size"),
    });
    // The whole key must be one the allocation step made for this caller,
    // in a folder their current role may write to (not just the uploader
    // segment). Storage ties the upload id to the key.
    const refusal = multipartKeyRefusal(data.key, session.user);
    if (refusal) return refusal;
    if (!req.body) return NextResponse.json({ error: "Missing upload part" }, { status: 400 });
    const { client, bucket } = await resolveS3();
    let received = 0;
    const bounded = new Transform({
      transform(chunk, _encoding, callback) {
        received += chunk.length;
        callback(received > data.size ? new Error("Upload part exceeds declared size") : null, chunk);
      },
      flush(callback) {
        callback(received === data.size ? null : new Error("Incomplete upload part"));
      },
    });
    const source = Readable.fromWeb(req.body as any);
    source.on("error", (error) => bounded.destroy(error));
    const upload = client.uploadPart({
      Bucket: bucket, Key: data.key, UploadId: data.uploadId,
      PartNumber: data.partNumber, ContentLength: data.size, Body: source.pipe(bounded),
    });
    const abort = () => { upload.abort(); source.destroy(); bounded.destroy(); };
    req.signal.addEventListener("abort", abort, { once: true });
    try {
      req.signal.throwIfAborted();
      const result = await upload.promise();
      if (!result.ETag) throw new Error("Storage did not confirm the uploaded part");
      return NextResponse.json({ etag: result.ETag });
    } finally {
      req.signal.removeEventListener("abort", abort);
      source.destroy();
      bounded.destroy();
    }
  } catch (error: any) {
    if (error?.message === "UNAUTHORIZED") return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (error instanceof z.ZodError || /declared size|Incomplete upload part/.test(error?.message ?? "")) {
      return NextResponse.json({ error: error.message ?? "Upload part failed" }, { status: 400 });
    }
    // Refused keys, a missing bucket or a full disk say so and are not retried
    // (2026-12-21); anything else is a passing outage (503).
    return uploadRouteErrorResponse(error, "part");
  }
}

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/auth/session";
import { multipartKeyRefusal } from "@/lib/uploads/multipart-scope";
import { resolveS3 } from "@/lib/s3";
import { uploadRouteErrorResponse } from "@/lib/uploads/route-errors";

const schema = z.object({ key: z.string().min(1), uploadId: z.string().min(1) });

export async function POST(req: NextRequest) {
  try {
    const session = await requireSession();
    const { key, uploadId } = schema.parse(await req.json());
    // Same scope as the allocation: layout, uploader and the caller's current
    // folder rights (security review 2026-12-14).
    const refusal = multipartKeyRefusal(key, session.user);
    if (refusal) return refusal;
    const { client, bucket } = await resolveS3();
    await client.abortMultipartUpload({ Bucket: bucket, Key: key, UploadId: uploadId }).promise();
    return NextResponse.json({ ok: true });
  } catch (error: unknown) {
    return uploadRouteErrorResponse(error, "abort-multipart");
  }
}

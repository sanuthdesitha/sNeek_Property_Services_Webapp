import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/auth/session";
import { resolveS3, publicUrl } from "@/lib/s3";
import { z } from "zod";
import { UploadRequestRefused, uploadRouteErrorResponse } from "@/lib/uploads/route-errors";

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

    return NextResponse.json({ url: publicUrl(parsed.key), key: parsed.key });
  } catch (err: unknown) {
    return uploadRouteErrorResponse(err, "complete-multipart");
  }
}

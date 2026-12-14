import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { randomUUID } from "crypto";
import { uploadFolderAllowedForRole } from "@/lib/uploads/ownership";
import { requireSession } from "@/lib/auth/session";
import { getPresignedUploadUrl } from "@/lib/s3";
import { allowedUploadKind, safeUploadExtension, sanitizeUploadFolder } from "@/lib/uploads/validate";
import { singleUploadLimitBytes, videoCeilingMessage, videoUploadCeilingBytes } from "@/lib/uploads/video-limits";
import { uploadRouteErrorResponse } from "@/lib/uploads/route-errors";

const MIB = 1024 * 1024;

const schema = z.object({
  filename: z.string(),
  contentType: z.string(),
  /**
   * Exact size of the file in bytes. Required since 2026-12-14: the signed URL
   * covers this size, so storage refuses any other body (no page in this app
   * calls this route; pages upload through /api/uploads/direct or in parts).
   */
  size: z.number().int().positive(),
  folder: z.string().optional().default("uploads"),
});

export async function POST(req: NextRequest) {
  try {
    const session = await requireSession();
    const body = schema.parse(await req.json());

    const folder = sanitizeUploadFolder(body.folder);
    if (folder === null) {
      return NextResponse.json({ error: "Invalid upload folder." }, { status: 400 });
    }
    if (!uploadFolderAllowedForRole(folder, session.user.role)) {
      return NextResponse.json({ error: "Your account cannot upload to that folder." }, { status: 403 });
    }
    const kind = allowedUploadKind(body.contentType, body.filename);
    if (kind === null) {
      return NextResponse.json({ error: "Unsupported file type." }, { status: 400 });
    }

    const ceiling = videoUploadCeilingBytes();
    const limit = singleUploadLimitBytes(kind, ceiling);
    if (body.size > limit) {
      if (kind === "video" && ceiling !== null && body.size > ceiling) {
        return NextResponse.json({ error: videoCeilingMessage(ceiling), code: "VIDEO_TOO_LARGE" }, { status: 413 });
      }
      if (kind === "video") {
        return NextResponse.json({ error: "Large videos upload in parts. Reload the page and add the video again.", code: "USE_MULTIPART" }, { status: 413 });
      }
      return NextResponse.json({ error: `File too large (max ${Math.floor(limit / MIB)}MB)` }, { status: 413 });
    }

    const ext = safeUploadExtension(body.filename);
    const key = `${folder}/${session.user.id}/${randomUUID()}.${ext}`;

    const uploadUrl = await getPresignedUploadUrl(key, body.contentType, body.size);

    return NextResponse.json({ uploadUrl, key, contentLength: body.size });
  } catch (err: unknown) {
    return uploadRouteErrorResponse(err, "presign");
  }
}

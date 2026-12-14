import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { extname } from "path";
import { publicUrl, s3 } from "@/lib/s3";
import { rateLimit, getClientIp } from "@/lib/security/rate-limit";

const MAX_BYTES = 12 * 1024 * 1024;
/**
 * The stored type comes from the checked file extension, never from the
 * browser. The uploader is anonymous, so a file named `x.jpg` declared as
 * `text/html` would otherwise be served as a live web page from the company's
 * storage address (security review 2026-12-14).
 */
const CONTENT_TYPE_BY_EXTENSION: Record<string, string> = {
  ".pdf": "application/pdf",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
};
const ALLOWED_EXTENSIONS = new Set(Object.keys(CONTENT_TYPE_BY_EXTENSION));

export async function POST(req: NextRequest) {
  try {
    const ip = getClientIp(req);
    const { ok } = rateLimit(`uploads:${ip}`, { limit: 10, windowMs: 10 * 60 * 1000 });
    if (!ok) {
      return NextResponse.json({ error: "Too many requests. Please try again shortly." }, { status: 429 });
    }

    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) {
      return NextResponse.json({ error: "Missing file." }, { status: 400 });
    }
    if (!file.size || file.size > MAX_BYTES) {
      return NextResponse.json({ error: "File must be under 12MB." }, { status: 400 });
    }
    const ext = extname(file.name || "").toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      return NextResponse.json({ error: "Only PDF, DOC, DOCX, JPG, and PNG files are allowed." }, { status: 400 });
    }

    const key = `public/hiring/${randomUUID()}${ext}`;
    const bytes = Buffer.from(await file.arrayBuffer());
    await s3
      .putObject({
        Bucket: process.env.S3_BUCKET_NAME!,
        Key: key,
        Body: bytes,
        ContentType: CONTENT_TYPE_BY_EXTENSION[ext],
        ContentDisposition: "attachment",
      })
      .promise();

    return NextResponse.json({ ok: true, key, url: publicUrl(key), fileName: file.name, mimeType: CONTENT_TYPE_BY_EXTENSION[ext] });
  } catch {
    return NextResponse.json({ error: "Upload failed." }, { status: 400 });
  }
}


// @vitest-environment node
import { createHash, createHmac } from "node:crypto";
import S3 from "aws-sdk/clients/s3";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: { appSetting: { findUnique: vi.fn().mockResolvedValue(null) } } }));

import { presignUploadPartUrl, presignWithContentLength } from "@/lib/s3";

const SECRET = "test-secret";
const client = new S3({
  endpoint: "https://storage.example.test",
  accessKeyId: "test-key",
  secretAccessKey: SECRET,
  region: "auto",
  signatureVersion: "v4",
  s3ForcePathStyle: true,
});

function hmac(key: Buffer | string, value: string): Buffer {
  return createHmac("sha256", key).update(value).digest();
}

/** Independent SigV4 check of a presigned URL for the given request headers. */
function signatureMatches(url: string, method: string, headers: Record<string, string>): boolean {
  const parsed = new URL(url);
  const query = new URLSearchParams(parsed.search);
  const signature = query.get("X-Amz-Signature");
  query.delete("X-Amz-Signature");
  const signedHeaders = (query.get("X-Amz-SignedHeaders") ?? "").split(";");
  const all: Record<string, string> = { host: parsed.host, ...headers };
  const canonicalHeaders = signedHeaders.map((name) => `${name}:${all[name]}\n`).join("");
  const canonicalQuery = Array.from(query.entries())
    .map(([key, value]) => [encodeURIComponent(key), encodeURIComponent(value)])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join("&");
  const canonicalRequest = [method, parsed.pathname, canonicalQuery, canonicalHeaders, signedHeaders.join(";"), "UNSIGNED-PAYLOAD"].join("\n");
  const date = query.get("X-Amz-Date") ?? "";
  const scope = (query.get("X-Amz-Credential") ?? "").split("/").slice(1).join("/");
  const toSign = ["AWS4-HMAC-SHA256", date, scope, createHash("sha256").update(canonicalRequest).digest("hex")].join("\n");
  const [day, region, service] = scope.split("/");
  const key = hmac(hmac(hmac(hmac(`AWS4${SECRET}`, day), region), service), "aws4_request");
  return createHmac("sha256", key).update(toSign).digest("hex") === signature;
}

describe("presigned upload size bound", () => {
  it("signs the Content-Length header so storage refuses any other body size", async () => {
    const url = await presignWithContentLength(client, "putObject", { Bucket: "bucket", Key: "uploads/u1/a.jpg", ContentType: "image/jpeg" }, 1234, 300);
    const query = new URL(url).searchParams;
    expect(query.get("X-Amz-SignedHeaders")).toBe("content-length;host");
    expect(signatureMatches(url, "PUT", { "content-length": "1234" })).toBe(true);
    expect(signatureMatches(url, "PUT", { "content-length": "1235" })).toBe(false);
    expect(signatureMatches(url, "PUT", { "content-length": "999999999" })).toBe(false);
  });

  it("signs multipart part URLs for the host only, so any browser body size is accepted by storage", async () => {
    // 2026-12-17: part URLs signed Content-Length and form photo/video uploads
    // to R2 failed. Completion bounds the size against the declaration instead.
    const url = await presignUploadPartUrl({ client, bucket: "bucket" }, { key: "uploads/u1/a.mp4", uploadId: "up", partNumber: 3 });
    const query = new URL(url).searchParams;
    expect(query.get("partNumber")).toBe("3");
    expect(query.get("uploadId")).toBe("up");
    expect(query.get("X-Amz-Expires")).toBe("3600");
    expect(query.get("X-Amz-SignedHeaders")).toBe("host");
    expect(signatureMatches(url, "PUT", {})).toBe(true);
  });

  it("does not change how the shared client signs other requests", async () => {
    await presignWithContentLength(client, "putObject", { Bucket: "bucket", Key: "uploads/u1/a.jpg" }, 10, 60);
    const plain = await client.getSignedUrlPromise("getObject", { Bucket: "bucket", Key: "uploads/u1/a.jpg", Expires: 60 });
    expect(new URL(plain).searchParams.get("X-Amz-SignedHeaders")).toBe("host");
  });

  it("refuses a size that is not a whole, non-negative number", async () => {
    await expect(presignWithContentLength(client, "putObject", { Bucket: "bucket", Key: "k/u/a.jpg" }, 1.5, 60)).rejects.toThrow(/whole/);
    await expect(presignWithContentLength(client, "putObject", { Bucket: "bucket", Key: "k/u/a.jpg" }, -1, 60)).rejects.toThrow(/whole/);
  });
});

import S3 from "aws-sdk/clients/s3";
import { readIntegrationStrings } from "@/lib/integrations/credentials-store";

// Env-built client kept for backward compatibility with modules that import the
// raw `s3` client directly (reports, multipart upload routes, etc.).
const s3 = new S3({
  endpoint: process.env.S3_ENDPOINT,
  accessKeyId: process.env.AWS_ACCESS_KEY_ID,
  secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
  region: process.env.S3_REGION ?? "auto",
  signatureVersion: "v4",
});

const BUCKET = process.env.S3_BUCKET_NAME!;

/**
 * Settings-first storage config: prefer S3/R2 credentials saved in the
 * integrations Settings UI (AppSetting "integrationCredentials"), falling back
 * to environment variables when a field is empty. Cached briefly to avoid a DB
 * hit on every presign. A pure no-op when storage is configured via env only.
 */
export type ResolvedS3 = { client: S3; bucket: string };
let s3Cache: { value: ResolvedS3; at: number } | null = null;
const S3_CACHE_TTL_MS = 60_000;

export async function resolveS3(): Promise<ResolvedS3> {
  const now = Date.now();
  if (s3Cache && now - s3Cache.at < S3_CACHE_TTL_MS) return s3Cache.value;

  let creds: Record<string, string> = {};
  try {
    creds = await readIntegrationStrings();
  } catch {
    creds = {};
  }

  const bucket = creds.s3BucketName || process.env.S3_BUCKET_NAME || "";
  const hasDbCreds = !!(creds.awsAccessKeyId && creds.awsSecretAccessKey);
  // If no DB credentials are set, reuse the env-built client as-is.
  const client = hasDbCreds
    ? new S3({
        endpoint: creds.s3Endpoint || process.env.S3_ENDPOINT,
        accessKeyId: creds.awsAccessKeyId || process.env.AWS_ACCESS_KEY_ID,
        secretAccessKey: creds.awsSecretAccessKey || process.env.AWS_SECRET_ACCESS_KEY,
        region: creds.s3Region || process.env.S3_REGION || "auto",
        signatureVersion: "v4",
      })
    : s3;

  const value: ResolvedS3 = { client, bucket };
  s3Cache = { value, at: now };
  return value;
}

type SignerClass = ReturnType<SignerHost["getSignerClass"]>;
// A mixin base must take `any[]` constructor arguments (TypeScript rule).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type SignerConstructor = new (...args: any[]) => { isSignableHeader(key: string): boolean };
type SignerHost = { getSignerClass: () => SignerConstructor };
type PresignableRequest = { presign: (expires: number, callback: (error: Error | null, url: string) => void) => void };

/**
 * A presigned URL whose signature covers the `Content-Length` header, so the
 * storage service refuses a body of any other size (security review
 * 2026-12-14: presigned uploads had no size bound).
 *
 * aws-sdk v2 never signs Content-Length and refuses `ContentLength` in a
 * presigned request. A dedicated client is used for this one request: its
 * default signer still passes the presign builder's check, and only after
 * the request is built does it switch to a signer that also signs the
 * Content-Length header. Nothing shared with other requests is changed.
 */
export function presignWithContentLength(
  client: S3,
  operation: "putObject" | "uploadPart",
  params: Record<string, unknown>,
  contentLength: number,
  expiresSeconds: number,
): Promise<string> {
  if (!Number.isSafeInteger(contentLength) || contentLength < 0) {
    return Promise.reject(new Error("A signed upload needs a whole, non-negative size."));
  }
  const signingClient = new S3(client.config);
  const host = signingClient as unknown as SignerHost;
  const DefaultSigner: SignerClass = host.getSignerClass();
  class ContentLengthSigner extends DefaultSigner {
    isSignableHeader(key: string): boolean {
      if (key.toLowerCase() === "content-length") return true;
      return super.isSignableHeader(key);
    }
  }
  const request = signingClient.makeRequest(operation, params);
  request.on("afterBuild", () => {
    request.httpRequest.headers["Content-Length"] = String(contentLength);
    host.getSignerClass = () => ContentLengthSigner;
  });
  // `presign` exists on every aws-sdk v2 request but is missing from its typings.
  const presignable = request as unknown as PresignableRequest;
  return new Promise((resolve, reject) => {
    presignable.presign(expiresSeconds, (error, url) => {
      if (error) reject(error);
      else resolve(url);
    });
  });
}

/**
 * Presigned PUT URL for a browser upload of exactly `contentLength` bytes.
 * The caller checks the size against its limit; storage enforces the size.
 */
export async function getPresignedUploadUrl(
  key: string,
  contentType: string,
  contentLength: number,
  expiresIn = 300
): Promise<string> {
  const { client, bucket } = await resolveS3();
  return presignWithContentLength(
    client,
    "putObject",
    { Bucket: bucket, Key: key, ContentType: contentType },
    contentLength,
    expiresIn,
  );
}

export type UploadPartUrlInput = {
  key: string;
  uploadId: string;
  partNumber: number;
  expiresSeconds?: number;
};

/**
 * Presigned URL for one multipart part, signing only the host (2026-12-17).
 *
 * Part URLs briefly signed the part's Content-Length as well (security review
 * 2026-12-14). Cloudflare R2 does not document that header as signable, and
 * every form photo and video goes through multipart, so those uploads stopped
 * while single uploads (laundry photos) kept working. The size stays bounded
 * without it: the allocation records the declared total size, the proxy route
 * refuses a part larger than it says, and completion deletes any stored object
 * larger than the declaration (`checkDeclaredSize`).
 */
export function presignUploadPartUrl(storage: ResolvedS3, input: UploadPartUrlInput): Promise<string> {
  return storage.client.getSignedUrlPromise("uploadPart", {
    Bucket: storage.bucket,
    Key: input.key,
    UploadId: input.uploadId,
    PartNumber: input.partNumber,
    Expires: input.expiresSeconds ?? 3600,
  });
}

/** Generate a presigned GET URL for temporary access. */
export async function getPresignedDownloadUrl(
  key: string,
  expiresIn = 3600
): Promise<string> {
  const { client, bucket } = await resolveS3();
  return client.getSignedUrlPromise("getObject", {
    Bucket: bucket,
    Key: key,
    Expires: expiresIn,
  });
}

/** Public URL (only for public buckets / CDN prefix). */
export function publicUrl(key: string): string {
  const base = (process.env.S3_PUBLIC_BASE_URL ?? "").replace(/\/+$/, "");
  const encodedKey = String(key)
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return `${base}/${encodedKey}`;
}

/** Delete an object from S3. */
export async function deleteObject(key: string): Promise<void> {
  await s3.deleteObject({ Bucket: BUCKET, Key: key }).promise();
}

export { s3 };

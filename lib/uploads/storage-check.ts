import { randomUUID } from "crypto";
import { db } from "@/lib/db";
import { INTEGRATION_CREDENTIALS_KEY, openIntegrationSecret } from "@/lib/integrations/credentials-store";
import { resolveS3 } from "@/lib/s3";
import { classifyUploadServerFailure, type UploadServerFailureCode } from "./server-failure";

/**
 * Administrator storage self-test (2026-12-21). Writes, reads back and deletes
 * one tiny object with the same client the upload routes use, and names the
 * step that failed and why, so "uploads fail everywhere" becomes "storage
 * refused the keys" or "the bucket does not exist".
 */

export type StorageCredentialSource = "settings" | "environment" | "none";

export type StorageCheckStep = "configuration" | "write" | "read" | "delete";

export type StorageCheckResult = {
  ok: boolean;
  ms: number;
  source: StorageCredentialSource;
  /** Keys saved in Settings exist but cannot be decrypted, so environment keys are used instead. */
  storedKeysUnreadable: boolean;
  bucket: string | null;
  endpointHost: string | null;
  failedStep: StorageCheckStep | null;
  failure: { code: UploadServerFailureCode; detail: string; providerCode: string | null } | null;
};

type StoredCredentials = Record<string, unknown> | null;

async function readStoredCredentials(): Promise<StoredCredentials> {
  const row = await db.appSetting.findUnique({ where: { key: INTEGRATION_CREDENTIALS_KEY }, select: { value: true } });
  const value = row?.value;
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function hostOf(endpoint: string): string | null {
  if (!endpoint) return null;
  try {
    return new URL(endpoint.includes("://") ? endpoint : `https://${endpoint}`).host;
  } catch {
    return null;
  }
}

export type StorageCredentialFacts = {
  source: StorageCredentialSource;
  storedKeysUnreadable: boolean;
  bucket: string | null;
  endpointHost: string | null;
};

/** Which keys the upload routes will use, mirroring resolveS3's settings-first rule. */
export function describeStorageCredentials(stored: StoredCredentials, env: NodeJS.ProcessEnv = process.env): StorageCredentialFacts {
  const storedAccess = text(stored?.awsAccessKeyId);
  const storedSecret = text(stored?.awsSecretAccessKey);
  const openedAccess = storedAccess ? openIntegrationSecret("awsAccessKeyId", storedAccess) : "";
  const openedSecret = storedSecret ? openIntegrationSecret("awsSecretAccessKey", storedSecret) : "";
  const storedUsable = Boolean(openedAccess && openedSecret);
  const storedKeysUnreadable = Boolean(storedAccess && storedSecret) && !storedUsable;
  const envUsable = Boolean(text(env.AWS_ACCESS_KEY_ID) && text(env.AWS_SECRET_ACCESS_KEY));
  const source: StorageCredentialSource = storedUsable ? "settings" : envUsable ? "environment" : "none";
  const bucket = text(stored?.s3BucketName) || text(env.S3_BUCKET_NAME) || null;
  const endpoint = (storedUsable ? text(stored?.s3Endpoint) : "") || text(env.S3_ENDPOINT);
  return { source, storedKeysUnreadable, bucket, endpointHost: hostOf(endpoint) };
}

function providerCodeOf(error: unknown): string | null {
  if (!error || typeof error !== "object") return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && code ? code : null;
}

export async function runStorageCheck(): Promise<StorageCheckResult> {
  const startedAt = Date.now();
  let facts: StorageCredentialFacts = { source: "none", storedKeysUnreadable: false, bucket: null, endpointHost: null };
  const finish = (failedStep: StorageCheckStep | null, error?: unknown): StorageCheckResult => {
    const failure = failedStep ? classifyUploadServerFailure(error) : null;
    return {
      ok: failedStep === null,
      ms: Date.now() - startedAt,
      ...facts,
      failedStep,
      failure: failure ? { code: failure.code, detail: failure.officeDetail, providerCode: providerCodeOf(error) } : null,
    };
  };

  try {
    facts = describeStorageCredentials(await readStoredCredentials());
  } catch (error) {
    return finish("configuration", error);
  }
  if (facts.source === "none" || !facts.bucket) {
    return finish("configuration", Object.assign(new Error("Missing credentials in config"), { code: "ConfigError" }));
  }

  const storage = await resolveS3();
  const key = `diagnostics/storage-check/${randomUUID()}.txt`;
  const body = `sNeek storage check ${new Date().toISOString()}`;
  try {
    await storage.client.putObject({ Bucket: storage.bucket, Key: key, Body: body, ContentType: "text/plain" }).promise();
  } catch (error) {
    return finish("write", error);
  }
  try {
    const read = await storage.client.getObject({ Bucket: storage.bucket, Key: key }).promise();
    if (String(read.Body ?? "") !== body) throw new Error("Storage returned different bytes than were written.");
  } catch (error) {
    return finish("read", error);
  }
  try {
    await storage.client.deleteObject({ Bucket: storage.bucket, Key: key }).promise();
  } catch (error) {
    return finish("delete", error);
  }
  return finish(null);
}

/** Test storage (2026-12-21): names the keys used and the failing step. */
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ find: vi.fn(), put: vi.fn(), get: vi.fn(), del: vi.fn() }));
vi.mock("@/lib/db", () => ({ db: { appSetting: { findUnique: mocks.find } } }));
vi.mock("@/lib/s3", () => ({
  resolveS3: async () => ({
    bucket: "bucket",
    client: {
      putObject: (input: unknown) => ({ promise: () => mocks.put(input) }),
      getObject: (input: unknown) => ({ promise: () => mocks.get(input) }),
      deleteObject: (input: unknown) => ({ promise: () => mocks.del(input) }),
    },
  }),
}));

import { describeStorageCredentials, runStorageCheck } from "@/lib/uploads/storage-check";

const env = { AWS_ACCESS_KEY_ID: "env-id", AWS_SECRET_ACCESS_KEY: "env-secret", S3_BUCKET_NAME: "env-bucket", S3_ENDPOINT: "https://acc.r2.cloudflarestorage.com" } as unknown as NodeJS.ProcessEnv;

beforeEach(() => {
  vi.unstubAllEnvs();
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value as string);
  mocks.find.mockReset().mockResolvedValue(null);
  let stored = "";
  mocks.put.mockReset().mockImplementation(async (input: { Body: string }) => { stored = input.Body; });
  mocks.get.mockReset().mockImplementation(async () => ({ Body: Buffer.from(stored) }));
  mocks.del.mockReset().mockResolvedValue({});
});

it("prefers usable settings keys and reports the endpoint host only", () => {
  const facts = describeStorageCredentials({ awsAccessKeyId: "id", awsSecretAccessKey: "secret", s3BucketName: "saved", s3Endpoint: "https://x.r2.cloudflarestorage.com/path" }, env);
  expect(facts).toEqual({ source: "settings", storedKeysUnreadable: false, bucket: "saved", endpointHost: "x.r2.cloudflarestorage.com" });
});

it("flags saved keys that cannot be decrypted and falls back to the environment", () => {
  const facts = describeStorageCredentials({ awsAccessKeyId: "enc:v1:bad", awsSecretAccessKey: "enc:v1:bad" }, env);
  expect(facts.source).toBe("environment");
  expect(facts.storedKeysUnreadable).toBe(true);
});

it("reports no keys rather than working", () => {
  expect(describeStorageCredentials(null, {} as NodeJS.ProcessEnv)).toMatchObject({ source: "none", bucket: null });
});

it("passes when it can write, read back and delete", async () => {
  const result = await runStorageCheck();
  expect(result).toMatchObject({ ok: true, failedStep: null, source: "environment", bucket: "env-bucket" });
  expect(mocks.put.mock.calls[0][0].Key).toMatch(/^diagnostics\/storage-check\/.+\.txt$/);
  expect(mocks.del).toHaveBeenCalledTimes(1);
});

it("names the failing step and the classified reason", async () => {
  mocks.put.mockRejectedValueOnce(Object.assign(new Error("denied"), { code: "InvalidAccessKeyId", statusCode: 403 }));
  const result = await runStorageCheck();
  expect(result).toMatchObject({ ok: false, failedStep: "write", failure: { code: "STORAGE_KEYS_REFUSED", providerCode: "InvalidAccessKeyId" } });
});

it("stops at configuration when nothing is set", async () => {
  vi.unstubAllEnvs();
  vi.stubEnv("AWS_ACCESS_KEY_ID", ""); vi.stubEnv("AWS_SECRET_ACCESS_KEY", ""); vi.stubEnv("S3_BUCKET_NAME", "");
  const result = await runStorageCheck();
  expect(result).toMatchObject({ ok: false, failedStep: "configuration", failure: { code: "STORAGE_NOT_CONFIGURED" } });
  expect(mocks.put).not.toHaveBeenCalled();
});

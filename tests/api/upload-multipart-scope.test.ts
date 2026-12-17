// @vitest-environment node
// Security review 2026-12-14: multipart part / complete / abort check the
// whole key the allocation made (not only the uploader segment), and every
// presigned upload is bounded by its declared size.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  session: vi.fn(), create: vi.fn(), complete: vi.fn(), abort: vi.fn(), upload: vi.fn(),
  head: vi.fn(), remove: vi.fn(), signPart: vi.fn(), signPut: vi.fn(), enqueue: vi.fn(),
}));
vi.mock("@/lib/auth/session", () => ({ requireSession: mocks.session }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/media/video-compression-queue", () => ({ enqueueVideoCompression: mocks.enqueue }));
vi.mock("@/lib/s3", () => ({
  publicUrl: (key: string) => `https://cdn.test/${key}`,
  presignUploadPartUrl: (_storage: unknown, input: unknown) => mocks.signPart(input),
  getPresignedUploadUrl: (...args: unknown[]) => mocks.signPut(...args),
  resolveS3: async () => ({ bucket: "bucket", client: {
    createMultipartUpload: (args: unknown) => ({ promise: () => mocks.create(args) }),
    completeMultipartUpload: (args: unknown) => ({ promise: () => mocks.complete(args) }),
    abortMultipartUpload: (args: unknown) => ({ promise: () => mocks.abort(args) }),
    uploadPart: (args: unknown) => ({ promise: () => mocks.upload(args), abort: vi.fn() }),
    headObject: (args: unknown) => ({ promise: () => mocks.head(args) }),
    deleteObject: (args: unknown) => ({ promise: () => mocks.remove(args) }),
  } }),
}));

import { POST as presignMultipart } from "@/app/api/uploads/presign-multipart/route";
import { POST as presign } from "@/app/api/uploads/presign/route";
import { POST as complete } from "@/app/api/uploads/complete-multipart/route";
import { POST as abort } from "@/app/api/uploads/abort-multipart/route";
import { PUT as part } from "@/app/api/uploads/part/route";

const MIB = 1024 * 1024;
const UUID = "0b6f9a52-3c1d-4e8f-9a7b-1c2d3e4f5a6b";
const OWN = `jobs/job-1/cleaner/${UUID}.mp4`;

const json = (url: string, body: unknown) => new NextRequest(`http://localhost${url}`, { method: "POST", body: JSON.stringify(body) });
const completeKey = (key: string) => complete(json("/api/uploads/complete-multipart", { key, uploadId: "up", parts: [{ PartNumber: 1, ETag: "e" }] }));
const abortKey = (key: string) => abort(json("/api/uploads/abort-multipart", { key, uploadId: "up" }));
const partKey = (key: string) => part(new NextRequest(`http://localhost/api/uploads/part?${new URLSearchParams({ key, uploadId: "up", partNumber: "1" })}`, { method: "PUT", body: "abc", headers: { "x-upload-size": "3" } }));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.session.mockResolvedValue({ user: { id: "cleaner", role: "CLEANER" } });
  mocks.create.mockResolvedValue({ UploadId: "up" });
  mocks.complete.mockResolvedValue({});
  mocks.abort.mockResolvedValue({});
  mocks.upload.mockImplementation(async (args: { Body: AsyncIterable<Buffer> }) => { for await (const _chunk of args.Body) { /* drain */ } return { ETag: "etag" }; });
  mocks.head.mockResolvedValue({ ContentLength: 10, ContentType: "video/mp4", Metadata: { "declared-bytes": "10" } });
  mocks.remove.mockResolvedValue({});
  mocks.signPart.mockImplementation(async (input: { partNumber: number }) => `https://storage.test/part/${input.partNumber}`);
  mocks.signPut.mockResolvedValue("https://storage.test/put");
  mocks.enqueue.mockResolvedValue(true);
  delete process.env.VIDEO_MAX_UPLOAD_MB;
});
afterEach(() => { delete process.env.VIDEO_MAX_UPLOAD_MB; });

describe("part / complete / abort use the allocation's key scope", () => {
  const routes = [
    ["part", partKey, () => mocks.upload],
    ["complete", completeKey, () => mocks.complete],
    ["abort", abortKey, () => mocks.abort],
  ] as const;

  it.each(routes)("%s accepts the caller's own allocated key", async (_name, send, storage) => {
    expect((await send(OWN)).status).toBe(200);
    expect(storage()).toHaveBeenCalledTimes(1);
  });

  it.each(routes)("%s refuses a key in an office-only folder for a field role, even with their id in it", async (_name, send, storage) => {
    const response = await send(`branding/cleaner/${UUID}.jpg`);
    expect(response.status).toBe(403);
    expect(storage()).not.toHaveBeenCalled();
  });

  it.each(routes)("%s refuses keys outside the allocation layout", async (_name, send, storage) => {
    for (const key of [
      "jobs/job-1/cleaner/video.mp4",
      `jobs/../cleaner/${UUID}.mp4`,
      `cleaner/${UUID}.mp4`,
      `uploads/other/${UUID}.mp4`,
      `uploads/cleaner/${UUID}.x/other/y`,
      `Jobs Folder/cleaner/${UUID}.mp4`,
    ]) {
      expect((await send(key)).status).toBe(403);
    }
    expect(storage()).not.toHaveBeenCalled();
  });

  it("office roles keep office-only folders", async () => {
    mocks.session.mockResolvedValue({ user: { id: "admin", role: "ADMIN" } });
    expect((await completeKey(`branding/admin/${UUID}.jpg`)).status).toBe(200);
  });
});

describe("multipart allocation records the declared size", () => {
  it("signs plain part URLs (no Content-Length, which R2 refused) and records the declared size", async () => {
    const size = 12 * MIB + 7;
    const response = await presignMultipart(json("/api/uploads/presign-multipart", { filename: "walk.mp4", contentType: "video/mp4", partsCount: 3, size, folder: "jobs/job-1" }));
    expect(response.status).toBe(200);
    expect(mocks.signPart.mock.calls.map(([input]) => input.partNumber)).toEqual([1, 2, 3]);
    expect(mocks.signPart.mock.calls.every(([input]) => !("contentLength" in input))).toBe(true);
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ Metadata: { "declared-bytes": String(size) } }));
  });

  it("refuses an allocation without a declared size (no unbounded parts)", async () => {
    const response = await presignMultipart(json("/api/uploads/presign-multipart", { filename: "walk.mp4", contentType: "video/mp4", partsCount: 10_000, folder: "jobs/job-1" }));
    expect(response.status).toBe(400);
    expect((await response.json()).code).toBe("UPLOAD_SIZE_REQUIRED");
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("refuses a part count that does not match the declared size", async () => {
    const response = await presignMultipart(json("/api/uploads/presign-multipart", { filename: "walk.mp4", contentType: "video/mp4", partsCount: 10_000, size: 10, folder: "jobs/job-1" }));
    expect(response.status).toBe(400);
    expect((await response.json()).code).toBe("UPLOAD_PARTS_MISMATCH");
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("completion removes a stored file larger than its declaration (streamed parts)", async () => {
    mocks.head.mockResolvedValueOnce({ ContentLength: 11, ContentType: "video/mp4", Metadata: { "declared-bytes": "10" } });
    const response = await completeKey(OWN);
    expect(response.status).toBe(413);
    expect((await response.json()).code).toBe("UPLOAD_SIZE_EXCEEDED");
    expect(mocks.remove).toHaveBeenCalledWith({ Bucket: "bucket", Key: OWN });
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it("completion keeps an allocation from before the declaration existed", async () => {
    mocks.head.mockResolvedValueOnce({ ContentLength: 6_000_000_000, ContentType: "video/mp4" });
    expect((await completeKey(OWN)).status).toBe(200);
    expect(mocks.enqueue).toHaveBeenCalledWith(expect.objectContaining({ key: OWN, bytes: 6_000_000_000 }));
  });
});

describe("single presigned upload is bounded per kind", () => {
  const send = (body: Record<string, unknown>) => presign(json("/api/uploads/presign", { folder: "jobs/job-1", ...body }));

  it("signs a photo for its exact size", async () => {
    const response = await send({ filename: "a.jpg", contentType: "image/jpeg", size: 1234 });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ uploadUrl: "https://storage.test/put", contentLength: 1234 });
    expect(mocks.signPut).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`^jobs/job-1/cleaner/[0-9a-f-]{36}\\.jpg$`)), "image/jpeg", 1234);
  });

  it("refuses a request without a size and photos or documents over 20 MB", async () => {
    expect((await send({ filename: "a.jpg", contentType: "image/jpeg" })).status).toBe(400);
    expect((await send({ filename: "a.jpg", contentType: "image/jpeg", size: 20 * MIB + 1 })).status).toBe(413);
    expect((await send({ filename: "a.pdf", contentType: "application/pdf", size: 20 * MIB + 1 })).status).toBe(413);
    expect(mocks.signPut).not.toHaveBeenCalled();
  });

  it("lets a video through up to storage's single-request maximum, and sends larger ones to parts", async () => {
    expect((await send({ filename: "v.mp4", contentType: "video/mp4", size: 1024 * MIB })).status).toBe(200);
    const big = await send({ filename: "v.mp4", contentType: "video/mp4", size: 5 * 1024 * MIB + 1 });
    expect(big.status).toBe(413);
    expect((await big.json()).code).toBe("USE_MULTIPART");
  });

  it("applies the owner's video ceiling", async () => {
    process.env.VIDEO_MAX_UPLOAD_MB = "100";
    const response = await send({ filename: "v.mp4", contentType: "video/mp4", size: 101 * MIB });
    expect(response.status).toBe(413);
    expect((await response.json()).code).toBe("VIDEO_TOO_LARGE");
  });

  it("keeps the office-only folder rule", async () => {
    expect((await send({ filename: "a.jpg", contentType: "image/jpeg", size: 10, folder: "branding" })).status).toBe(403);
  });
});

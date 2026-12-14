// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const mocks = vi.hoisted(() => ({ session: vi.fn(), put: vi.fn(), complete: vi.fn(), create: vi.fn(), sign: vi.fn(), head: vi.fn(), remove: vi.fn(), enqueue: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ requireSession: mocks.session }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/media/video-compression-queue", () => ({ enqueueVideoCompression: mocks.enqueue }));
vi.mock("@/lib/s3", () => ({
  publicUrl: (key: string) => `https://cdn.test/${key}`,
  presignUploadPartUrl: (_storage: unknown, input: unknown) => mocks.sign(input),
  // Settings-first storage: the direct route must use this, not an env-only client.
  resolveS3: async () => ({ bucket: "settings-bucket", client: {
    putObject: (args: unknown) => ({ promise: () => mocks.put(args) }),
    completeMultipartUpload: (args: unknown) => ({ promise: () => mocks.complete(args) }),
    createMultipartUpload: (args: unknown) => ({ promise: () => mocks.create(args) }),
    getSignedUrlPromise: mocks.sign,
    headObject: (args: unknown) => ({ promise: () => mocks.head(args) }),
    deleteObject: (args: unknown) => ({ promise: () => mocks.remove(args) }),
  } }),
}));
import { POST as direct } from "@/app/api/uploads/direct/route";
import { POST as complete } from "@/app/api/uploads/complete-multipart/route";
import { POST as presign } from "@/app/api/uploads/presign-multipart/route";

beforeEach(() => {
  vi.resetAllMocks();
  mocks.session.mockResolvedValue({ user: { id: "cleaner", role: "CLEANER" } });
  mocks.put.mockResolvedValue({});
  mocks.sign.mockResolvedValue("https://storage.test/part");
  mocks.create.mockResolvedValue({ UploadId: "upload" });
  mocks.head.mockResolvedValue({ ContentLength: 10, ContentType: "video/mp4" });
  mocks.remove.mockResolvedValue({});
  mocks.enqueue.mockResolvedValue(true);
  delete process.env.VIDEO_MAX_UPLOAD_MB;
});
afterEach(() => { delete process.env.VIDEO_MAX_UPLOAD_MB; });

function upload(file: File, folder = "evidence") {
  const form = new FormData(); form.append("file", file); form.append("folder", folder);
  return direct(new NextRequest("http://localhost/api/uploads/direct", { method: "POST", body: form }));
}

it("stores a direct upload in the settings-resolved bucket", async () => {
  const response = await upload(new File(["photo"], "a.jpg", { type: "image/jpeg" }));
  expect(response.status).toBe(200);
  expect(mocks.put).toHaveBeenCalledWith(expect.objectContaining({ Bucket: "settings-bucket" }));
});

it("answers 413 for a file that is too large and 415 for a type that is not accepted", async () => {
  const big = new File([new Uint8Array(21 * 1024 * 1024)], "big.jpg", { type: "image/jpeg" });
  expect((await upload(big)).status).toBe(413);
  expect((await upload(new File(["<svg/>"], "a.svg", { type: "image/svg+xml" }))).status).toBe(415);
});

it("answers a storage failure as retryable 503, not as a refused file", async () => {
  mocks.put.mockRejectedValue(Object.assign(new Error("SlowDown"), { code: "SlowDown" }));
  const response = await upload(new File(["photo"], "a.jpg", { type: "image/jpeg" }));
  expect(response.status).toBe(503);
  expect(response.headers.get("retry-after")).toBe("3");
});

it("answers 401 without a session", async () => {
  mocks.session.mockRejectedValue(new Error("UNAUTHORIZED"));
  expect((await upload(new File(["photo"], "a.jpg", { type: "image/jpeg" }))).status).toBe(401);
});

const completeBody = { uploadId: "u", key: "forms/job/capture/cleaner/0b6f9a52-3c1d-4e8f-9a7b-1c2d3e4f5a6b.jpg", parts: [{ PartNumber: 1, ETag: "e" }] };
const completeRequest = () => complete(new NextRequest("http://localhost/api/uploads/complete-multipart", { method: "POST", body: JSON.stringify(completeBody) }));

it("completion: a passing storage error is 503, a gone allocation is a 409 refusal", async () => {
  mocks.complete.mockRejectedValueOnce(Object.assign(new Error("InternalError"), { code: "InternalError" }));
  expect((await completeRequest()).status).toBe(503);
  mocks.complete.mockRejectedValueOnce(Object.assign(new Error("NoSuchUpload"), { code: "NoSuchUpload" }));
  expect((await completeRequest()).status).toBe(409);
  mocks.complete.mockResolvedValueOnce({});
  expect((await completeRequest()).status).toBe(200);
});

it("allocation: invalid input is 400, an unaccepted type 415, a storage outage 503", async () => {
  const send = (body: unknown) => presign(new NextRequest("http://localhost/api/uploads/presign-multipart", { method: "POST", body: JSON.stringify(body) }));
  expect((await send({ filename: "a.jpg" })).status).toBe(400);
  expect((await send({ filename: "a.svg", contentType: "image/svg+xml", partsCount: 1, folder: "evidence" })).status).toBe(415);
  mocks.create.mockRejectedValueOnce(new Error("ECONNRESET"));
  expect((await send({ filename: "a.jpg", contentType: "image/jpeg", partsCount: 1, size: 10, folder: "evidence" })).status).toBe(503);
});

const GB = 1_000_000_000;
const presignRequest = (body: unknown) => presign(new NextRequest("http://localhost/api/uploads/presign-multipart", { method: "POST", body: JSON.stringify(body) }));

it("allocation: a 6 GB video is not refused when no ceiling is set (photo limits unchanged)", async () => {
  const response = await presignRequest({ filename: "walk.mov", contentType: "video/quicktime", partsCount: 1145, size: 6 * GB, folder: "evidence" });
  expect(response.status).toBe(200);
  expect((await response.json()).partUrls).toHaveLength(1145);
  const photo = new File([new Uint8Array(21 * 1024 * 1024)], "big.jpg", { type: "image/jpeg" });
  expect((await upload(photo)).status).toBe(413);
});

it("allocation: the owner's ceiling refuses a larger video with a plain 413, before storage is touched", async () => {
  process.env.VIDEO_MAX_UPLOAD_MB = "1000";
  const response = await presignRequest({ filename: "walk.mov", contentType: "video/quicktime", partsCount: 400, size: 2 * GB, folder: "evidence" });
  expect(response.status).toBe(413);
  expect((await response.json()).error).toMatch(/larger than the 1000 MB limit/);
  expect(mocks.create).not.toHaveBeenCalled();
  // Photos are not videos: the video ceiling does not apply to them.
  expect((await presignRequest({ filename: "a.jpg", contentType: "image/jpeg", partsCount: 382, size: 2 * GB, folder: "evidence" })).status).toBe(200);
});

const videoComplete = () => complete(new NextRequest("http://localhost/api/uploads/complete-multipart", { method: "POST", body: JSON.stringify({ ...completeBody, key: "forms/job/capture/cleaner/0b6f9a52-3c1d-4e8f-9a7b-1c2d3e4f5a6b.mov" }) }));

it("completion queues a finished video for background compression with its stored size", async () => {
  mocks.complete.mockResolvedValueOnce({});
  mocks.head.mockResolvedValueOnce({ ContentLength: 6 * GB, ContentType: "video/quicktime" });
  expect((await videoComplete()).status).toBe(200);
  expect(mocks.enqueue).toHaveBeenCalledWith({ key: "forms/job/capture/cleaner/0b6f9a52-3c1d-4e8f-9a7b-1c2d3e4f5a6b.mov", bytes: 6 * GB, contentType: "video/quicktime", uploadedById: "cleaner" });
  // A photo is not queued; its stored size is still compared with the declaration.
  mocks.enqueue.mockClear(); mocks.head.mockClear(); mocks.complete.mockResolvedValueOnce({});
  mocks.head.mockResolvedValueOnce({ ContentLength: 10, ContentType: "image/jpeg" });
  expect((await completeRequest()).status).toBe(200);
  expect(mocks.enqueue).not.toHaveBeenCalled();
  expect(mocks.head).toHaveBeenCalledTimes(1);
});

it("completion refuses a stored video above the ceiling with 413 and removes it", async () => {
  process.env.VIDEO_MAX_UPLOAD_MB = "100";
  mocks.complete.mockResolvedValueOnce({});
  mocks.head.mockResolvedValueOnce({ ContentLength: 200 * 1024 * 1024, ContentType: "video/mp4" });
  expect((await videoComplete()).status).toBe(413);
  expect(mocks.remove).toHaveBeenCalledWith({ Bucket: "settings-bucket", Key: "forms/job/capture/cleaner/0b6f9a52-3c1d-4e8f-9a7b-1c2d3e4f5a6b.mov" });
  expect(mocks.enqueue).not.toHaveBeenCalled();
});

it("completion still succeeds when the size check cannot reach storage", async () => {
  mocks.complete.mockResolvedValueOnce({});
  mocks.head.mockRejectedValueOnce(new Error("ECONNRESET"));
  expect((await videoComplete()).status).toBe(200);
  expect(mocks.enqueue).toHaveBeenCalledWith(expect.objectContaining({ key: "forms/job/capture/cleaner/0b6f9a52-3c1d-4e8f-9a7b-1c2d3e4f5a6b.mov", bytes: 0 }));
});

it("direct: a small video is stored and queued (no transcoding in the request); the ceiling answers 413", async () => {
  const response = await upload(new File([new Uint8Array(1000)], "clip.mp4", { type: "video/mp4" }));
  expect(response.status).toBe(200);
  expect(mocks.enqueue).toHaveBeenCalledWith(expect.objectContaining({ bytes: 1000, contentType: "video/mp4", uploadedById: "cleaner" }));
  process.env.VIDEO_MAX_UPLOAD_MB = "0.0005";
  expect((await upload(new File([new Uint8Array(1000)], "clip.mp4", { type: "video/mp4" }))).status).toBe(413);
});

// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const mocks = vi.hoisted(() => ({ session: vi.fn(), put: vi.fn(), complete: vi.fn(), create: vi.fn(), sign: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ requireSession: mocks.session }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/media/video-compression", () => ({ compressVideoToMp4: vi.fn() }));
vi.mock("@/lib/s3", () => ({
  publicUrl: (key: string) => `https://cdn.test/${key}`,
  // Settings-first storage: the direct route must use this, not an env-only client.
  resolveS3: async () => ({ bucket: "settings-bucket", client: {
    putObject: (args: unknown) => ({ promise: () => mocks.put(args) }),
    completeMultipartUpload: (args: unknown) => ({ promise: () => mocks.complete(args) }),
    createMultipartUpload: (args: unknown) => ({ promise: () => mocks.create(args) }),
    getSignedUrlPromise: mocks.sign,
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
});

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

const completeBody = { uploadId: "u", key: "forms/job/capture/cleaner/a.jpg", parts: [{ PartNumber: 1, ETag: "e" }] };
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
  expect((await send({ filename: "a.jpg", contentType: "image/jpeg", partsCount: 1, folder: "evidence" })).status).toBe(503);
});

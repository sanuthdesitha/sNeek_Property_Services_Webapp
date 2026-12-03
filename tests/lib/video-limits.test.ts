import { afterEach, describe, expect, it } from "vitest";
import {
  MULTIPART_MAX_PART_BYTES, MULTIPART_MAX_PARTS, MULTIPART_MIN_PART_BYTES,
  chooseMultipartPartSize, multipartPartCount, videoCeilingMessage, videoUploadCeilingBytes,
} from "@/lib/uploads/video-limits";

const MIB = 1024 * 1024;
const GB = 1_000_000_000;
const GIB = 1024 * MIB;

function expectWithinStorageLimits(size: number) {
  const partSize = chooseMultipartPartSize(size);
  const parts = multipartPartCount(size, partSize);
  expect(partSize).toBeGreaterThanOrEqual(MULTIPART_MIN_PART_BYTES);
  expect(partSize).toBeLessThanOrEqual(MULTIPART_MAX_PART_BYTES);
  expect(parts).toBeLessThanOrEqual(MULTIPART_MAX_PARTS);
  expect((parts - 1) * partSize).toBeLessThan(size);
  expect(parts * partSize).toBeGreaterThanOrEqual(size);
  return { partSize, parts };
}

describe("multipart part size", () => {
  it("keeps 5 MiB parts for normal videos, exactly as before (saved uploads resume)", () => {
    for (const size of [1, 4 * MIB, 5 * MIB + 1, 150 * MIB, 2 * GIB, 9 * GIB, 2000 * 5 * MIB]) {
      expect(chooseMultipartPartSize(size)).toBe(5 * MIB);
    }
    expect(multipartPartCount(150 * MIB)).toBe(30);
  });

  it("carries a 6 GB phone video in 5 MiB parts", () => {
    const { partSize, parts } = expectWithinStorageLimits(6 * GB);
    expect(partSize).toBe(5 * MIB);
    expect(parts).toBe(1145);
  });

  it("carries 50 GB (and 50 GiB) in fewer than 2,000 parts of whole MiB", () => {
    const decimal = expectWithinStorageLimits(50 * GB);
    expect(decimal.partSize).toBe(24 * MIB);
    expect(decimal.parts).toBeLessThanOrEqual(2000);
    const binary = expectWithinStorageLimits(50 * GIB);
    expect(binary.partSize % MIB).toBe(0);
    expect(binary.parts).toBeLessThanOrEqual(2000);
  });

  it("stays within storage limits up to the largest possible upload, and refuses beyond it", () => {
    for (const size of [10 * GIB, 100 * GB, 1000 * GB, 20_000 * GB, MULTIPART_MAX_PARTS * MULTIPART_MAX_PART_BYTES]) expectWithinStorageLimits(size);
    expect(() => chooseMultipartPartSize(MULTIPART_MAX_PARTS * MULTIPART_MAX_PART_BYTES + 1)).toThrow(/larger than storage can accept/);
    expect(() => chooseMultipartPartSize(0)).toThrow(/empty/);
  });
});

describe("owner's video ceiling", () => {
  const previous = process.env.VIDEO_MAX_UPLOAD_MB;
  afterEach(() => { if (previous === undefined) delete process.env.VIDEO_MAX_UPLOAD_MB; else process.env.VIDEO_MAX_UPLOAD_MB = previous; });

  it("is no limit when unset, empty, zero or not a number", () => {
    delete process.env.VIDEO_MAX_UPLOAD_MB;
    expect(videoUploadCeilingBytes()).toBeNull();
    for (const raw of ["", "  ", "0", "-5", "lots"]) expect(videoUploadCeilingBytes(raw)).toBeNull();
  });

  it("is the given megabytes when set, with a plain refusal", () => {
    expect(videoUploadCeilingBytes("300")).toBe(300 * MIB);
    process.env.VIDEO_MAX_UPLOAD_MB = "20480";
    expect(videoUploadCeilingBytes()).toBe(20480 * MIB);
    expect(videoCeilingMessage(300 * MIB)).toMatch(/larger than the 300 MB limit/);
    expect(videoCeilingMessage(20 * GIB)).toMatch(/20 GB limit/);
  });
});

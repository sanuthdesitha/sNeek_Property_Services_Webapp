/**
 * Upload failures say why (2026-12-21): disk full, refused storage keys, a
 * missing bucket and an outage are told apart; only passing problems retry.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("@/lib/db", () => ({ db: { uploadFailure: { create: mocks.create } } }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import { classifyUploadServerFailure, isPermanentUploadServerCode } from "@/lib/uploads/server-failure";
import { resetUploadFailureLogThrottle, shouldLogServerFailure, uploadRouteErrorResponse } from "@/lib/uploads/route-errors";
import { SERVER_SETUP_CODES, classifyStatus, failureKindLabel, isUploadFailureKind } from "@/lib/uploads/upload-errors";
import { describeDiskReading, diskSpaceLevel, formatMegabytes } from "@/lib/ops/disk-space-rules";
import { diskAttentionItems } from "@/lib/ops/system-health-model";

const err = (fields: Record<string, unknown>, message = "failed") => Object.assign(new Error(message), fields);

describe("classifyUploadServerFailure", () => {
  it.each([
    [err({ code: "ENOSPC" }), "SERVER_DISK_FULL", 507, false],
    [err({}, "write failed: no space left on device"), "SERVER_DISK_FULL", 507, false],
    [err({ code: "53100" }, "could not extend file"), "SERVER_DISK_FULL", 507, false],
    [err({ code: "P1001" }, "Can't reach database server"), "DATABASE_UNAVAILABLE", 503, true],
    [err({ code: "P2024" }), "DATABASE_UNAVAILABLE", 503, true],
    [err({ code: "NoSuchBucket", statusCode: 404 }), "STORAGE_BUCKET_MISSING", 500, false],
    [err({ code: "InvalidAccessKeyId", statusCode: 403 }), "STORAGE_KEYS_REFUSED", 500, false],
    [err({ code: "SignatureDoesNotMatch", statusCode: 403 }), "STORAGE_KEYS_REFUSED", 500, false],
    [err({ statusCode: 401 }), "STORAGE_KEYS_REFUSED", 500, false],
    [err({ code: "CredentialsError" }, "Missing credentials in config"), "STORAGE_NOT_CONFIGURED", 500, false],
    [err({ code: "RequestTimeTooSkewed", statusCode: 403 }), "UPLOAD_STORAGE_UNAVAILABLE", 503, true],
    [err({ code: "ECONNRESET" }), "UPLOAD_STORAGE_UNAVAILABLE", 503, true],
    ["a string", "UPLOAD_STORAGE_UNAVAILABLE", 503, true],
  ])("%#: classifies as %s", (error, code, status, retryable) => {
    const failure = classifyUploadServerFailure(error);
    expect(failure).toMatchObject({ code, status, retryable });
    expect(isPermanentUploadServerCode(failure.code)).toBe(!retryable && code !== "DATABASE_UNAVAILABLE");
  });

  it("tells the person their file is kept and to tell the office when only the office can fix it", () => {
    expect(classifyUploadServerFailure(err({ code: "ENOSPC" })).message).toMatch(/kept on this phone\. Tell the office/);
    expect(classifyUploadServerFailure(err({ code: "AccessDenied", statusCode: 403 })).officeDetail).toMatch(/Test storage/);
  });

  it("matches the phone's list of codes it must not retry", () => {
    for (const code of SERVER_SETUP_CODES) expect(isPermanentUploadServerCode(code)).toBe(true);
    expect(isPermanentUploadServerCode("UPLOAD_STORAGE_UNAVAILABLE")).toBe(false);
  });
});

describe("phone-side classification", () => {
  it("never retries server-setup codes automatically but lets a person retry after the fix", () => {
    expect(classifyStatus(507, "SERVER_DISK_FULL")).toEqual({ kind: "server_setup", transient: false, retryable: true });
    expect(classifyStatus(500, "STORAGE_KEYS_REFUSED")).toEqual({ kind: "server_setup", transient: false, retryable: true });
    expect(classifyStatus(500)).toEqual({ kind: "server", transient: true, retryable: true });
    expect(classifyStatus(503, "UPLOAD_STORAGE_UNAVAILABLE").transient).toBe(true);
    expect(failureKindLabel("server_setup")).toBe("Server needs fixing — tell the office");
    expect(isUploadFailureKind("server_setup")).toBe(true);
  });
});

describe("uploadRouteErrorResponse", () => {
  beforeEach(() => { mocks.create.mockReset(); mocks.create.mockResolvedValue({}); resetUploadFailureLogThrottle(); });
  afterEach(() => resetUploadFailureLogThrottle());

  it("answers refused keys with the code, no Retry-After, and logs it for the office once per window", async () => {
    const response = uploadRouteErrorResponse(err({ code: "InvalidAccessKeyId", statusCode: 403 }), "direct");
    expect(response.status).toBe(500);
    expect(response.headers.get("Retry-After")).toBeNull();
    expect(await response.json()).toMatchObject({ code: "STORAGE_KEYS_REFUSED" });
    uploadRouteErrorResponse(err({ code: "InvalidAccessKeyId", statusCode: 403 }), "direct");
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.create.mock.calls[0][0].data).toMatchObject({ reason: "STORAGE_KEYS_REFUSED", filename: "Server: direct upload route" });
  });

  it("answers a passing outage 503 with Retry-After", async () => {
    const response = uploadRouteErrorResponse(err({ code: "ECONNRESET" }), "part");
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("3");
  });

  it("never lets a failing log change the answer", () => {
    mocks.create.mockImplementation(() => { throw new Error("disk full"); });
    expect(uploadRouteErrorResponse(err({ code: "ENOSPC" }), "direct").status).toBe(507);
  });

  it("throttles per code", () => {
    expect(shouldLogServerFailure("X", 0)).toBe(true);
    expect(shouldLogServerFailure("X", 60_000)).toBe(false);
    expect(shouldLogServerFailure("Y", 60_000)).toBe(true);
    expect(shouldLogServerFailure("X", 5 * 60_000)).toBe(true);
  });
});

describe("disk space", () => {
  it("grades free space and never calls an unreadable disk fine", () => {
    expect(diskSpaceLevel(500, 80_000)).toBe("critical");
    expect(diskSpaceLevel(1_500, 40_000)).toBe("critical");
    expect(diskSpaceLevel(2_000, 10_000)).toBe("low");
    expect(diskSpaceLevel(20_000, 80_000)).toBe("ok");
    expect(diskSpaceLevel(Number.NaN, 80_000)).toBe("unknown");
    expect(diskSpaceLevel(10, 0)).toBe("unknown");
    expect(formatMegabytes(850)).toBe("850 MB");
    expect(describeDiskReading({ label: "Server disk", readable: false, freeMB: null, totalMB: null, level: "unknown" })).toBe("could not be measured");
  });

  it("puts a nearly full disk in the attention list", () => {
    const items = diskAttentionItems([
      { label: "Server disk", readable: true, freeMB: 400, totalMB: 80_000, level: "critical" },
      { label: "Temporary files", readable: true, freeMB: 40_000, totalMB: 80_000, level: "ok" },
    ]);
    expect(items).toHaveLength(1);
    expect(items[0].text).toMatch(/nearly full \(400 MB free of 78\.1 GB\)\. Uploads/);
    expect(diskAttentionItems(null)).toEqual([]);
  });
});

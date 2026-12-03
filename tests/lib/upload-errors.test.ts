import { describe, expect, it } from "vitest";
import { AUTO_RETRY_ATTEMPTS, UploadHttpError, UploadTimeoutError, autoRetryDelayMs, blockingReasonSentence, classifyUploadError, parseRetryAfter } from "@/lib/uploads/upload-errors";

describe("classifyUploadError", () => {
  it.each([408, 425, 429, 500, 502, 503, 504])("treats HTTP %s as passing and retryable", status => {
    expect(classifyUploadError(new UploadHttpError(status, "x"))).toMatchObject({ transient: true, retryable: true });
  });
  it.each([[413, "too_large"], [415, "unsupported_type"]] as const)("treats HTTP %s as final (%s)", (status, kind) => {
    expect(classifyUploadError(new UploadHttpError(status, "x"))).toEqual({ kind, transient: false, retryable: false });
  });
  it.each([[401, "signed_out"], [403, "not_allowed"], [400, "needs_review"], [409, "needs_review"]] as const)("never retries HTTP %s automatically (%s)", (status, kind) => {
    expect(classifyUploadError(new UploadHttpError(status, "x"))).toMatchObject({ kind, transient: false });
  });
  it("treats an inactive-field attachment as passing (the draft save has not landed yet)", () => {
    expect(classifyUploadError(new UploadHttpError(409, "x", { code: "EVIDENCE_FIELD_INACTIVE" }))).toMatchObject({ transient: true });
  });
  it("treats network drops, stalls and control timeouts as passing", () => {
    expect(classifyUploadError(new TypeError("Failed to fetch")).transient).toBe(true);
    expect(classifyUploadError(new Error("Network dropped during upload")).kind).toBe("network");
    expect(classifyUploadError(new Error("Upload stalled: no data moved for a minute")).kind).toBe("timeout");
    expect(classifyUploadError(new UploadTimeoutError()).kind).toBe("timeout");
    expect(classifyUploadError(Object.assign(new Error("stall"), { name: "PartTransferError", kind: "stall" })).kind).toBe("timeout");
  });
  it("does not automatically retry an uncertain or changed capture", () => {
    expect(classifyUploadError(new Error("The previous upload outcome is uncertain."))).toMatchObject({ kind: "needs_review", transient: false });
    expect(classifyUploadError(new Error("Upload cancelled")).kind).toBe("cancelled");
  });
});

describe("retry timing", () => {
  it("waits about 2, 5 and 12 seconds and stops after four attempts", () => {
    expect(AUTO_RETRY_ATTEMPTS).toBe(4);
    expect([1, 2, 3].map(attempt => autoRetryDelayMs(attempt, undefined, () => 0.5))).toEqual([2000, 5000, 12000]);
    expect(autoRetryDelayMs(1, undefined, () => 0)).toBe(1600);
    expect(autoRetryDelayMs(1, undefined, () => 1)).toBe(2400);
  });
  it("honours a server Retry-After, bounded to a minute", () => {
    expect(autoRetryDelayMs(1, new UploadHttpError(503, "x", { retryAfterMs: 9000 }), () => 0.5)).toBe(9000);
    expect(parseRetryAfter("3")).toBe(3000);
    expect(parseRetryAfter("600")).toBe(60000);
    expect(parseRetryAfter("soon")).toBeUndefined();
  });
});

describe("blockingReasonSentence", () => {
  it("names the failures a retry cannot fix in plain words", () => {
    expect(blockingReasonSentence(["too_large", "too_large", "network"])).toBe("2 files are too large. Take them again.");
    expect(blockingReasonSentence(["file_gone"])).toBe("1 file is no longer on this phone. Take it again.");
    expect(blockingReasonSentence(["network", "busy"])).toBeNull();
  });
});

/**
 * Owner report 2026-12-08: videos took more than 15 minutes and failed, even
 * ones recorded through the site. The phone no longer re-encodes a video that
 * is already small in any codec, and abandons an encode that would take longer
 * than its allowance, uploading the original for the server to compress.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { compressVideo, encodeAllowanceMs, encodeIsTooSlow, ENCODE_MAX_ALLOWANCE_MS, ENCODE_MIN_ALLOWANCE_MS, ENCODE_PROBE_MS } from "@/lib/uploads/compress-video";
const mocks = vi.hoisted(() => ({ init: vi.fn(), inputDispose: vi.fn(), duration: vi.fn(), track: null as unknown as Record<string, unknown> }));
vi.mock("mediabunny", () => ({
  Input: class { getPrimaryVideoTrack = async () => mocks.track; computeDuration = mocks.duration; dispose = mocks.inputDispose; },
  canEncodeAudio: async () => false,
  BlobSource: class {}, BufferTarget: class { buffer = new Uint8Array([1, 2, 3]).buffer; },
  Output: class {}, Mp4OutputFormat: class {}, ALL_FORMATS: [], Conversion: { init: mocks.init },
}));

/** A conversion that reports `rate` progress per second until it finishes or is cancelled. */
function fakeConversion(rate: number) {
  let reject: (error: Error) => void = () => undefined;
  const conversion: any = {
    isValid: true, discardedTracks: [], onProgress: undefined as undefined | ((p: number) => void),
    cancelled: false,
    cancel: vi.fn(async () => { conversion.cancelled = true; reject(new Error("Conversion was canceled.")); }),
    execute: vi.fn(() => new Promise<void>((resolve, fail) => {
      reject = fail;
      let progress = 0;
      const tick = setInterval(() => {
        if (conversion.cancelled) { clearInterval(tick); return; }
        progress = Math.min(1, progress + rate);
        conversion.onProgress?.(progress);
        if (progress >= 1) { clearInterval(tick); resolve(); }
      }, 1000);
    })),
  };
  return conversion;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  mocks.duration.mockResolvedValue(120);
  mocks.track = { displayWidth: 1920, displayHeight: 1080, codec: "avc", computePacketStats: async () => ({ averagePacketRate: 30 }) };
  vi.stubGlobal("navigator", { storage: { getDirectory: vi.fn().mockRejectedValue(new Error("unsupported storage")) } });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("encode allowance", () => {
  it("is half the video's length, between 45 seconds and 4 minutes; unknown length gets the upper bound", () => {
    expect(encodeAllowanceMs(120)).toBe(60_000);
    expect(encodeAllowanceMs(20)).toBe(ENCODE_MIN_ALLOWANCE_MS);
    expect(encodeAllowanceMs(3600)).toBe(ENCODE_MAX_ALLOWANCE_MS);
    expect(encodeAllowanceMs(0)).toBe(ENCODE_MAX_ALLOWANCE_MS);
  });
  it("judges only after the probe time, then by projected total time", () => {
    expect(encodeIsTooSlow(ENCODE_PROBE_MS - 1, 0, 60_000)).toBe(false);
    expect(encodeIsTooSlow(ENCODE_PROBE_MS, 0, 60_000)).toBe(true);
    expect(encodeIsTooSlow(12_000, 0.1, 60_000)).toBe(true); // projected 120 s
    expect(encodeIsTooSlow(12_000, 0.25, 60_000)).toBe(false); // projected 48 s
    expect(encodeIsTooSlow(61_000, 0.99, 60_000)).toBe(true);
  });
});

describe("phone encoding", () => {
  it("abandons a slow encode and uploads the original", async () => {
    const conversion = fakeConversion(0.01); // 100 s for a 120 s video, allowance 60 s
    mocks.init.mockResolvedValue(conversion);
    const original = new File([new Uint8Array(10)], "walk.mp4", { type: "video/mp4" });
    Object.defineProperty(original, "size", { value: 20 * 1024 * 1024 });
    const pending = compressVideo(original);
    await vi.advanceTimersByTimeAsync(ENCODE_PROBE_MS + 4_000);
    const result = await pending;
    expect(result).toMatchObject({ file: original, skipped: "too_slow" });
    expect(conversion.cancel).toHaveBeenCalled();
    expect(mocks.inputDispose).toHaveBeenCalledOnce();
  });

  it("keeps a fast encode", async () => {
    const conversion = fakeConversion(0.2); // 5 s
    mocks.init.mockResolvedValue(conversion);
    const original = new File([new Uint8Array(10)], "walk.mp4", { type: "video/mp4" });
    Object.defineProperty(original, "size", { value: 20 * 1024 * 1024 });
    const pending = compressVideo(original);
    await vi.advanceTimersByTimeAsync(6_000);
    const result = await pending;
    expect(result.skipped).toBeUndefined();
    expect(result.file.type).toBe("video/mp4");
    expect(conversion.cancel).not.toHaveBeenCalled();
  });

  it("stops an encode that reports no progress at all", async () => {
    const conversion = fakeConversion(0);
    mocks.init.mockResolvedValue(conversion);
    const original = new File([new Uint8Array(10)], "walk.mp4", { type: "video/mp4" });
    Object.defineProperty(original, "size", { value: 20 * 1024 * 1024 });
    const pending = compressVideo(original);
    await vi.advanceTimersByTimeAsync(ENCODE_PROBE_MS + 3_000);
    expect(await pending).toMatchObject({ file: original, skipped: "too_slow" });
  });

  it("a cancel by the cleaner is still a cancel, not a slow encode", async () => {
    const conversion = fakeConversion(0.01);
    mocks.init.mockResolvedValue(conversion);
    const controller = new AbortController();
    const original = new File([new Uint8Array(10)], "walk.mp4", { type: "video/mp4" });
    Object.defineProperty(original, "size", { value: 20 * 1024 * 1024 });
    const pending = compressVideo(original, { signal: controller.signal }).catch(error => error);
    await vi.advanceTimersByTimeAsync(3_000);
    controller.abort(new Error("cancelled by cleaner"));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await pending).toBeInstanceOf(Error);
  });

  it("leaves a small in-app recording (WebM, any codec) as it is", async () => {
    mocks.track = { displayWidth: 1280, displayHeight: 720, codec: "vp9" };
    mocks.duration.mockResolvedValue(120);
    const recording = new File([new Uint8Array(10)], "recording-1.webm", { type: "video/webm" });
    Object.defineProperty(recording, "size", { value: 18 * 1024 * 1024 }); // 1.2 Mb/s for 2 minutes
    expect(await compressVideo(recording)).toMatchObject({ file: recording, skipped: "already_small" });
    expect(mocks.init).not.toHaveBeenCalled();
  });
});

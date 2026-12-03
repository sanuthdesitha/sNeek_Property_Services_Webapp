import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { compressVideo } from "@/lib/uploads/compress-video";
const mocks = vi.hoisted(() => ({ init: vi.fn(), inputDispose: vi.fn(), cancel: vi.fn(), execute: vi.fn(), duration: vi.fn(), track: null as unknown as Record<string, unknown> }));
vi.mock("mediabunny", () => ({
  Input: class { getPrimaryVideoTrack = async () => mocks.track; computeDuration = mocks.duration; dispose = mocks.inputDispose; },
  canEncodeAudio: async () => false,
  BlobSource: class {}, BufferTarget: class { buffer = new Uint8Array([1, 2, 3]).buffer; },
  Output: class {}, Mp4OutputFormat: class {}, Quality: class {}, ALL_FORMATS: [], Conversion: { init: mocks.init },
}));
beforeEach(() => {
  vi.resetAllMocks(); mocks.cancel.mockResolvedValue(undefined); mocks.execute.mockResolvedValue(undefined); mocks.duration.mockResolvedValue(60);
  mocks.track = { displayWidth: 1920, displayHeight: 1080, codec: "avc", computePacketStats: async () => ({ averagePacketRate: 30 }) };
  vi.stubGlobal("navigator", { storage: { getDirectory: vi.fn().mockRejectedValue(new Error("unsupported storage")) } });
});
afterEach(() => vi.unstubAllGlobals());
it("refuses a conversion that would discard audio and keeps the original intact", async () => {
  mocks.init.mockResolvedValue({ isValid: true, discardedTracks: [{ type: "audio" }], cancel: mocks.cancel, execute: mocks.execute });
  const original = new File([new Uint8Array(100)], "walkthrough.mov", { type: "video/quicktime" });
  await expect(compressVideo(original)).rejects.toThrow("with all its tracks");
  expect(mocks.execute).not.toHaveBeenCalled(); expect(mocks.cancel).toHaveBeenCalledOnce(); expect(mocks.inputDispose).toHaveBeenCalledOnce(); expect(original.size).toBe(100);
});
it("rejects unsupported video before conversion starts", async () => {
  mocks.init.mockResolvedValue({ isValid: false, discardedTracks: [], cancel: mocks.cancel, execute: mocks.execute });
  await expect(compressVideo(new File(["source"], "video.mov", { type: "video/quicktime" }))).rejects.toThrow("Try an MP4 video");
  expect(mocks.execute).not.toHaveBeenCalled(); expect(mocks.inputDispose).toHaveBeenCalledOnce();
});
it("avoids a large in-memory encoder when device storage is unavailable", async () => {
 const original=new File(["original"],"large.mov",{type:"video/quicktime"});Object.defineProperty(original,"size",{value:26*1024*1024});
 await expect(compressVideo(original)).rejects.toThrow("Device video workspace is unavailable");expect(mocks.init).not.toHaveBeenCalled();expect(mocks.inputDispose).toHaveBeenCalledOnce();
});

it("uploads a multi-GB original without decoding it on the phone", async () => {
  const original = new File(["x"], "4k.mov", { type: "video/quicktime" }); Object.defineProperty(original, "size", { value: 3 * 1024 * 1024 * 1024 });
  const result = await compressVideo(original);
  expect(result).toMatchObject({ file: original, skipped: "too_large" });
  expect(mocks.init).not.toHaveBeenCalled(); expect(mocks.inputDispose).not.toHaveBeenCalled();
});
it("skips a low-memory phone for large videos", async () => {
  vi.stubGlobal("navigator", { deviceMemory: 2, storage: { getDirectory: vi.fn() } });
  const original = new File(["x"], "long.mov", { type: "video/quicktime" }); Object.defineProperty(original, "size", { value: 500 * 1024 * 1024 });
  expect(await compressVideo(original)).toMatchObject({ file: original, skipped: "low_memory" });
});
it("leaves an already small H.264 video as it is", async () => {
  mocks.duration.mockResolvedValue(60);
  const original = new File(["x"], "small.mp4", { type: "video/mp4" }); Object.defineProperty(original, "size", { value: 5 * 1024 * 1024 });
  mocks.track = { displayWidth: 1280, displayHeight: 720, codec: "avc" };
  expect(await compressVideo(original)).toMatchObject({ file: original, skipped: "already_small" });
  expect(mocks.init).not.toHaveBeenCalled(); expect(mocks.inputDispose).toHaveBeenCalledOnce();
});
it("targets 720p within the frame, never upscaling", async () => {
  const { browserTargetSize } = await import("@/lib/uploads/compress-video");
  expect(browserTargetSize(1920, 1080)).toEqual({ width: 1280, height: 720 });
  expect(browserTargetSize(1080, 1920)).toEqual({ width: 720, height: 1280 });
  expect(browserTargetSize(3840, 2160)).toEqual({ width: 1280, height: 720 });
  expect(browserTargetSize(640, 480)).toEqual({ width: 640, height: 480 });
});

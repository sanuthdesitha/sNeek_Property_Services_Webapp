// @vitest-environment node
import { mkdtempSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/s3", () => ({ resolveS3: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import {
  VIDEO_COMPRESSION_DEFAULTS, buildFfmpegArgs, parseBenchmarkCpuSeconds, parseFfmpegBanner, parseFfprobeJson, scaleFilter, videoCompressionTargets,
  type VideoProbe,
} from "@/lib/media/video-compression";
import {
  TIME_LIMIT_MAX_MS, TIME_LIMIT_MIN_MS, TIME_LIMIT_UNKNOWN_DURATION_MS, compressionTimeLimitMs, judgeCompressedOutput, removeStaleTempFolders, skipReason, videoCompressionConcurrency,
} from "@/lib/media/video-compression-queue";

const probe = (overrides: Partial<VideoProbe> = {}): VideoProbe => ({
  hasVideo: true, hasAudio: true, videoCodec: "h264", width: 1920, height: 1080, durationSeconds: 60, frameRate: 30, creationTime: null, ...overrides,
});

describe("compression targets", () => {
  it("defaults to 720p, 24 fps, CRF 30, 1500 kb/s ceiling, mono AAC 64 kb/s, 2 threads", () => {
    expect(videoCompressionTargets({})).toEqual(VIDEO_COMPRESSION_DEFAULTS);
    expect(VIDEO_COMPRESSION_DEFAULTS).toMatchObject({ maxShortSide: 720, maxFrameRate: 24, crf: 30, maxRateKbps: 1500, audioBitrateKbps: 64, threads: 2, preset: "faster" });
  });

  it("applies valid environment overrides and ignores invalid ones", () => {
    const targets = videoCompressionTargets({ VIDEO_COMPRESS_CRF: "28", VIDEO_COMPRESS_PRESET: "medium", VIDEO_COMPRESS_MAX_FPS: "abc", VIDEO_COMPRESS_THREADS: "99" });
    expect(targets).toMatchObject({ crf: 28, preset: "medium", maxFrameRate: 24, threads: 2 });
    expect(videoCompressionTargets({ VIDEO_COMPRESS_PRESET: "rm -rf" }).preset).toBe("faster");
  });

  it("builds H.264/AAC MP4 with faststart, a capped frame rate, mono sound and no upscaling", () => {
    const args = buildFfmpegArgs("/in", "/out.mp4", VIDEO_COMPRESSION_DEFAULTS, "2026-12-03T01:02:03.000000Z");
    const text = args.join(" ");
    expect(text).toContain("-c:v libx264 -preset faster -crf 30 -maxrate 1500k -bufsize 3000k");
    expect(text).toContain("-fpsmax 24");
    expect(text).toContain("-c:a aac -ac 1 -b:a 64k");
    expect(text).toContain("-movflags +faststart -f mp4 /out.mp4");
    expect(text).toContain("creation_time=2026-12-03T01:02:03.000000Z");
    expect(scaleFilter(720)).toBe("scale=w='if(gte(iw,ih),-2,min(720,trunc(iw/2)*2))':h='if(gte(iw,ih),min(720,trunc(ih/2)*2),-2)'");
    expect(buildFfmpegArgs("/in", "/out.mp4", VIDEO_COMPRESSION_DEFAULTS, "x; rm").join(" ")).not.toContain("creation_time");
  });

  it("reads ffprobe JSON, the ffmpeg banner and the CPU benchmark line", () => {
    const parsed = parseFfprobeJson(JSON.stringify({
      streams: [{ codec_type: "video", codec_name: "hevc", width: 3840, height: 2160, avg_frame_rate: "30000/1001" }, { codec_type: "audio", codec_name: "aac" }],
      format: { duration: "125.4", tags: { creation_time: "2026-12-01T00:00:00.000000Z" } },
    }));
    expect(parsed).toEqual({ hasVideo: true, hasAudio: true, videoCodec: "hevc", width: 3840, height: 2160, durationSeconds: 125.4, frameRate: 29.97, creationTime: "2026-12-01T00:00:00.000000Z" });
    const banner = parseFfmpegBanner("  Duration: 00:01:05.50, start: 0.000000, bitrate: 9000 kb/s\n  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(progressive), 1920x1080, 8000 kb/s, 30 fps, 30 tbr\n  Stream #0:1[0x2](und): Audio: aac (LC)");
    expect(banner).toMatchObject({ hasVideo: true, hasAudio: true, videoCodec: "h264", width: 1920, height: 1080, durationSeconds: 65.5, frameRate: 30 });
    expect(parseBenchmarkCpuSeconds("bench: utime=12.345s stime=0.655s rtime=8.000s")).toBe(13);
    expect(parseBenchmarkCpuSeconds("nothing")).toBeNull();
  });
});

describe("queue rules", () => {
  it("skips only H.264 at or below 720p and a low bitrate", () => {
    const targets = VIDEO_COMPRESSION_DEFAULTS;
    const lowBytes = (1_000_000 / 8) * 60; // 1 Mb/s for 60 s
    expect(skipReason(probe({ width: 1280, height: 720 }), lowBytes, targets)).toMatch(/Already small: H.264 at 720p/);
    expect(skipReason(probe({ width: 720, height: 1280 }), lowBytes, targets)).toMatch(/720p/);
    expect(skipReason(probe(), lowBytes, targets)).toBeNull(); // 1080p
    expect(skipReason(probe({ width: 1280, height: 720, videoCodec: "hevc" }), lowBytes, targets)).toBeNull();
    expect(skipReason(probe({ width: 1280, height: 720 }), lowBytes * 4, targets)).toBeNull(); // 4 Mb/s
    expect(skipReason(probe({ width: 1280, height: 720, durationSeconds: null }), lowBytes, targets)).toBeNull();
  });

  it("replaces only a playable, same-length, clearly smaller H.264 copy with its sound", () => {
    const input = probe();
    const output = probe({ width: 1280, height: 720, durationSeconds: 60.08 });
    expect(judgeCompressedOutput(input, output, 100, 40)).toEqual({ replace: true });
    expect(judgeCompressedOutput(input, output, 100, 96)).toMatchObject({ replace: false, state: "SKIPPED" });
    expect(judgeCompressedOutput(input, output, 100, 120)).toMatchObject({ replace: false, state: "SKIPPED" });
    expect(judgeCompressedOutput(input, probe({ hasVideo: false }), 100, 40)).toMatchObject({ replace: false, state: "FAILED" });
    expect(judgeCompressedOutput(input, probe({ durationSeconds: 50 }), 100, 40)).toMatchObject({ replace: false, state: "FAILED" });
    expect(judgeCompressedOutput(input, probe({ durationSeconds: null }), 100, 40)).toMatchObject({ replace: false, state: "FAILED" });
    expect(judgeCompressedOutput(input, probe({ hasAudio: false }), 100, 40)).toMatchObject({ replace: false, state: "FAILED" });
    expect(judgeCompressedOutput(probe({ hasAudio: false }), probe({ hasAudio: false }), 100, 40)).toEqual({ replace: true });
  });

  it("gives each video a time limit in proportion to its length", () => {
    expect(compressionTimeLimitMs(null)).toBe(TIME_LIMIT_UNKNOWN_DURATION_MS);
    expect(compressionTimeLimitMs(10)).toBe(TIME_LIMIT_MIN_MS);
    expect(compressionTimeLimitMs(600)).toBe(600 * 6 * 1000 + 5 * 60_000);
    expect(compressionTimeLimitMs(100_000)).toBe(TIME_LIMIT_MAX_MS);
  });

  it("compresses one video at a time unless configured otherwise", () => {
    expect(videoCompressionConcurrency(undefined)).toBe(1);
    expect(videoCompressionConcurrency("2")).toBe(2);
    expect(videoCompressionConcurrency("50")).toBe(1);
  });

  it("removes temporary folders of runs that are not active", async () => {
    const directory = mkdtempSync(join(tmpdir(), "vcq-clean-"));
    mkdirSync(join(directory, "sneek-video-active1-a"));
    mkdirSync(join(directory, "sneek-video-dead2-b"));
    mkdirSync(join(directory, "something-else"));
    expect(await removeStaleTempFolders(new Set(["active1"]), directory)).toBe(1);
    expect(readdirSync(directory).sort()).toEqual(["sneek-video-active1-a", "something-else"]);
    rmSync(directory, { recursive: true, force: true });
  });
});

describe("office summary", () => {
  it("says how many videos were compressed and how much smaller, and what is waiting or kept", async () => {
    const { describeVideoCompression } = await import("@/lib/media/video-compression-summary");
    expect(describeVideoCompression([])).toBeNull();
    expect(describeVideoCompression([{ state: null, originalBytes: null, finalBytes: null, reason: null }])).toBeNull();
    expect(describeVideoCompression([
      { state: "DONE", originalBytes: 2 * 1024 ** 3, finalBytes: 150 * 1024 ** 2, reason: null },
      { state: "PENDING", originalBytes: null, finalBytes: null, reason: null },
      { state: "SKIPPED", originalBytes: 5, finalBytes: 5, reason: "Already small" },
      { state: "FAILED", originalBytes: 5, finalBytes: 5, reason: "x" },
    ])).toBe("Videos: 1 compressed (2.0 GB → 150 MB) · 1 waiting to be compressed · 1 kept as uploaded (already small) · 1 not compressed (original kept).");
  });
});

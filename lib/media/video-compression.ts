import { spawn } from "child_process";
import { setPriority } from "os";
import ffmpegStaticPath from "ffmpeg-static";

/**
 * Server-side video compression with ffmpeg (2026-12-03).
 *
 * Runs only in the background worker (`lib/media/video-compression-queue.ts`),
 * never inside a request. Every target is a named constant here and can be
 * changed per deployment with the environment variable beside it; there is no
 * media settings screen to put them on.
 */

/** What every compressed video aims for. */
export interface VideoCompressionTargets {
  /** The SHORTER side is capped here (720 = 720p, landscape or portrait). Never upscaled. */
  maxShortSide: number;
  /** Frames per second are capped here; slower sources keep their own rate. */
  maxFrameRate: number;
  /** x264 constant quality (lower = bigger and sharper). 30 keeps tiles, grout, dust and stains visible at 720p. */
  crf: number;
  /** Ceiling on the video bitrate for busy scenes, in kb/s. */
  maxRateKbps: number;
  /** x264 speed preset: slower presets give smaller files for more CPU. */
  preset: string;
  /** Mono AAC bitrate in kb/s. */
  audioBitrateKbps: number;
  /** Encoder threads, so one transcode never takes every core of a small server. */
  threads: number;
}

/** Defaults; each can be overridden by the environment variable named beside it. */
export const VIDEO_COMPRESSION_DEFAULTS: VideoCompressionTargets = {
  maxShortSide: 720, // VIDEO_COMPRESS_MAX_SHORT_SIDE
  maxFrameRate: 24, // VIDEO_COMPRESS_MAX_FPS
  crf: 30, // VIDEO_COMPRESS_CRF
  maxRateKbps: 1500, // VIDEO_COMPRESS_MAXRATE_KBPS
  preset: "faster", // VIDEO_COMPRESS_PRESET
  audioBitrateKbps: 64, // VIDEO_COMPRESS_AUDIO_KBPS
  threads: 2, // VIDEO_COMPRESS_THREADS
};

const PRESETS = new Set(["ultrafast", "superfast", "veryfast", "faster", "fast", "medium", "slow", "slower", "veryslow"]);

function integerFrom(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) return fallback;
  return value;
}

/** The targets in force: defaults, with valid environment overrides applied. */
export function videoCompressionTargets(env: NodeJS.ProcessEnv = process.env): VideoCompressionTargets {
  const preset = env.VIDEO_COMPRESS_PRESET?.trim().toLowerCase();
  return {
    maxShortSide: integerFrom(env.VIDEO_COMPRESS_MAX_SHORT_SIDE, VIDEO_COMPRESSION_DEFAULTS.maxShortSide, 240, 2160),
    maxFrameRate: integerFrom(env.VIDEO_COMPRESS_MAX_FPS, VIDEO_COMPRESSION_DEFAULTS.maxFrameRate, 10, 60),
    crf: integerFrom(env.VIDEO_COMPRESS_CRF, VIDEO_COMPRESSION_DEFAULTS.crf, 18, 40),
    maxRateKbps: integerFrom(env.VIDEO_COMPRESS_MAXRATE_KBPS, VIDEO_COMPRESSION_DEFAULTS.maxRateKbps, 200, 20_000),
    preset: preset && PRESETS.has(preset) ? preset : VIDEO_COMPRESSION_DEFAULTS.preset,
    audioBitrateKbps: integerFrom(env.VIDEO_COMPRESS_AUDIO_KBPS, VIDEO_COMPRESSION_DEFAULTS.audioBitrateKbps, 24, 256),
    threads: integerFrom(env.VIDEO_COMPRESS_THREADS, VIDEO_COMPRESSION_DEFAULTS.threads, 1, 16),
  };
}

export function ffmpegExecutable(env: NodeJS.ProcessEnv = process.env): string {
  if (env.FFMPEG_PATH?.trim()) return env.FFMPEG_PATH.trim();
  if (typeof ffmpegStaticPath === "string" && ffmpegStaticPath) return ffmpegStaticPath;
  return "ffmpeg";
}

export function ffprobeExecutable(env: NodeJS.ProcessEnv = process.env): string {
  return env.FFPROBE_PATH?.trim() || "ffprobe";
}

/** Scale filter: shorter side at most `maxShortSide`, aspect kept, even sizes, never upscaled. */
export function scaleFilter(maxShortSide: number): string {
  const cap = Math.floor(maxShortSide / 2) * 2;
  return `scale=w='if(gte(iw,ih),-2,min(${cap},trunc(iw/2)*2))':h='if(gte(iw,ih),min(${cap},trunc(ih/2)*2),-2)'`;
}

export function buildFfmpegArgs(inputPath: string, outputPath: string, targets: VideoCompressionTargets, creationTime?: string | null): string[] {
  const args = [
    "-hide_banner", "-nostdin", "-y", "-benchmark",
    "-i", inputPath,
    "-map", "0:v:0", "-map", "0:a:0?",
    "-vf", `${scaleFilter(targets.maxShortSide)},format=yuv420p`,
    "-fpsmax", String(targets.maxFrameRate),
    "-c:v", "libx264", "-preset", targets.preset, "-crf", String(targets.crf),
    "-maxrate", `${targets.maxRateKbps}k`, "-bufsize", `${targets.maxRateKbps * 2}k`,
    "-pix_fmt", "yuv420p", "-threads", String(targets.threads),
    "-c:a", "aac", "-ac", "1", "-b:a", `${targets.audioBitrateKbps}k`,
    // Location and device tags are dropped; the camera's recording time is kept.
    "-map_metadata", "-1",
  ];
  if (creationTime && /^[0-9T:.\-+Z ]{10,40}$/.test(creationTime)) args.push("-metadata", `creation_time=${creationTime}`);
  args.push("-movflags", "+faststart", "-f", "mp4", outputPath);
  return args;
}

export interface CompressVideoResult {
  outputPath: string;
  stderr: string;
  /** ffmpeg's own user + system CPU seconds (from -benchmark), or null when not reported. */
  cpuSeconds: number | null;
}

export interface CompressVideoOptions {
  targets?: VideoCompressionTargets;
  /** The ffmpeg process is killed after this long. */
  timeoutMs?: number;
  creationTime?: string | null;
  /** Lower scheduling priority (nice) so the web server keeps answering first. */
  niceness?: number;
}

export class VideoTranscodeTimeout extends Error {}

export function parseBenchmarkCpuSeconds(stderr: string): number | null {
  const match = /bench:\s+utime=([0-9.]+)s\s+stime=([0-9.]+)s/.exec(stderr);
  if (!match) return null;
  return Math.round((Number(match[1]) + Number(match[2])) * 100) / 100;
}

/** Keep only the end of ffmpeg's output: errors are printed last. */
function tail(text: string, max = 4_000): string {
  return text.length > max ? text.slice(-max) : text;
}

export async function compressVideoToMp4(inputPath: string, outputPath: string, options: CompressVideoOptions = {}): Promise<CompressVideoResult> {
  const targets = options.targets ?? videoCompressionTargets();
  const args = buildFfmpegArgs(inputPath, outputPath, targets, options.creationTime);
  let stderr = "";
  await new Promise<void>((resolve, reject) => {
    const child = spawn(ffmpegExecutable(), args, { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    if (child.pid) {
      try { setPriority(child.pid, options.niceness ?? 10); } catch { /* Not permitted here; runs at normal priority. */ }
    }
    let timedOut = false;
    const timer = options.timeoutMs ? setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, options.timeoutMs) : undefined;
    child.stderr.on("data", (chunk: Buffer) => { stderr = tail(stderr + chunk.toString()); });
    child.on("error", (error) => { if (timer) clearTimeout(timer); reject(error); });
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      if (timedOut) { reject(new VideoTranscodeTimeout("Compression took longer than its time limit and was stopped.")); return; }
      if (code === 0) { resolve(); return; }
      reject(new Error(`ffmpeg exited with code ${code}: ${tail(stderr, 600)}`));
    });
  });
  return { outputPath, stderr, cpuSeconds: parseBenchmarkCpuSeconds(stderr) };
}

/** Facts read from a video file. */
export interface VideoProbe {
  hasVideo: boolean;
  hasAudio: boolean;
  videoCodec: string | null;
  width: number | null;
  height: number | null;
  durationSeconds: number | null;
  frameRate: number | null;
  /** Recording time from the container, when present. */
  creationTime: string | null;
}

function positiveNumber(value: unknown): number | null {
  const number = typeof value === "string" ? Number(value) : typeof value === "number" ? value : NaN;
  return Number.isFinite(number) && number > 0 ? number : null;
}

function frameRateFrom(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const [numerator, denominator] = value.split("/").map(Number);
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0 || numerator <= 0) return null;
  return Math.round((numerator / denominator) * 100) / 100;
}

/** Reads ffprobe's JSON (`-show_streams -show_format`). */
export function parseFfprobeJson(text: string): VideoProbe {
  const data = JSON.parse(text) as { streams?: Array<Record<string, unknown>>; format?: Record<string, unknown> };
  const streams = Array.isArray(data.streams) ? data.streams : [];
  const video = streams.find((stream) => stream.codec_type === "video" && (stream.disposition as Record<string, unknown> | undefined)?.attached_pic !== 1);
  const audio = streams.find((stream) => stream.codec_type === "audio");
  const format = data.format ?? {};
  const tags = (format.tags ?? {}) as Record<string, unknown>;
  return {
    hasVideo: Boolean(video),
    hasAudio: Boolean(audio),
    videoCodec: typeof video?.codec_name === "string" ? video.codec_name : null,
    width: positiveNumber(video?.width),
    height: positiveNumber(video?.height),
    durationSeconds: positiveNumber(format.duration) ?? positiveNumber(video?.duration),
    frameRate: frameRateFrom(video?.avg_frame_rate) ?? frameRateFrom(video?.r_frame_rate),
    creationTime: typeof tags.creation_time === "string" ? tags.creation_time : null,
  };
}

function run(executable: string, args: string[], timeoutMs: number): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => { if (stdout.length < 2_000_000) stdout += chunk.toString(); });
    child.stderr.on("data", (chunk: Buffer) => { stderr = tail(stderr + chunk.toString(), 20_000); });
    child.on("error", (error) => { clearTimeout(timer); reject(error); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}

/** Reads ffmpeg's banner when ffprobe is not installed (duration, first video stream). */
export function parseFfmpegBanner(stderr: string): VideoProbe {
  const duration = /Duration:\s+(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(stderr);
  const video = /Stream #\d+:\d+[^:]*: Video: (\w+)[^\n]*?, (\d{2,5})x(\d{2,5})/.exec(stderr);
  const fps = /Stream #\d+:\d+[^:]*: Video:[^\n]*?, ([0-9.]+) fps/.exec(stderr);
  const creation = /creation_time\s*:\s*(\S+)/.exec(stderr);
  return {
    hasVideo: Boolean(video),
    hasAudio: /Stream #\d+:\d+[^:]*: Audio:/.test(stderr),
    videoCodec: video ? video[1] : null,
    width: video ? Number(video[2]) : null,
    height: video ? Number(video[3]) : null,
    durationSeconds: duration ? Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3]) : null,
    frameRate: fps ? Number(fps[1]) : null,
    creationTime: creation ? creation[1] : null,
  };
}

/** Probe a local video file. Throws when the file cannot be read at all. */
export async function probeVideo(path: string, timeoutMs = 60_000): Promise<VideoProbe> {
  try {
    const result = await run(ffprobeExecutable(), ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", path], timeoutMs);
    if (result.code === 0) return parseFfprobeJson(result.stdout);
    throw new Error(`ffprobe could not read the file: ${tail(result.stderr, 300)}`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error;
  }
  // No ffprobe on this server: ffmpeg prints the same facts when given no output.
  const fallback = await run(ffmpegExecutable(), ["-hide_banner", "-nostdin", "-i", path], timeoutMs);
  return parseFfmpegBanner(fallback.stderr);
}

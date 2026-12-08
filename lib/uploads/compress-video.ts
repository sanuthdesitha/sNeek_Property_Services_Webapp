import type { Conversion } from "mediabunny";

export function isVideoFile(file: Pick<File, "name" | "type">): boolean {
  return file.type.toLowerCase().startsWith("video/") || /\.(mp4|mov|m4v|webm|avi|mkv|3gp|mpe?g)$/i.test(file.name);
}

/**
 * Phone-side compression targets (2026-12-03): the same economical result the
 * server worker aims for (lib/media/video-compression), so most videos leave
 * the phone small. The shorter side is capped at 720 (landscape 1280x720,
 * portrait 720x1280), never upscaled.
 */
export const BROWSER_VIDEO_MAX_SHORT_SIDE = 720;
export const BROWSER_VIDEO_MAX_LONG_SIDE = 1280;
export const BROWSER_VIDEO_FRAME_RATE = 24;
/** About what x264 CRF 30 gives at 720p for a walkthrough; hardware encoders need a bitrate. */
export const BROWSER_VIDEO_BITRATE = 1_200_000;
export const BROWSER_AUDIO_BITRATE = 64_000;
/**
 * Above this the phone does not try to encode: a long 4K walkthrough can take
 * longer to re-encode on a phone than to send, and fails more often. The
 * original uploads in parts and the server compresses it.
 */
export const BROWSER_COMPRESS_MAX_BYTES = 2 * 1024 * 1024 * 1024;
/** Phones reporting this much memory or less only encode videos up to the next size. */
export const LOW_MEMORY_DEVICE_GB = 2;
export const LOW_MEMORY_COMPRESS_MAX_BYTES = 200 * 1024 * 1024;
/** Without a private workspace the encoder writes to memory: only short clips. */
export const MEMORY_TARGET_MAX_BYTES = 25 * 1024 * 1024;
/**
 * Already small: at most 720p and this many bits per second in total, in any
 * codec. Was H.264 only, so a clip the in-app recorder had already made small
 * (WebM on Android) was re-encoded on the phone for nothing (2026-12-08). The
 * server makes every video an H.264 MP4 afterwards.
 */
export const ALREADY_SMALL_BITS_PER_SECOND = 1_800_000;

/**
 * Phone encoding that would take longer than this share of the video's own
 * length is abandoned and the original is uploaded instead (2026-12-08 owner
 * report: videos took more than 15 minutes and failed). Bounded below and
 * above; when the length is unknown the upper bound applies.
 */
export const ENCODE_MAX_SHARE_OF_DURATION = 0.5;
export const ENCODE_MIN_ALLOWANCE_MS = 45_000;
export const ENCODE_MAX_ALLOWANCE_MS = 4 * 60_000;
/** The encoder is judged after it has run this long. */
export const ENCODE_PROBE_MS = 12_000;
const ENCODE_CHECK_INTERVAL_MS = 2_000;

/** Why the phone sent the original without compressing it. */
export type VideoCompressionSkip = "too_large" | "low_memory" | "already_small" | "too_slow";

/** How long the phone may spend encoding a video of this length (seconds; 0 when unknown). */
export function encodeAllowanceMs(durationSeconds: number): number {
  if (!(durationSeconds > 0)) return ENCODE_MAX_ALLOWANCE_MS;
  return Math.min(ENCODE_MAX_ALLOWANCE_MS, Math.max(ENCODE_MIN_ALLOWANCE_MS, durationSeconds * 1000 * ENCODE_MAX_SHARE_OF_DURATION));
}

/**
 * True when an encode that has run `elapsedMs` and reached `progress` (0 to 1)
 * is projected to exceed `allowanceMs`, or has already exceeded it. Judged
 * only after ENCODE_PROBE_MS, so a slow start is not punished.
 */
export function encodeIsTooSlow(elapsedMs: number, progress: number, allowanceMs: number): boolean {
  if (elapsedMs >= allowanceMs) return true;
  if (elapsedMs < ENCODE_PROBE_MS) return false;
  if (!(progress > 0)) return true;
  return elapsedMs / progress > allowanceMs;
}

export interface CompressVideoResult {
  file: File;
  dispose: () => Promise<void>;
  /** Set when compression was not attempted; `file` is then the original. */
  skipped?: VideoCompressionSkip;
}

function deviceMemoryGb(): number | null {
  const memory = typeof navigator !== "undefined" ? (navigator as Navigator & { deviceMemory?: unknown }).deviceMemory : undefined;
  return typeof memory === "number" && memory > 0 ? memory : null;
}

/** Decides before decoding anything whether this phone should try at all. */
export function browserCompressionSkip(size: number, memoryGb: number | null = deviceMemoryGb()): VideoCompressionSkip | null {
  if (size > BROWSER_COMPRESS_MAX_BYTES) return "too_large";
  if (memoryGb !== null && memoryGb <= LOW_MEMORY_DEVICE_GB && size > LOW_MEMORY_COMPRESS_MAX_BYTES) return "low_memory";
  return null;
}

/** Output size within the 720p box, keeping the aspect ratio, even numbers, never larger than the source. */
export function browserTargetSize(width: number, height: number): { width: number; height: number } {
  const shortSide = Math.min(width, height);
  const longSide = Math.max(width, height);
  const scale = Math.min(1, BROWSER_VIDEO_MAX_SHORT_SIDE / shortSide, BROWSER_VIDEO_MAX_LONG_SIDE / longSide);
  return {
    width: Math.max(2, Math.floor((width * scale) / 2) * 2),
    height: Math.max(2, Math.floor((height * scale) / 2) * 2),
  };
}

/** Decode from disk and, where available, write to private browser storage. */
export async function compressVideo(file: File, options: {
  signal?: AbortSignal;
  onProgress?: (percent: number) => void;
} = {}): Promise<CompressVideoResult> {
  const { signal, onProgress } = options;
  signal?.throwIfAborted();
  const noop = async () => {};
  const early = browserCompressionSkip(file.size);
  if (early) return { file, dispose: noop, skipped: early };
  const media = await import("mediabunny");
  const input = new media.Input({ source: new media.BlobSource(file), formats: media.ALL_FORMATS });
  let directory: FileSystemDirectoryHandle | undefined;
  let handle: FileSystemFileHandle | undefined;
  let writable: FileSystemWritableFileStream | undefined;
  const temporaryName = `video-${crypto.randomUUID()}.mp4`;
  const dispose = async () => {
    await writable?.abort().catch(() => {});
    await directory?.removeEntry(temporaryName).catch(() => {});
  };
  let conversion: Conversion | undefined;
  let tooSlow = false;
  let watchdog: ReturnType<typeof setInterval> | undefined;
  const cancel = () => { void conversion?.cancel().catch(() => {}); };
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error("This file has no readable video track.");
    signal?.throwIfAborted();
    // A video that is already small gains nothing from a second encode.
    const duration = await input.computeDuration().catch(() => 0);
    if (duration > 0 && Math.min(track.displayWidth, track.displayHeight) <= BROWSER_VIDEO_MAX_SHORT_SIDE &&
      (file.size * 8) / duration <= ALREADY_SMALL_BITS_PER_SECOND) {
      return { file, dispose: noop, skipped: "already_small" };
    }
    // OPFS avoids holding a long compressed walkthrough in the phone's heap.
    try {
      directory = await navigator.storage.getDirectory();
      handle = await directory.getFileHandle(temporaryName, { create: true });
      writable = await handle.createWritable();
    } catch {
      await dispose();
      handle = undefined;
      writable = undefined;
    }
    if (!writable && file.size > MEMORY_TARGET_MAX_BYTES) {
      throw new Error("Device video workspace is unavailable. The original will upload and be compressed on the server.");
    }
    const target = writable ? new media.StreamTarget(writable) : new media.BufferTarget();
    const output = new media.Output({ format: new media.Mp4OutputFormat(), target });
    const size = browserTargetSize(track.displayWidth, track.displayHeight);
    // Cap the frame rate without inventing frames for slower sources.
    const sourceRate = await track.computePacketStats(120).then(stats => stats.averagePacketRate).catch(() => 0);
    const frameRate = sourceRate > BROWSER_VIDEO_FRAME_RATE + 1 ? BROWSER_VIDEO_FRAME_RATE : undefined;
    // Mono speech at 64 kb/s only where this browser can encode AAC; otherwise
    // the sound track is kept as recorded rather than risk losing it.
    const monoAac = await media.canEncodeAudio("aac", { numberOfChannels: 1, sampleRate: 48_000, bitrate: BROWSER_AUDIO_BITRATE }).catch(() => false);
    conversion = await media.Conversion.init({
      input, output,
      video: {
        width: size.width,
        height: size.height,
        fit: "contain", codec: "avc", bitrate: BROWSER_VIDEO_BITRATE,
        ...(frameRate ? { frameRate } : {}),
        forceTranscode: true,
      },
      ...(monoAac ? { audio: { codec: "aac" as const, bitrate: BROWSER_AUDIO_BITRATE, numberOfChannels: 1 } } : {}),
    });
    // Never silently drop an unsupported audio or video track from evidence.
    if (!conversion.isValid || conversion.discardedTracks.length > 0) {
      throw new Error("This browser cannot compress this video with all its tracks. Try an MP4 video or a newer browser.");
    }
    signal?.addEventListener("abort", cancel, { once: true });
    signal?.throwIfAborted();
    // Stop an encode that would take longer than sending the original: the
    // server compresses every video anyway.
    const allowanceMs = encodeAllowanceMs(duration);
    const startedAt = Date.now();
    let latestProgress = 0;
    const judge = () => {
      if (!tooSlow && encodeIsTooSlow(Date.now() - startedAt, latestProgress, allowanceMs)) {
        tooSlow = true;
        cancel();
      }
    };
    conversion.onProgress = (progress) => {
      latestProgress = progress;
      onProgress?.(Math.round(progress * 100));
      judge();
    };
    watchdog = setInterval(judge, ENCODE_CHECK_INTERVAL_MS);
    try {
      await conversion.execute();
    } catch (error) {
      if (tooSlow && !signal?.aborted) {
        await dispose();
        return { file, dispose: noop, skipped: "too_slow" };
      }
      throw error;
    }
    if (tooSlow && !signal?.aborted) {
      await dispose();
      return { file, dispose: noop, skipped: "too_slow" };
    }
    signal?.throwIfAborted();
    const blob = handle ? await handle.getFile() : new Blob([(target as InstanceType<typeof media.BufferTarget>).buffer!], { type: "video/mp4" });
    if (!blob.size) throw new Error("Video compression produced an empty file. Please retry.");
    const compressed = new File([blob], file.name.replace(/\.[^.]+$/, "") + ".mp4", { type: "video/mp4", lastModified: file.lastModified });
    return { file: compressed.size < file.size ? compressed : file, dispose };
  } catch (error) {
    await conversion?.cancel().catch(() => {});
    await dispose();
    throw error;
  } finally {
    if (watchdog) clearInterval(watchdog);
    signal?.removeEventListener("abort", cancel);
    input.dispose();
  }
}

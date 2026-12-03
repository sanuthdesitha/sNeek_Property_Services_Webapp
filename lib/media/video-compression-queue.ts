import "server-only";
import { randomUUID } from "crypto";
import { createReadStream, createWriteStream, promises as fs } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { pipeline } from "stream/promises";
import type { Readable } from "stream";
import { Prisma, VideoCompressionState } from "@prisma/client";
import { db } from "@/lib/db";
import { logger } from "@/lib/logger";
import { resolveS3 } from "@/lib/s3";
import { compressVideoToMp4, probeVideo, videoCompressionTargets, VideoTranscodeTimeout, type VideoCompressionTargets, type VideoProbe } from "./video-compression";

/**
 * Background compression of every uploaded video (2026-12-03).
 *
 * Upload routes queue a row (`enqueueVideoCompression`); the pg-boss job
 * `video-compression` (workers/boss.ts, every minute, single-flight) claims
 * rows one at a time with a lease and runs `processVideoCompressionQueue`.
 *
 * For each video: stream the stored object to a temporary file, probe it,
 * skip it when it is already small, transcode it, probe the result, and only
 * when the result is a playable H.264 video of the same duration and clearly
 * smaller, write it to storage at the SAME key (the existing rule of the direct
 * upload route; storage switches the object only once the new one is complete).
 * Otherwise the original is left untouched and the reason is recorded.
 * Temporary files are always removed, including those of an interrupted run.
 */

/** Attempts before a video is marked FAILED (an interrupted run counts as one). */
export const VIDEO_COMPRESSION_MAX_ATTEMPTS = 3;
/** Wait before attempt 2 and attempt 3. */
export const VIDEO_COMPRESSION_RETRY_DELAYS_MS = [10 * 60_000, 60 * 60_000] as const;
/** Already H.264, at most this short side and at most this bitrate: left as it is. */
export const SKIP_MAX_TOTAL_KBPS = 1_800;
/** The compressed copy must be below this share of the original to replace it. */
export const REPLACE_MAX_SIZE_RATIO = 0.95;
/** Durations must agree within the larger of these. */
export const DURATION_TOLERANCE_SECONDS = 1;
export const DURATION_TOLERANCE_RATIO = 0.02;
/** Time limit: this many seconds of encoding per second of video, plus a fixed allowance. */
export const TIME_LIMIT_PER_VIDEO_SECOND = 6;
export const TIME_LIMIT_MIN_MS = 10 * 60_000;
export const TIME_LIMIT_MAX_MS = 12 * 60 * 60_000;
/** When the duration cannot be read before encoding. */
export const TIME_LIMIT_UNKNOWN_DURATION_MS = 2 * 60 * 60_000;
/** One run of the worker job stops claiming new videos after this long (the next minute's run continues). */
export const RUN_BUDGET_MS = 50 * 60_000;
const TEMP_PREFIX = "sneek-video-";
const COMPRESSED_MARKER = "sneek-compressed";

/** Videos compressed at once by one worker. One by default: the production host is a small server. */
export function videoCompressionConcurrency(raw: string | undefined = process.env.VIDEO_COMPRESSION_CONCURRENCY): number {
  const value = Number(raw ?? "");
  return Number.isInteger(value) && value >= 1 && value <= 4 ? value : 1;
}

export function compressionTimeLimitMs(durationSeconds: number | null): number {
  if (!durationSeconds) return TIME_LIMIT_UNKNOWN_DURATION_MS;
  const ms = durationSeconds * TIME_LIMIT_PER_VIDEO_SECOND * 1000 + 5 * 60_000;
  return Math.min(TIME_LIMIT_MAX_MS, Math.max(TIME_LIMIT_MIN_MS, Math.round(ms)));
}

/** Why a video is left as it is, or null when it should be compressed. */
export function skipReason(probe: VideoProbe, bytes: number, targets: VideoCompressionTargets): string | null {
  if (!probe.hasVideo) return null;
  const shortSide = probe.width && probe.height ? Math.min(probe.width, probe.height) : null;
  if (probe.videoCodec !== "h264" || shortSide === null || shortSide > targets.maxShortSide || !probe.durationSeconds) return null;
  const kbps = (bytes * 8) / probe.durationSeconds / 1000;
  if (kbps > SKIP_MAX_TOTAL_KBPS) return null;
  return `Already small: H.264 at ${shortSide}p and about ${Math.round(kbps)} kb/s.`;
}

export type OutputVerdict = { replace: true } | { replace: false; state: "SKIPPED" | "FAILED"; reason: string };

/** Whether a compressed copy may replace the original. */
export function judgeCompressedOutput(input: VideoProbe, output: VideoProbe, inputBytes: number, outputBytes: number): OutputVerdict {
  if (!output.hasVideo || output.videoCodec !== "h264" || !output.width || !output.height) {
    return { replace: false, state: "FAILED", reason: "The compressed copy had no playable H.264 video. The original was kept." };
  }
  if (input.durationSeconds && output.durationSeconds) {
    const tolerance = Math.max(DURATION_TOLERANCE_SECONDS, input.durationSeconds * DURATION_TOLERANCE_RATIO);
    if (Math.abs(input.durationSeconds - output.durationSeconds) > tolerance) {
      return { replace: false, state: "FAILED", reason: `The compressed copy lasted ${output.durationSeconds.toFixed(1)} s instead of ${input.durationSeconds.toFixed(1)} s. The original was kept.` };
    }
  } else if (input.durationSeconds || !output.durationSeconds) {
    return { replace: false, state: "FAILED", reason: "The length of the compressed copy could not be checked. The original was kept." };
  }
  if (input.hasAudio && !output.hasAudio) {
    return { replace: false, state: "FAILED", reason: "The compressed copy lost its sound. The original was kept." };
  }
  if (outputBytes <= 0 || outputBytes >= inputBytes * REPLACE_MAX_SIZE_RATIO) {
    return { replace: false, state: "SKIPPED", reason: "Compression did not make this video meaningfully smaller. The original was kept." };
  }
  return { replace: true };
}

/** A failure that another attempt cannot fix. */
class PermanentCompressionError extends Error {}

function safeKey(key: string): boolean {
  return key.length <= 1000 && !/[\\\u0000- \u007f]/.test(key) && !key.split("/").some((part) => !part || part === "." || part === "..");
}

export interface EnqueueVideoInput {
  key: string;
  bytes?: number | null;
  contentType?: string | null;
  uploadedById?: string | null;
}

/**
 * Queue one stored video. Idempotent per key: a second call for the same key
 * changes nothing. Never throws: a queue write that fails is logged and the
 * upload still succeeds (the evidence route queues the same key again when
 * the video is attached).
 */
export async function enqueueVideoCompression(input: EnqueueVideoInput): Promise<boolean> {
  if (!safeKey(input.key)) return false;
  try {
    await db.videoCompression.createMany({
      data: [{
        s3Key: input.key,
        originalBytes: input.bytes && input.bytes > 0 ? BigInt(Math.round(input.bytes)) : null,
        originalContentType: input.contentType?.slice(0, 200) ?? null,
        uploadedById: input.uploadedById ?? null,
      }],
      skipDuplicates: true,
    });
    return true;
  } catch (error) {
    logger.warn({ err: error, key: input.key }, "Video compression could not be queued");
    return false;
  }
}

type ClaimedRow = { id: string; s3Key: string; attempts: number; originalBytes: bigint | null };

/** Claims the next due row (or one whose lease ran out after a restart). */
async function claimNext(now: Date): Promise<ClaimedRow | null> {
  const rows = await db.$queryRaw<ClaimedRow[]>(Prisma.sql`
    UPDATE "VideoCompression" SET "state" = 'RUNNING', "attempts" = "attempts" + 1,
      "leaseUntil" = ${new Date(now.getTime() + 30 * 60_000)}, "startedAt" = ${now}, "updatedAt" = ${now}
    WHERE "id" = (
      SELECT "id" FROM "VideoCompression"
      WHERE ("state" = 'PENDING' AND "nextAttemptAt" <= ${now}) OR ("state" = 'RUNNING' AND "leaseUntil" < ${now})
      ORDER BY "createdAt" ASC LIMIT 1 FOR UPDATE SKIP LOCKED
    )
    RETURNING "id", "s3Key", "attempts", "originalBytes"`);
  return rows[0] ?? null;
}

async function extendLease(id: string, until: Date): Promise<void> {
  await db.videoCompression.updateMany({ where: { id, state: VideoCompressionState.RUNNING }, data: { leaseUntil: until } });
}

/** True while this run still holds the row (no other worker took it over). */
async function stillLeased(id: string, attempts: number): Promise<boolean> {
  const count = await db.videoCompression.count({ where: { id, attempts, state: VideoCompressionState.RUNNING, leaseUntil: { gt: new Date() } } });
  return count === 1;
}

async function finish(id: string, attempts: number, data: Prisma.VideoCompressionUpdateManyMutationInput): Promise<void> {
  await db.videoCompression.updateMany({
    where: { id, attempts, state: VideoCompressionState.RUNNING },
    data: { ...data, leaseUntil: null, finishedAt: new Date() },
  });
}

/** Removes temporary folders of runs that are no longer active (an earlier crash or restart). */
export async function removeStaleTempFolders(activeIds: Set<string>, directory = tmpdir()): Promise<number> {
  let removed = 0;
  const entries = await fs.readdir(directory).catch(() => [] as string[]);
  for (const name of entries) {
    if (!name.startsWith(TEMP_PREFIX)) continue;
    const id = name.slice(TEMP_PREFIX.length).split("-")[0];
    if (activeIds.has(id)) continue;
    await fs.rm(join(directory, name), { recursive: true, force: true }).catch(() => undefined);
    removed++;
  }
  return removed;
}

type StorageClient = Awaited<ReturnType<typeof resolveS3>>["client"];

async function headStored(client: StorageClient, bucket: string, key: string) {
  try {
    return await client.headObject({ Bucket: bucket, Key: key }).promise();
  } catch (error) {
    const failure = error as { code?: string; statusCode?: number };
    if (failure.code === "NotFound" || failure.code === "NoSuchKey" || failure.statusCode === 404) {
      throw new PermanentCompressionError("The stored video was not found.");
    }
    throw error;
  }
}

async function downloadTo(client: StorageClient, bucket: string, key: string, etag: string | undefined, path: string): Promise<number> {
  const source = client.getObject({ Bucket: bucket, Key: key, ...(etag ? { IfMatch: etag } : {}) }).createReadStream() as Readable;
  await pipeline(source, createWriteStream(path));
  return (await fs.stat(path)).size;
}

export interface VideoCompressionRunResult {
  processed: number;
  done: number;
  skipped: number;
  failed: number;
  retried: number;
}

async function processOne(row: ClaimedRow, targets: VideoCompressionTargets, activeIds: Set<string>, result: VideoCompressionRunResult): Promise<void> {
  const folder = join(tmpdir(), `${TEMP_PREFIX}${row.id}-${randomUUID()}`);
  activeIds.add(row.id);
  const started = Date.now();
  try {
    if (row.attempts > VIDEO_COMPRESSION_MAX_ATTEMPTS) {
      await finish(row.id, row.attempts, { state: VideoCompressionState.FAILED, reason: `Compression was interrupted ${VIDEO_COMPRESSION_MAX_ATTEMPTS} times (server restarts or time limits). The original was kept.` });
      result.failed++;
      return;
    }
    await fs.mkdir(folder, { recursive: true });
    const { client, bucket } = await resolveS3();
    const head = await headStored(client, bucket, row.s3Key);
    const storedBytes = Number(head.ContentLength ?? 0);
    if (!storedBytes) throw new PermanentCompressionError("The stored video is empty.");
    if (head.Metadata?.[COMPRESSED_MARKER] === "1") {
      await finish(row.id, row.attempts, { state: VideoCompressionState.SKIPPED, reason: "Already compressed by this system.", finalBytes: BigInt(storedBytes) });
      result.skipped++;
      return;
    }
    await db.videoCompression.updateMany({
      where: { id: row.id },
      data: { originalBytes: row.originalBytes ?? BigInt(storedBytes), originalContentType: head.ContentType?.slice(0, 200) ?? undefined },
    });
    // Long enough to download a large original at a slow 2 MB/s.
    await extendLease(row.id, new Date(Date.now() + 30 * 60_000 + Math.ceil(storedBytes / (2 * 1024 * 1024)) * 1000));

    const inputPath = join(folder, "input");
    const outputPath = join(folder, "output.mp4");
    const downloaded = await downloadTo(client, bucket, row.s3Key, head.ETag, inputPath);
    if (downloaded !== storedBytes) throw new Error("The stored video changed while it was being read.");

    const input = await probeVideo(inputPath).catch(() => null);
    if (!input || !input.hasVideo) throw new PermanentCompressionError("The stored file could not be read as a video. The original was kept.");
    await db.videoCompression.updateMany({
      where: { id: row.id },
      data: { durationSeconds: input.durationSeconds, width: input.width, height: input.height },
    });
    const skip = skipReason(input, storedBytes, targets);
    if (skip) {
      await finish(row.id, row.attempts, { state: VideoCompressionState.SKIPPED, reason: skip, finalBytes: BigInt(storedBytes) });
      result.skipped++;
      return;
    }

    const timeLimitMs = compressionTimeLimitMs(input.durationSeconds);
    await extendLease(row.id, new Date(Date.now() + timeLimitMs + 30 * 60_000));
    const encoded = await compressVideoToMp4(inputPath, outputPath, { targets, timeoutMs: timeLimitMs, creationTime: input.creationTime });
    const outputBytes = (await fs.stat(outputPath)).size;
    const output = await probeVideo(outputPath).catch(() => null);
    const verdict = output
      ? judgeCompressedOutput(input, output, storedBytes, outputBytes)
      : { replace: false as const, state: "FAILED" as const, reason: "The compressed copy could not be read back. The original was kept." };
    if (!verdict.replace) {
      await finish(row.id, row.attempts, { state: verdict.state, reason: verdict.reason, finalBytes: BigInt(storedBytes), cpuSeconds: encoded.cpuSeconds });
      if (verdict.state === "SKIPPED") result.skipped++; else result.failed++;
      return;
    }

    // Switch only while the original is exactly the file that was compressed
    // and no other worker has taken this video over.
    const before = await headStored(client, bucket, row.s3Key);
    if (before.ETag !== head.ETag || Number(before.ContentLength ?? 0) !== storedBytes) {
      await finish(row.id, row.attempts, { state: VideoCompressionState.SKIPPED, reason: "The stored video changed while it was being compressed. It was left as it is.", finalBytes: BigInt(Number(before.ContentLength ?? storedBytes)) });
      result.skipped++;
      return;
    }
    if (!(await stillLeased(row.id, row.attempts))) {
      logger.warn({ key: row.s3Key }, "Video compression lease lost before replacing; another run owns it");
      return;
    }
    // Storage makes the new object visible only once the whole upload has
    // completed, so readers see the full original or the full compressed copy.
    await client.upload(
      {
        Bucket: bucket,
        Key: row.s3Key,
        Body: createReadStream(outputPath),
        ContentType: "video/mp4",
        Metadata: { [COMPRESSED_MARKER]: "1", "original-bytes": String(storedBytes) },
      },
      { partSize: 16 * 1024 * 1024, queueSize: 2 },
    ).promise();
    const after = await headStored(client, bucket, row.s3Key);
    if (Number(after.ContentLength ?? 0) !== outputBytes) throw new Error("Storage did not confirm the compressed video.");
    await finish(row.id, row.attempts, { state: VideoCompressionState.DONE, reason: null, finalBytes: BigInt(outputBytes), cpuSeconds: encoded.cpuSeconds });
    result.done++;
    logger.info({ key: row.s3Key, from: storedBytes, to: outputBytes, cpuSeconds: encoded.cpuSeconds, ms: Date.now() - started }, "Video compressed");
  } catch (error) {
    const message = error instanceof PermanentCompressionError || error instanceof VideoTranscodeTimeout
      ? error.message
      : "Compression failed on the server. The original was kept.";
    const permanent = error instanceof PermanentCompressionError;
    if (!permanent && row.attempts < VIDEO_COMPRESSION_MAX_ATTEMPTS) {
      const delay = VIDEO_COMPRESSION_RETRY_DELAYS_MS[Math.min(row.attempts - 1, VIDEO_COMPRESSION_RETRY_DELAYS_MS.length - 1)];
      await db.videoCompression.updateMany({
        where: { id: row.id, attempts: row.attempts, state: VideoCompressionState.RUNNING },
        data: { state: VideoCompressionState.PENDING, reason: message, leaseUntil: null, nextAttemptAt: new Date(Date.now() + delay) },
      }).catch(() => undefined);
      result.retried++;
    } else {
      await finish(row.id, row.attempts, { state: VideoCompressionState.FAILED, reason: message }).catch(() => undefined);
      result.failed++;
    }
    logger.warn({ err: error, key: row.s3Key, attempt: row.attempts }, "Video compression did not finish; original kept");
  } finally {
    result.processed++;
    activeIds.delete(row.id);
    await fs.rm(folder, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * pg-boss `video-compression`: claims and compresses videos one at a time
 * (VIDEO_COMPRESSION_CONCURRENCY, default 1) until none are due or the run
 * budget is spent. Safe to run after a restart: an interrupted video's lease
 * runs out and it is claimed again, at most three attempts in all.
 */
export async function processVideoCompressionQueue(options: { budgetMs?: number; concurrency?: number } = {}): Promise<VideoCompressionRunResult> {
  const budgetMs = options.budgetMs ?? RUN_BUDGET_MS;
  const concurrency = options.concurrency ?? videoCompressionConcurrency();
  const targets = videoCompressionTargets();
  const started = Date.now();
  const activeIds = new Set<string>();
  const result: VideoCompressionRunResult = { processed: 0, done: 0, skipped: 0, failed: 0, retried: 0 };
  const running = await db.videoCompression.findMany({
    where: { state: VideoCompressionState.RUNNING, leaseUntil: { gt: new Date() } },
    select: { id: true },
  });
  await removeStaleTempFolders(new Set(running.map((row) => row.id)));
  const lane = async () => {
    while (Date.now() - started < budgetMs) {
      const row = await claimNext(new Date());
      if (!row) return;
      await processOne(row, targets, activeIds, result);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, lane));
  return result;
}

/** Compression facts for stored keys, for office screens. Sizes as numbers (bytes). */
export interface VideoCompressionSummary {
  state: VideoCompressionState;
  originalBytes: number | null;
  finalBytes: number | null;
  reason: string | null;
}

export async function videoCompressionByKeys(keys: string[]): Promise<Map<string, VideoCompressionSummary>> {
  const unique = Array.from(new Set(keys.filter(Boolean))).slice(0, 500);
  if (!unique.length) return new Map();
  const rows = await db.videoCompression.findMany({
    where: { s3Key: { in: unique } },
    select: { s3Key: true, state: true, originalBytes: true, finalBytes: true, reason: true },
  });
  return new Map(rows.map((row) => [row.s3Key, {
    state: row.state,
    originalBytes: row.originalBytes === null ? null : Number(row.originalBytes),
    finalBytes: row.finalBytes === null ? null : Number(row.finalBytes),
    reason: row.reason,
  }]));
}

/** True when `key` was replaced by its compressed copy and the original had exactly `bytes`. */
export async function wasCompressedFrom(key: string, bytes: number): Promise<boolean> {
  const row = await db.videoCompression.findUnique({ where: { s3Key: key }, select: { state: true, originalBytes: true } });
  return row?.state === VideoCompressionState.DONE && row.originalBytes !== null && Number(row.originalBytes) === bytes;
}

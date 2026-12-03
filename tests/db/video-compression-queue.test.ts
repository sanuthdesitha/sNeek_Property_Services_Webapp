// @vitest-environment node
/**
 * Background video compression on PostgreSQL with real ffmpeg (2026-12-03):
 * a successful transcode replaces the stored object only after its probe
 * passes; a copy that is not smaller or not playable keeps the original;
 * failures are retried at most three times; an already-small video is
 * skipped; an interrupted run is claimed again after its lease; temporary
 * files are always removed.
 * Run with SNEEK_TEST_DATABASE_URL pointing at a migrated disposable database.
 */
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type StoredObject = { body: Buffer; etag: string; contentType: string; metadata: Record<string, string> };

const m = vi.hoisted(() => ({
  client: null as unknown as PrismaClient,
  objects: new Map<string, StoredObject>(),
  compressOverride: null as null | ((input: string, output: string) => Promise<void>),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/db", () => ({
  db: new Proxy({}, {
    get(_target, key) {
      const value = (m.client as unknown as Record<string | symbol, unknown>)[key];
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(m.client) : value;
    },
  }),
}));

function etagOf(body: Buffer) { return `"${createHash("md5").update(body).digest("hex")}"`; }
function notFound() { return Object.assign(new Error("NotFound"), { code: "NotFound", statusCode: 404 }); }

vi.mock("@/lib/s3", () => ({
  resolveS3: async () => ({
    bucket: "test",
    client: {
      headObject: ({ Key }: { Key: string }) => ({
        promise: async () => {
          const object = m.objects.get(Key);
          if (!object) throw notFound();
          return { ContentLength: object.body.length, ETag: object.etag, ContentType: object.contentType, Metadata: object.metadata };
        },
      }),
      getObject: ({ Key, IfMatch }: { Key: string; IfMatch?: string }) => ({
        createReadStream: () => {
          const object = m.objects.get(Key);
          if (!object) return new Readable({ read() { this.destroy(notFound()); } });
          if (IfMatch && IfMatch !== object.etag) return new Readable({ read() { this.destroy(Object.assign(new Error("PreconditionFailed"), { code: "PreconditionFailed" })); } });
          return Readable.from([object.body]);
        },
      }),
      upload: (params: { Key: string; Body: Readable; ContentType: string; Metadata: Record<string, string> }) => ({
        promise: async () => {
          const chunks: Buffer[] = [];
          for await (const chunk of params.Body) chunks.push(Buffer.from(chunk));
          const body = Buffer.concat(chunks);
          m.objects.set(params.Key, { body, etag: etagOf(body), contentType: params.ContentType, metadata: params.Metadata ?? {} });
          return {};
        },
      }),
    },
  }),
}));

vi.mock("@/lib/media/video-compression", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/media/video-compression")>();
  return {
    ...actual,
    compressVideoToMp4: async (input: string, output: string, options: Parameters<typeof actual.compressVideoToMp4>[2]) => {
      if (m.compressOverride) {
        await m.compressOverride(input, output);
        return { outputPath: output, stderr: "", cpuSeconds: null };
      }
      return actual.compressVideoToMp4(input, output, options);
    },
  };
});

import { enqueueVideoCompression, processVideoCompressionQueue, wasCompressedFrom } from "@/lib/media/video-compression-queue";
import { ffmpegExecutable, probeVideo } from "@/lib/media/video-compression";

const url = process.env.SNEEK_TEST_DATABASE_URL;
const tag = `vcq-${randomUUID().slice(0, 8)}`;
const work = mkdtempSync(join(tmpdir(), "vcq-media-"));
const scratch = mkdtempSync(join(tmpdir(), "vcq-tmp-"));
const previousTmp = process.env.TMPDIR;
const media: Record<string, Buffer> = {};

function makeVideo(name: string, args: string[]) {
  const path = join(work, `${name}.mp4`);
  execFileSync(ffmpegExecutable(), ["-hide_banner", "-loglevel", "error", "-y", ...args, path]);
  media[name] = readFileSync(path);
}

function store(key: string, body: Buffer) {
  m.objects.set(key, { body, etag: etagOf(body), contentType: "video/quicktime", metadata: {} });
}

async function row(key: string) {
  return m.client.videoCompression.findUniqueOrThrow({ where: { s3Key: key } });
}

function leftoverTempFolders() {
  return readdirSync(scratch).filter((name) => name.startsWith("sneek-video-"));
}

describe.skipIf(!url)("video compression queue", () => {
  beforeAll(async () => {
    m.client = new PrismaClient({ datasources: { db: { url } } });
    process.env.TMPDIR = scratch;
    // 1080p at a high bitrate with stereo sound: a typical phone original.
    makeVideo("big", ["-f", "lavfi", "-i", "testsrc2=duration=3:size=1920x1080:rate=30", "-f", "lavfi", "-i", "sine=frequency=440:duration=3",
      "-c:v", "libx264", "-preset", "ultrafast", "-crf", "10", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-ac", "2"]);
    // 640x360 at a low bitrate: already small.
    makeVideo("small", ["-f", "lavfi", "-i", "color=c=gray:duration=3:size=640x360:rate=24", "-c:v", "libx264", "-crf", "35", "-pix_fmt", "yuv420p"]);
  }, 120_000);
  beforeEach(async () => {
    m.objects.clear();
    m.compressOverride = null;
    await m.client.videoCompression.deleteMany({});
  });
  afterAll(async () => {
    await m.client?.videoCompression.deleteMany({});
    await m.client?.$disconnect();
    if (previousTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = previousTmp;
    rmSync(work, { recursive: true, force: true });
    rmSync(scratch, { recursive: true, force: true });
  });

  it("compresses a large video to a smaller 720p H.264 file at the same key, after checking it", async () => {
    const key = `forms/${tag}/a/cleaner/walk.mov`;
    store(key, media.big);
    expect(await enqueueVideoCompression({ key, bytes: media.big.length, contentType: "video/quicktime", uploadedById: "cleaner" })).toBe(true);
    expect(await enqueueVideoCompression({ key, bytes: 1 })).toBe(true); // idempotent: the first row is kept
    const result = await processVideoCompressionQueue();
    expect(result).toMatchObject({ processed: 1, done: 1, failed: 0 });
    const saved = await row(key);
    expect(saved.state).toBe("DONE");
    expect(Number(saved.originalBytes)).toBe(media.big.length);
    const stored = m.objects.get(key)!;
    expect(Number(saved.finalBytes)).toBe(stored.body.length);
    expect(stored.body.length).toBeLessThan(media.big.length * 0.95);
    expect(stored.contentType).toBe("video/mp4");
    expect(stored.metadata["sneek-compressed"]).toBe("1");
    const outPath = join(work, "stored.mp4");
    writeFileSync(outPath, stored.body);
    const probe = await probeVideo(outPath);
    expect(probe).toMatchObject({ hasVideo: true, hasAudio: true, videoCodec: "h264", width: 1280, height: 720 });
    expect(Math.abs((probe.durationSeconds ?? 0) - 3)).toBeLessThan(0.5);
    expect(await wasCompressedFrom(key, media.big.length)).toBe(true);
    expect(await wasCompressedFrom(key, media.big.length + 1)).toBe(false);
    expect(leftoverTempFolders()).toEqual([]);
  }, 120_000);

  it("skips a video that is already small and leaves it untouched", async () => {
    const key = `forms/${tag}/b/cleaner/small.mp4`;
    store(key, media.small);
    await enqueueVideoCompression({ key });
    await processVideoCompressionQueue();
    const saved = await row(key);
    expect(saved.state).toBe("SKIPPED");
    expect(saved.reason).toMatch(/Already small/);
    expect(m.objects.get(key)!.body.equals(media.small)).toBe(true);
    expect(leftoverTempFolders()).toEqual([]);
  }, 60_000);

  it("keeps the original when the compressed copy is not smaller", async () => {
    const key = `forms/${tag}/c/cleaner/walk.mov`;
    store(key, media.big);
    m.compressOverride = async (input, output) => { writeFileSync(output, readFileSync(input)); };
    await enqueueVideoCompression({ key });
    await processVideoCompressionQueue();
    const saved = await row(key);
    expect(saved.state).toBe("SKIPPED");
    expect(saved.reason).toMatch(/not make this video meaningfully smaller/);
    expect(m.objects.get(key)!.body.equals(media.big)).toBe(true);
  }, 60_000);

  it("keeps the original when the compressed copy is not a playable video", async () => {
    const key = `forms/${tag}/d/cleaner/walk.mov`;
    store(key, media.big);
    m.compressOverride = async (_input, output) => { writeFileSync(output, Buffer.from("not a video")); };
    await enqueueVideoCompression({ key });
    await processVideoCompressionQueue();
    const saved = await row(key);
    expect(saved.state).toBe("FAILED");
    expect(saved.reason).toMatch(/original was kept/);
    expect(m.objects.get(key)!.body.equals(media.big)).toBe(true);
    expect(leftoverTempFolders()).toEqual([]);
  }, 60_000);

  it("retries a failed transcode at most three times, then records the failure", async () => {
    const key = `forms/${tag}/e/cleaner/walk.mov`;
    store(key, media.big);
    m.compressOverride = async () => { throw new Error("ffmpeg exited with code 137"); };
    await enqueueVideoCompression({ key });
    for (const expected of ["PENDING", "PENDING", "FAILED"] as const) {
      const result = await processVideoCompressionQueue();
      expect(result.processed).toBe(1);
      const saved = await row(key);
      expect(saved.state).toBe(expected);
      if (expected === "PENDING") {
        expect(saved.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 5 * 60_000);
        // Not due yet: a run now does nothing.
        expect((await processVideoCompressionQueue()).processed).toBe(0);
        await m.client.videoCompression.update({ where: { s3Key: key }, data: { nextAttemptAt: new Date(Date.now() - 1000) } });
      }
    }
    const saved = await row(key);
    expect(saved.attempts).toBe(3);
    expect(saved.reason).toBe("Compression failed on the server. The original was kept.");
    expect(m.objects.get(key)!.body.equals(media.big)).toBe(true);
    expect(leftoverTempFolders()).toEqual([]);
  }, 60_000);

  it("claims an interrupted run again after its lease and gives up after three interruptions", async () => {
    const resumed = `forms/${tag}/f/cleaner/walk.mov`;
    const exhausted = `forms/${tag}/g/cleaner/walk.mov`;
    store(resumed, media.big);
    store(exhausted, media.big);
    const expired = new Date(Date.now() - 60_000);
    const stale = await m.client.videoCompression.create({ data: { s3Key: resumed, state: "RUNNING", attempts: 1, leaseUntil: expired } });
    await m.client.videoCompression.create({ data: { s3Key: exhausted, state: "RUNNING", attempts: 3, leaseUntil: expired, createdAt: new Date(Date.now() - 3_600_000) } });
    // A temporary folder left by the crashed run is removed.
    mkdirSync(join(scratch, `sneek-video-${stale.id}-crashed`), { recursive: true });
    writeFileSync(join(scratch, `sneek-video-${stale.id}-crashed`, "input"), "partial");
    const result = await processVideoCompressionQueue();
    expect(result.processed).toBe(2);
    expect((await row(exhausted)).state).toBe("FAILED");
    expect((await row(exhausted)).reason).toMatch(/interrupted 3 times/);
    expect(m.objects.get(exhausted)!.body.equals(media.big)).toBe(true);
    const done = await row(resumed);
    expect(done.state).toBe("DONE");
    expect(done.attempts).toBe(2);
    expect(leftoverTempFolders()).toEqual([]);
  }, 120_000);

  it("does not replace a video that changed while it was being compressed", async () => {
    const key = `forms/${tag}/h/cleaner/walk.mov`;
    store(key, media.big);
    const { compressVideoToMp4: real } = await vi.importActual<typeof import("@/lib/media/video-compression")>("@/lib/media/video-compression");
    m.compressOverride = async (input, output) => {
      await real(input, output);
      store(key, media.small);
    };
    await enqueueVideoCompression({ key });
    await processVideoCompressionQueue();
    const saved = await row(key);
    expect(saved.state).toBe("SKIPPED");
    expect(saved.reason).toMatch(/changed while it was being compressed/);
    expect(m.objects.get(key)!.body.equals(media.small)).toBe(true);
  }, 120_000);

  it("records a missing stored video as failed without retrying", async () => {
    const key = `forms/${tag}/i/cleaner/gone.mov`;
    await enqueueVideoCompression({ key });
    await processVideoCompressionQueue();
    const saved = await row(key);
    expect(saved).toMatchObject({ state: "FAILED", attempts: 1, reason: "The stored video was not found." });
  });
});

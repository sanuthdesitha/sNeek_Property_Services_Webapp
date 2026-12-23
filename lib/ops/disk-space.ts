import "server-only";
/**
 * Free disk space on the server (2026-12-21). Owner report: uploads failing
 * everywhere, "maybe the site uses too much space". Nothing in the app showed
 * the disk, so a full disk (old Docker images from each deploy, video
 * compression temp files, database growth) could only be guessed at.
 *
 * Reads only. A path that cannot be measured is reported as unreadable, never
 * as zero or as plenty.
 */
import { statfs } from "node:fs/promises";
import { tmpdir } from "node:os";
import { diskSpaceLevel, type DiskReading } from "./disk-space-rules";

export type { DiskReading } from "./disk-space-rules";

type DiskTarget = { label: string; path: string };

/** The app's own folder (the server disk in a container) and the temp folder video work uses. */
function diskTargets(): DiskTarget[] {
  const targets: DiskTarget[] = [{ label: "Server disk", path: process.cwd() }];
  const temp = tmpdir();
  if (temp && temp !== process.cwd()) targets.push({ label: "Temporary files", path: temp });
  return targets;
}

async function readOne(target: DiskTarget): Promise<DiskReading> {
  try {
    const stats = await statfs(target.path);
    const blockSize = Number(stats.bsize);
    const totalBytes = Number(stats.blocks) * blockSize;
    // bavail: space an unprivileged process (the app runs as `node`) may use.
    const freeBytes = Number(stats.bavail) * blockSize;
    if (!Number.isFinite(totalBytes) || totalBytes <= 0 || !Number.isFinite(freeBytes) || freeBytes < 0) {
      return { label: target.label, readable: false, freeMB: null, totalMB: null, level: "unknown" };
    }
    const freeMB = Math.floor(freeBytes / (1024 * 1024));
    const totalMB = Math.floor(totalBytes / (1024 * 1024));
    return { label: target.label, readable: true, freeMB, totalMB, level: diskSpaceLevel(freeMB, totalMB) };
  } catch {
    return { label: target.label, readable: false, freeMB: null, totalMB: null, level: "unknown" };
  }
}

/** Distinct filesystems only: the temp folder is usually on the server disk. */
export async function readDiskSpace(): Promise<DiskReading[]> {
  const readings = await Promise.all(diskTargets().map(readOne));
  const seen = new Set<string>();
  return readings.filter((reading) => {
    if (!reading.readable) return true;
    const signature = `${reading.totalMB}:${reading.freeMB}`;
    if (seen.has(signature)) return false;
    seen.add(signature);
    return true;
  });
}

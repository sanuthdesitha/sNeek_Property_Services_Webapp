/**
 * Thresholds for server disk space (2026-12-21). Pure, so the screen, the
 * support summary and the tests share one rule.
 *
 * - critical: under 1 GB or under 5% free. Uploads, video compression and
 *   database writes start failing around here.
 * - low: under 3 GB or under 10% free. Still working, but one more deploy or a
 *   few long videos can fill it.
 */
export type DiskLevel = "ok" | "low" | "critical" | "unknown";

export type DiskReading = {
  label: string;
  readable: boolean;
  freeMB: number | null;
  totalMB: number | null;
  level: DiskLevel;
};

export const DISK_CRITICAL_FREE_MB = 1024;
export const DISK_CRITICAL_FREE_RATIO = 0.05;
export const DISK_LOW_FREE_MB = 3 * 1024;
export const DISK_LOW_FREE_RATIO = 0.1;

export function diskSpaceLevel(freeMB: number, totalMB: number): DiskLevel {
  if (!Number.isFinite(freeMB) || !Number.isFinite(totalMB) || totalMB <= 0 || freeMB < 0) return "unknown";
  const ratio = freeMB / totalMB;
  if (freeMB < DISK_CRITICAL_FREE_MB || ratio < DISK_CRITICAL_FREE_RATIO) return "critical";
  if (freeMB < DISK_LOW_FREE_MB || ratio < DISK_LOW_FREE_RATIO) return "low";
  return "ok";
}

/** "12.4 GB" or "850 MB". */
export function formatMegabytes(mb: number): string {
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}

/** "4.2 GB free of 80.0 GB", or why it is not known. */
export function describeDiskReading(reading: DiskReading): string {
  if (!reading.readable || reading.freeMB === null || reading.totalMB === null) return "could not be measured";
  return `${formatMegabytes(reading.freeMB)} free of ${formatMegabytes(reading.totalMB)}`;
}

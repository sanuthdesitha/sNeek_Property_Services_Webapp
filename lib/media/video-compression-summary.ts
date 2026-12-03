/**
 * Plain summary of background video compression for office screens
 * (2026-12-03). Pure module: safe for client components.
 */
export type VideoCompressionStateName = "PENDING" | "RUNNING" | "DONE" | "SKIPPED" | "FAILED";

export interface VideoCompressionItem {
  /** Null when no compression record exists (uploaded before 2026-12-03). */
  state: VideoCompressionStateName | null;
  originalBytes: number | null;
  finalBytes: number | null;
  reason: string | null;
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** One line, or null when there are no videos with a record. */
export function describeVideoCompression(items: VideoCompressionItem[]): string | null {
  const known = items.filter((item) => item.state !== null);
  if (!known.length) return null;
  const done = known.filter((item) => item.state === "DONE");
  const waiting = known.filter((item) => item.state === "PENDING" || item.state === "RUNNING").length;
  const kept = known.filter((item) => item.state === "SKIPPED").length;
  const failed = known.filter((item) => item.state === "FAILED").length;
  const parts: string[] = [];
  if (done.length) {
    const before = done.reduce((sum, item) => sum + (item.originalBytes ?? 0), 0);
    const after = done.reduce((sum, item) => sum + (item.finalBytes ?? 0), 0);
    parts.push(before > 0 && after > 0 ? `${done.length} compressed (${formatBytes(before)} → ${formatBytes(after)})` : `${done.length} compressed`);
  }
  if (waiting) parts.push(`${waiting} waiting to be compressed`);
  if (kept) parts.push(`${kept} kept as uploaded (already small)`);
  if (failed) parts.push(`${failed} not compressed (original kept)`);
  return `Videos: ${parts.join(" · ")}.`;
}

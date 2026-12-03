/**
 * Keep the clock-in location answer for the replay that follows a server
 * question (start briefing, off-site reason, another active job) so the
 * cleaner is not asked for a location — and made to wait for GPS again — a
 * second time (walk finding F9, 2026-12-03).
 *
 * The kept answer is exactly what the location gate returned: a real fix, or
 * the cleaner's "no fix" answer with its reason. It is reused only for the
 * SAME job and only within a short window; nothing is ever invented, and the
 * server still judges the fix it is sent.
 */
export const START_LOCATION_REUSE_MS = 2 * 60 * 1000;

export type StartLocationAnswer<T> = { jobId: string; at: number; value: T };

export function keepStartLocation<T>(jobId: string, value: T, now: number): StartLocationAnswer<T> {
  return { jobId, at: now, value };
}

/** The kept answer when it belongs to this job and is still fresh; else null. */
export function reusableStartLocation<T>(
  kept: StartLocationAnswer<T> | null,
  jobId: string,
  now: number,
  maxAgeMs: number = START_LOCATION_REUSE_MS,
): T | null {
  if (!kept) return null;
  if (kept.jobId !== jobId) return null;
  const age = now - kept.at;
  if (!Number.isFinite(age) || age < 0 || age > maxAgeMs) return null;
  return kept.value;
}

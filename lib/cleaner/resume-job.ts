import { JobStatus } from "@prisma/client";

/**
 * Which job the cleaner portal's "Resume job" strip offers (walk finding F12,
 * 2026-12-03). It used to follow the GPS tracking window, which ignores a
 * clock left running from an earlier day and so could offer an en-route job
 * with "Your clock: stopped" while the cleaner's clock was running on another.
 *
 * Order: a job with THIS cleaner's clock running (latest start first), else a
 * paused job, else an en-route job, else any other tracked job (latest
 * update first). The strip itself hides when the cleaner is viewing that job.
 * Tracking (whether the GPS runs) is decided separately and is unchanged.
 */
export type ResumeCandidate = {
  id: string;
  status: JobStatus | string;
  updatedAt: Date;
  /** Start of this cleaner's open time log on the job, when one is open. */
  openLogStartedAt: Date | null;
};

function rank(candidate: ResumeCandidate): number {
  if (candidate.openLogStartedAt) return 0;
  if (candidate.status === JobStatus.PAUSED) return 1;
  if (candidate.status === JobStatus.EN_ROUTE) return 2;
  return 3;
}

function recency(candidate: ResumeCandidate): number {
  return (candidate.openLogStartedAt ?? candidate.updatedAt).getTime();
}

export function pickResumeJob<T extends ResumeCandidate>(candidates: readonly T[]): T | null {
  let best: T | null = null;
  for (const candidate of candidates) {
    if (!best) {
      best = candidate;
      continue;
    }
    const byRank = rank(candidate) - rank(best);
    if (byRank < 0 || (byRank === 0 && recency(candidate) > recency(best))) best = candidate;
  }
  return best;
}

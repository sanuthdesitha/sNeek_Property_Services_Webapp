/**
 * QA inspections finished BEFORE the cleaner submitted (owner request
 * 2026-12-22: "enable QA inspectors to start inspection even if the job wasn't
 * submitted by the cleaner").
 *
 * Starting early is decided in ./inspection-gate. This module decides what
 * SUBMITTING such an inspection may do to the job:
 *
 *  - The review, grades, photos, damage and rework are recorded straight away.
 *  - Job.status is NOT touched. Moving it to COMPLETED or QA_REVIEW would close
 *    a clean nobody finished and lock the cleaner out of their own form.
 *  - The review carries an `earlyInspection` marker. When the cleaner submits,
 *    `settleEarlyInspection` applies the recorded result once, in the cleaner's
 *    own transaction.
 */
import { JobStatus, type Prisma } from "@prisma/client";
import { applyJobRotationCompletion } from "@/lib/accountability/rotation";

/** The cleaner has filed the form (or the job was inspected before). */
const SUBMITTED_STATUSES: readonly string[] = [JobStatus.SUBMITTED, JobStatus.QA_REVIEW, JobStatus.COMPLETED];

/** The clean is still open: planned, running, paused or waiting. */
const OPEN_CLEAN_STATUSES: readonly string[] = [
  JobStatus.UNASSIGNED,
  JobStatus.OFFERED,
  JobStatus.ASSIGNED,
  JobStatus.EN_ROUTE,
  JobStatus.IN_PROGRESS,
  JobStatus.PAUSED,
  JobStatus.WAITING_CONTINUATION_APPROVAL,
];

/** A QA result may set this job's status: the clean itself is finished. */
export function qaResultMayMoveJob(status: string | null | undefined): boolean {
  return SUBMITTED_STATUSES.includes(String(status ?? ""));
}

export type InspectionSubmitDecision =
  | { outcome: "NORMAL" }
  | { outcome: "EARLY" }
  | { outcome: "REASON_REQUIRED"; message: string }
  | { outcome: "LOCKED"; message: string };

/** May this inspection be submitted now, and may it move the job? */
export function decideInspectionSubmit(input: {
  status: string;
  earlyStartReason?: string | null;
  hasSubmission?: boolean;
}): InspectionSubmitDecision {
  if (qaResultMayMoveJob(input.status)) return { outcome: "NORMAL" };
  if (!OPEN_CLEAN_STATUSES.includes(input.status)) {
    return {
      outcome: "LOCKED",
      message: `This job is ${input.status.replace(/_/g, " ").toLowerCase()} and can't be inspected.`,
    };
  }
  if (input.earlyStartReason?.trim() || input.hasSubmission) return { outcome: "EARLY" };
  return {
    outcome: "REASON_REQUIRED",
    message: "The cleaner has not submitted their form yet. Use Start inspection now and say why, then submit again.",
  };
}

export type EarlyInspectionMark = {
  /** Job.status when the inspection was submitted. */
  jobStatus: string;
  inspectedAt: string;
  /** A rework was requested, so a pass must not close the job. */
  reworkRequested: boolean;
  /** Set once the result was applied to the job (or a reset made it stale). */
  settledAt?: string;
  settledBy?: "CLEANER_SUBMISSION" | "JOB_RESET";
};

export function readEarlyInspectionMark(flags: unknown): EarlyInspectionMark | null {
  if (!flags || typeof flags !== "object" || Array.isArray(flags)) return null;
  const mark = (flags as Record<string, unknown>).earlyInspection;
  if (!mark || typeof mark !== "object" || Array.isArray(mark)) return null;
  const { jobStatus, inspectedAt, reworkRequested, settledAt, settledBy } = mark as Record<string, unknown>;
  if (typeof jobStatus !== "string" || typeof inspectedAt !== "string") return null;
  return {
    jobStatus,
    inspectedAt,
    reworkRequested: reworkRequested === true,
    ...(typeof settledAt === "string" ? { settledAt } : {}),
    ...(settledBy === "CLEANER_SUBMISSION" || settledBy === "JOB_RESET" ? { settledBy } : {}),
  };
}

type OpenEarlyReview = { id: string; score: number; passed: boolean; flags: Prisma.JsonObject; mark: EarlyInspectionMark };

async function findUnsettledEarlyReview(tx: Prisma.TransactionClient, jobId: string): Promise<OpenEarlyReview | null> {
  const review = await tx.qAReview.findFirst({
    where: { jobId, kind: "QA" },
    orderBy: { createdAt: "desc" },
    select: { id: true, score: true, passed: true, flags: true },
  });
  const mark = readEarlyInspectionMark(review?.flags);
  if (!review || !mark || mark.settledAt) return null;
  return { ...review, flags: review.flags as Prisma.JsonObject, mark };
}

async function closeMark(tx: Prisma.TransactionClient, review: OpenEarlyReview, settledBy: "CLEANER_SUBMISSION" | "JOB_RESET", now: Date) {
  await tx.qAReview.update({
    where: { id: review.id },
    data: { flags: { ...review.flags, earlyInspection: { ...review.mark, settledAt: now.toISOString(), settledBy } } },
  });
}

/**
 * The cleaner has just submitted (Job is SUBMITTED in this transaction): apply
 * the result of an inspection finished earlier. Same outcome a normal QA submit
 * gives: a pass with no rework completes the job, anything else holds it in
 * QA_REVIEW for the office. Does nothing when there is no such inspection.
 */
export async function settleEarlyInspection(
  tx: Prisma.TransactionClient,
  input: { jobId: string; propertyId: string; actorId: string; now?: Date },
): Promise<JobStatus | null> {
  const review = await findUnsettledEarlyReview(tx, input.jobId);
  if (!review) return null;
  const now = input.now ?? new Date();
  const passed = review.passed && !review.mark.reworkRequested;
  const status = passed ? JobStatus.COMPLETED : JobStatus.QA_REVIEW;
  await tx.job.update({ where: { id: input.jobId }, data: { status, completedAt: passed ? now : null } });
  if (passed) await applyJobRotationCompletion(tx, { jobId: input.jobId, propertyId: input.propertyId });
  await closeMark(tx, review, "CLEANER_SUBMISSION", now);
  await tx.auditLog.create({
    data: {
      userId: input.actorId,
      jobId: input.jobId,
      action: "QA_EARLY_RESULT_APPLIED",
      entity: "QAReview",
      entityId: review.id,
      before: { status: JobStatus.SUBMITTED },
      after: { status, score: review.score, passed: review.passed, reworkRequested: review.mark.reworkRequested, inspectedAt: review.mark.inspectedAt },
    },
  });
  return status;
}

/** The office reset the job: a result about the abandoned attempt must not close the next one. */
export async function retireEarlyInspection(tx: Prisma.TransactionClient, jobId: string, now = new Date()): Promise<void> {
  const review = await findUnsettledEarlyReview(tx, jobId);
  if (review) await closeMark(tx, review, "JOB_RESET", now);
}

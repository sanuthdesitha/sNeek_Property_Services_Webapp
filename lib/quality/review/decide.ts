import "server-only";
/**
 * The office's decision on one row of the "Needs review" list (pilot "Review
 * flags and Needs review list", 2026-11-28): "Mark reviewed", or "Raise QA
 * issue", which creates a normal QaIssue on the job for one of its cleaners
 * (the same model, figures and follow-up as an issue raised from a case: no
 * deduction, no score change; the Quality hub's Issues tab handles it from
 * there). Each submission is decided once; a retry with the same request key
 * answers the first result. Audited with the actual actor and role. The route
 * refuses while testing as someone, so the actor is always the real person.
 */
import { QaIssueSeverity, type Prisma, type Role } from "@prisma/client";
import { z } from "zod";
import { db } from "@/lib/db";
import { getAppSettings } from "@/lib/settings";
import { issueHubHref } from "@/lib/quality/case-origin";
import type { ReviewRow } from "./model";

const requestKey = z.string().trim().min(8).max(80).regex(/^[A-Za-z0-9:_-]+$/);

export const reviewDecisionInput = z.discriminatedUnion("action", [
  z.object({ action: z.literal("reviewed"), submissionId: z.string().trim().min(1).max(200), requestKey, note: z.string().trim().max(1000).optional() }).strict(),
  z.object({
    action: z.literal("raise"),
    submissionId: z.string().trim().min(1).max(200),
    requestKey,
    cleanerId: z.string().trim().min(1).max(200),
    category: z.string().trim().min(1).max(100),
    severity: z.nativeEnum(QaIssueSeverity),
    description: z.string().trim().min(3).max(4000),
  }).strict(),
]);
export type ReviewDecisionInput = z.infer<typeof reviewDecisionInput>;

export class ReviewDecisionError extends Error {
  constructor(readonly status: number, message: string, readonly code: string) {
    super(message);
  }
}

export type ReviewDecisionResult = { outcome: "REVIEWED" | "QA_ISSUE_RAISED"; replayed: boolean; qaIssueHref: string | null };

type Actor = { id: string; role: Role };

function shownFrom(row: ReviewRow): Prisma.InputJsonValue {
  return { flags: row.flags.map((flag) => ({ kind: flag.kind, detail: flag.detail })), unknowns: row.unknowns.map((item) => item.detail), sampled: row.sampled } as Prisma.InputJsonValue;
}

/** Decide one listed submission. `row` is the row as the list shows it now (in the pilot's scope). */
export async function decideReview(actor: Actor, input: ReviewDecisionInput, row: ReviewRow): Promise<ReviewDecisionResult> {
  let category: { key: string; label: string } | undefined;
  if (input.action === "raise") {
    if (!row.cleaners.some((cleaner) => cleaner.id === input.cleanerId)) throw new ReviewDecisionError(400, "Choose a cleaner who worked on this job.", "INVALID_CLEANER");
    const settings = await getAppSettings();
    category = settings.accountability.issueCategories.find((item) => item.key === input.category);
    if (!category) throw new ReviewDecisionError(400, "Choose one of the configured QA issue categories.", "INVALID_CATEGORY");
  }

  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`submission-review:${row.submissionId}`}))`;
    const existing = await tx.submissionReview.findUnique({ where: { submissionId: row.submissionId } });
    if (existing) {
      if (existing.requestKey === input.requestKey) {
        return { outcome: existing.outcome as ReviewDecisionResult["outcome"], replayed: true, qaIssueHref: existing.qaIssueId ? issueHubHref(existing.qaIssueId) : null };
      }
      throw new ReviewDecisionError(409, "This submission was already decided by someone else. The list has been refreshed.", "ALREADY_DECIDED");
    }

    let qaIssueId: string | null = null;
    if (input.action === "raise") {
      const job = await tx.job.findUniqueOrThrow({ where: { id: row.jobId }, select: { propertyId: true } });
      const issue = await tx.qaIssue.create({
        data: {
          jobId: row.jobId,
          propertyId: job.propertyId,
          cleanerId: input.cleanerId,
          raisedById: actor.id,
          category: input.category,
          itemKey: `review:${row.submissionId}`,
          qaSubmissionId: null,
          description: input.description,
          severity: input.severity,
        },
        select: { id: true },
      });
      qaIssueId = issue.id;
      await tx.auditLog.create({
        data: {
          userId: actor.id,
          jobId: row.jobId,
          action: "QA_ISSUE_RAISED_FROM_REVIEW",
          entity: "QaIssue",
          entityId: issue.id,
          after: { submissionId: row.submissionId, cleanerId: input.cleanerId, category: input.category, categoryLabel: category?.label ?? input.category, severity: input.severity, actorRole: actor.role, deductionCreated: false },
        },
      });
    }

    const outcome = input.action === "raise" ? "QA_ISSUE_RAISED" : "REVIEWED";
    await tx.submissionReview.create({
      data: {
        submissionId: row.submissionId,
        jobId: row.jobId,
        outcome,
        qaIssueId,
        note: input.action === "reviewed" ? input.note || null : null,
        shown: shownFrom(row),
        reviewedById: actor.id,
        reviewedRole: actor.role,
        requestKey: input.requestKey,
      },
    });
    await tx.auditLog.create({
      data: {
        userId: actor.id,
        jobId: row.jobId,
        action: "SUBMISSION_REVIEWED",
        entity: "FormSubmission",
        entityId: row.submissionId,
        after: { outcome, qaIssueId, actorRole: actor.role, flags: row.flags.map((flag) => flag.kind), sampled: row.sampled },
      },
    });
    return { outcome, replayed: false, qaIssueHref: qaIssueId ? issueHubHref(qaIssueId) : null };
  });
}

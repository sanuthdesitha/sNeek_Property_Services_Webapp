import "server-only";
/**
 * Reads the "Needs review" list (pilot "Review flags and Needs review list",
 * 2026-11-28): the cleaners' submissions in the period, each with its flags
 * worked out now from records the app already keeps (clock segments, the
 * job's and property's hours, photo integrity facts, the office override
 * record, the AI photo review). Listed: every flagged submission, plus a
 * stable random sample of the unflagged ones. Nothing is written here and
 * nothing reaches the cleaner.
 */
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { getAppSettings } from "@/lib/settings";
import { pilotSettingApplies, type PilotSetting } from "@/lib/pilots/registry";
import { issueHubHref } from "@/lib/quality/case-origin";
import type { PeriodRange } from "@/lib/quality/period";
import {
  aiCriteria,
  expectedPersonMinutes,
  inReviewSample,
  integrityFlags,
  locationFlags,
  overrideFlag,
  focusNotPossibleFlag,
  photoBurst,
  timeCheck,
  timeCheckDetail,
  REVIEW_FLAG_LABEL,
  type ClockSegment,
  type ReviewFlag,
  type ReviewPhoto,
  type ReviewUnknown,
} from "./flags";
import { NEEDS_REVIEW_PAGE_SIZE, NEEDS_REVIEW_READ_CAP, type ReviewFilters, type ReviewOutcome, type ReviewResponse, type ReviewRow } from "./model";
import { loadReviewFlagSettings } from "./settings-store";

export type ReviewReadInput = {
  setting: PilotSetting;
  period: Pick<PeriodRange, "start" | "end">;
  filters: ReviewFilters;
  page: number;
  canDecide: boolean;
  /** Read only this submission (the decision routes, to record what the row showed). */
  submissionId?: string;
};

const submissionSelect = {
  id: true,
  jobId: true,
  createdAt: true,
  submittedById: true,
  submittedBy: { select: { name: true, email: true } },
  job: {
    select: {
      jobNumber: true,
      estimatedHours: true,
      propertyId: true,
      property: { select: { name: true, bedrooms: true, bathrooms: true, assignedCleaningHours: true, cleaningDurationMinutes: true, accessInfo: true } },
    },
  },
  media: {
    where: { mediaType: "PHOTO" as const },
    orderBy: { id: "asc" as const },
    select: { id: true, fieldId: true, label: true, contentSha256: true, perceptualHash: true, capturedAt: true, integrityCheckedAt: true, integrityError: true },
  },
  aiPhotoReview: { select: { status: true, result: true } },
} satisfies Prisma.FormSubmissionSelect;

type SubmissionFacts = Prisma.FormSubmissionGetPayload<{ select: typeof submissionSelect }>;

function personName(user: { name: string | null; email: string | null } | null | undefined): string {
  return user?.name?.trim() || user?.email || "Unknown person";
}

/** Only `__evidenceOverrides` of each submission's answers (the answers themselves are not read). */
async function overridesFor(ids: string[]): Promise<Map<string, unknown>> {
  if (ids.length === 0) return new Map();
  const rows = await db.$queryRaw<Array<{ id: string; overrides: unknown }>>`
    SELECT "id", ("data" -> '__evidenceOverrides') AS "overrides" FROM "FormSubmission" WHERE "id" IN (${Prisma.join(ids)})`;
  return new Map(rows.map((row) => [row.id, row.overrides]));
}

/** Files also submitted for a different clean at the same property. */
async function reusedFiles(submissions: SubmissionFacts[]): Promise<Map<string, Set<string>>> {
  const shas = Array.from(new Set(submissions.flatMap((submission) => submission.media.map((photo) => photo.contentSha256).filter((sha): sha is string => Boolean(sha)))));
  const reused = new Map<string, Set<string>>();
  if (shas.length === 0) return reused;
  const matches = await db.submissionMedia.findMany({
    where: { mediaType: "PHOTO", contentSha256: { in: shas } },
    select: { contentSha256: true, submission: { select: { jobId: true, job: { select: { propertyId: true } } } } },
  });
  for (const submission of submissions) {
    const own = new Set<string>();
    for (const match of matches) {
      if (match.contentSha256 && match.submission.jobId !== submission.jobId && match.submission.job.propertyId === submission.job.propertyId) own.add(match.contentSha256);
    }
    reused.set(submission.id, own);
  }
  return reused;
}

function matchesQuery(row: ReviewRow, q: string): boolean {
  if (!q) return true;
  const needle = q.toLowerCase();
  return [row.jobNumber, row.propertyName, ...row.cleaners.map((cleaner) => cleaner.name)].some((value) => value.toLowerCase().includes(needle));
}

/** Cleaning focus proofs marked "not possible" on these jobs. A failed read adds no flag (logged). */
async function focusNotPossibleProofs(jobIds: string[]): Promise<Array<{ jobId: string; notPossibleReason: string | null; photoKeys: string[]; focus: { title: string } }>> {
  if (jobIds.length === 0) return [];
  try {
    return await db.cleaningFocusProof.findMany({
      where: { jobId: { in: jobIds }, notPossibleReason: { not: null } },
      select: { jobId: true, notPossibleReason: true, photoKeys: true, focus: { select: { title: true } } },
    });
  } catch (error) {
    console.error("[needs-review] cleaning focus proof could not be read", error);
    return [];
  }
}

/** Rows for the submissions read, flags worked out now. */
async function buildRows(submissions: SubmissionFacts[], settings: Awaited<ReturnType<typeof loadReviewFlagSettings>>["settings"]): Promise<ReviewRow[]> {
  const ids = submissions.map((submission) => submission.id);
  const jobIds = Array.from(new Set(submissions.map((submission) => submission.jobId)));
  const [segments, overrides, reused, reviews, focusProofs] = await Promise.all([
    db.timeLog.findMany({ where: { jobId: { in: jobIds } }, select: { jobId: true, userId: true, startedAt: true, stoppedAt: true, startVerdict: true, startReasonCode: true, startNote: true } }),
    overridesFor(ids),
    reusedFiles(submissions),
    db.submissionReview.findMany({ where: { submissionId: { in: ids } } }),
    // Cleaning focus "not possible" reasons on these jobs (a failed read adds no flag; logged).
    focusNotPossibleProofs(jobIds),
  ]);
  const focusByJob = new Map(focusProofs.map((proof) => [proof.jobId, { title: proof.focus.title, notPossibleReason: proof.notPossibleReason, photoCount: proof.photoKeys.length }] as const));
  const peopleIds = Array.from(new Set([...segments.map((segment) => segment.userId), ...reviews.map((review) => review.reviewedById)]));
  const people = peopleIds.length ? await db.user.findMany({ where: { id: { in: peopleIds } }, select: { id: true, name: true, email: true } }) : [];
  const names = new Map(people.map((person) => [person.id, personName(person)] as const));
  const byJob = new Map<string, ClockSegment[]>();
  for (const segment of segments) byJob.set(segment.jobId, [...(byJob.get(segment.jobId) ?? []), segment]);
  const reviewBySubmission = new Map(reviews.map((review) => [review.submissionId, review] as const));

  return submissions.map((submission) => {
    const jobSegments = byJob.get(submission.jobId) ?? [];
    const property = submission.job.property;
    const expected = expectedPersonMinutes({ estimatedHours: submission.job.estimatedHours }, { ...property, accessInfo: property.accessInfo }, settings);
    const time = timeCheck(jobSegments, expected, settings);
    const photos: ReviewPhoto[] = submission.media;
    const flags: ReviewFlag[] = [];
    const unknowns: ReviewUnknown[] = [];
    if (time.state === "short") flags.push({ kind: "time_short", label: REVIEW_FLAG_LABEL.time_short, detail: timeCheckDetail(time) });
    if (time.state === "unknown") unknowns.push({ kind: "time", detail: timeCheckDetail(time) });
    const burst = photoBurst(photos, settings);
    if (burst.flag) flags.push(burst.flag);
    if (burst.unknown) unknowns.push(burst.unknown);
    const location = locationFlags(jobSegments, names);
    flags.push(...location.flags);
    if (location.unknown) unknowns.push(location.unknown);
    const override = overrideFlag({ __evidenceOverrides: overrides.get(submission.id) ?? null });
    if (override) flags.push(override);
    const focus = focusNotPossibleFlag(focusByJob.get(submission.jobId));
    if (focus) flags.push(focus);
    const integrity = integrityFlags(photos, reused.get(submission.id) ?? new Set(), jobSegments);
    flags.push(...integrity.flags);
    if (integrity.unknown) unknowns.push(integrity.unknown);
    const ai = aiCriteria(submission.aiPhotoReview);
    if (ai.flag) flags.push(ai.flag);
    if (ai.unknown) unknowns.push(ai.unknown);

    const cleanerIds = Array.from(new Set([submission.submittedById, ...jobSegments.map((segment) => segment.userId)]));
    const review = reviewBySubmission.get(submission.id);
    return {
      submissionId: submission.id,
      jobId: submission.jobId,
      jobNumber: submission.job.jobNumber,
      jobHref: `/v2/admin/jobs/${encodeURIComponent(submission.jobId)}`,
      submittedAt: submission.createdAt.toISOString(),
      propertyId: submission.job.propertyId,
      propertyName: property.name,
      cleaners: cleanerIds.map((id) => ({ id, name: id === submission.submittedById ? personName(submission.submittedBy) : names.get(id) ?? "Unknown person" })),
      time,
      flags,
      unknowns,
      sampled: flags.length === 0 && inReviewSample(submission.id, settings.sampleOneIn),
      review: review
        ? {
            outcome: review.outcome as ReviewOutcome,
            reviewedAt: review.createdAt.toISOString(),
            reviewedBy: names.get(review.reviewedById) ?? "Unknown person",
            qaIssueHref: review.qaIssueId ? issueHubHref(review.qaIssueId) : null,
          }
        : null,
    };
  });
}

/** Newest submission per job in the period (cleaners' job submissions), within the pilot's scope. */
async function readSubmissions(input: ReviewReadInput): Promise<{ submissions: SubmissionFacts[]; truncated: boolean }> {
  const where: Prisma.FormSubmissionWhereInput = input.submissionId
    ? { id: input.submissionId }
    : { createdAt: { ...(input.period.start ? { gte: input.period.start } : {}), lt: input.period.end }, submittedBy: { role: "CLEANER" } };
  const read = await db.formSubmission.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: NEEDS_REVIEW_READ_CAP + 1, select: submissionSelect });
  const truncated = read.length > NEEDS_REVIEW_READ_CAP;
  const seenJobs = new Set<string>();
  const submissions = read.slice(0, NEEDS_REVIEW_READ_CAP).filter((submission) => {
    if (seenJobs.has(submission.jobId)) return false;
    seenJobs.add(submission.jobId);
    return pilotSettingApplies(input.setting, { userId: submission.submittedById, propertyId: submission.job.propertyId });
  });
  return { submissions, truncated };
}

export async function readNeedsReview(input: ReviewReadInput): Promise<ReviewResponse> {
  const [thresholds, appSettings] = await Promise.all([loadReviewFlagSettings(), getAppSettings()]);
  const { submissions, truncated } = await readSubmissions(input);
  const all = await buildRows(submissions, thresholds.settings);
  const listed = all.filter((row) => row.flags.length > 0 || row.sampled);
  const scoped = listed.filter(
    (row) =>
      (!input.filters.propertyId || row.propertyId === input.filters.propertyId) &&
      (!input.filters.cleanerId || row.cleaners.some((cleaner) => cleaner.id === input.filters.cleanerId)) &&
      (!input.filters.kind || (input.filters.kind === "sample" ? row.sampled : row.flags.length > 0)) &&
      matchesQuery(row, input.filters.q),
  );
  const filtered = scoped.filter((row) => input.filters.status === "all" || (input.filters.status === "reviewed" ? row.review !== null : row.review === null));
  const page = Math.max(1, Math.min(input.page, Math.max(1, Math.ceil(filtered.length / NEEDS_REVIEW_PAGE_SIZE))));
  const start = (page - 1) * NEEDS_REVIEW_PAGE_SIZE;
  return {
    rows: filtered.slice(start, start + NEEDS_REVIEW_PAGE_SIZE),
    total: filtered.length,
    page,
    pageSize: NEEDS_REVIEW_PAGE_SIZE,
    counts: { open: scoped.filter((row) => row.review === null).length, reviewed: scoped.filter((row) => row.review !== null).length, checked: submissions.length },
    truncated,
    thresholds: {
      readable: thresholds.readable,
      shortSharePercent: thresholds.settings.shortSharePercent,
      sampleOneIn: thresholds.settings.sampleOneIn,
      estimateSet: thresholds.settings.estimate.baseMinutes !== null && thresholds.settings.estimate.baseMinutes > 0,
    },
    categories: appSettings.accountability.issueCategories.map((category) => ({ key: category.key, label: category.label })),
    canDecide: input.canDecide,
  };
}

/** One submission's row as the list would show it now (null when it is not in the pilot's scope or not found). */
export async function readReviewRow(setting: PilotSetting, submissionId: string): Promise<ReviewRow | null> {
  const thresholds = await loadReviewFlagSettings();
  const { submissions } = await readSubmissions({ setting, period: { start: null, end: new Date() }, filters: { status: "all", kind: "", propertyId: "", cleanerId: "", q: "" }, page: 1, canDecide: false, submissionId });
  if (submissions.length === 0) return null;
  const [row] = await buildRows(submissions, thresholds.settings);
  return row ?? null;
}

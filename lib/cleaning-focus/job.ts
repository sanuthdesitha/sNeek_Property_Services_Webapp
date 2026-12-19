import "server-only";
/**
 * Cleaning focus on a job (pilot "Cleaning focus", 2026-11-30): which focus
 * applies to a job, the cleaner's view of it (popup and proof), the popup
 * record, the proof and the submit gate. Everything is decided on the server
 * at the time of the action: the pilot for this cleaner or property, and the
 * focus as it is saved now. Pilot off, or a focus that was ended or edited so
 * that it no longer covers the job → nothing applies and nothing is gated.
 */
import { JobStatus, type CleaningFocus, type CleaningFocusProof } from "@prisma/client";
import { db } from "@/lib/db";
import { isPilotOn } from "@/lib/pilots/state";
import { getPresignedDownloadUrl } from "@/lib/s3";
import { findForeignUploadKeys } from "@/lib/uploads/ownership-server";
import {
  FOCUS_PHOTOS_MAX,
  FOCUS_REASON_MAX,
  dateFromKey,
  dateKeyOf,
  focusCoversJob,
  focusHeading,
  isFocusPhotoKey,
  proofSatisfied,
  type CleanerFocusView,
  type FocusWindow,
} from "./model";

export class FocusJobError extends Error {
  constructor(public readonly status: number, message: string, public readonly code: string) {
    super(message);
  }
}

/** The job facts every decision needs. */
export type FocusJobSubject = { jobId: string; userId: string; propertyId: string | null; scheduledDate: Date; jobType: string | null };

const FINISHED: JobStatus[] = [JobStatus.SUBMITTED, JobStatus.QA_REVIEW, JobStatus.COMPLETED, JobStatus.INVOICED];

function windowOf(row: CleaningFocus): FocusWindow {
  return {
    id: row.id,
    startDate: dateKeyOf(row.startDate)!,
    endDate: dateKeyOf(row.endDate)!,
    endedOn: dateKeyOf(row.endedOn),
    allProperties: row.allProperties,
    propertyIds: row.propertyIds,
    jobTypes: row.jobTypes,
  };
}

/**
 * The focus saved now that covers this day, property and job type, not
 * ended. Throws when it cannot be read (each caller decides what a failed
 * read means).
 */
export async function focusCovering(dateKey: string, propertyId: string | null, jobType: string | null): Promise<CleaningFocus | null> {
  const day = dateFromKey(dateKey);
  const rows = await db.cleaningFocus.findMany({
    where: { endedAt: null, startDate: { lte: day }, endDate: { gte: day } },
    orderBy: [{ startDate: "asc" }, { createdAt: "asc" }],
    take: 20,
  });
  return rows.find((row) => focusCoversJob(windowOf(row), { dateKey, propertyId, jobType })) ?? null;
}

/** The focus for this job and cleaner now: pilot on for them or the property, and a focus covering the job's day. */
export async function focusForCleanerJob(subject: FocusJobSubject): Promise<CleaningFocus | null> {
  if (!(await isPilotOn("cleaning-focus", { userId: subject.userId, propertyId: subject.propertyId }))) return null;
  return focusCovering(dateKeyOf(subject.scheduledDate)!, subject.propertyId, subject.jobType);
}

async function firstClockIn(jobId: string): Promise<Date | null> {
  const first = await db.timeLog.findFirst({ where: { jobId }, orderBy: { startedAt: "asc" }, select: { startedAt: true } });
  return first?.startedAt ?? null;
}

/**
 * Does submitting wait for proof? Only when the focus requires it, the pilot
 * applies for this job (a job first started before the pilot was switched on
 * keeps the old flow) and the focus already existed when the job was first
 * started (a focus added mid-job never blocks it).
 */
async function gateApplies(subject: FocusJobSubject, focus: CleaningFocus): Promise<boolean> {
  if (!focus.proofRequired) return false;
  const startedAt = await firstClockIn(subject.jobId);
  if (!startedAt) return true;
  if (focus.createdAt.getTime() > startedAt.getTime()) return false;
  return isPilotOn("cleaning-focus", { userId: subject.userId, propertyId: subject.propertyId, jobStartedAt: startedAt });
}

async function photoUrl(key: string): Promise<string | null> {
  try {
    return await getPresignedDownloadUrl(key, 600);
  } catch {
    return null;
  }
}

/** The cleaner's job screen: the focus, whether they read the popup on this job, and the proof so far. */
export async function cleanerFocusView(subject: FocusJobSubject): Promise<CleanerFocusView> {
  try {
    const focus = await focusForCleanerJob(subject);
    if (!focus) return { status: "none" };
    const [seen, proof, gate] = await Promise.all([
      db.cleaningFocusSeen.findUnique({ where: { focusId_jobId_userId: { focusId: focus.id, jobId: subject.jobId, userId: subject.userId } }, select: { id: true } }),
      db.cleaningFocusProof.findUnique({ where: { focusId_jobId: { focusId: focus.id, jobId: subject.jobId } } }),
      gateApplies(subject, focus),
    ]);
    const window = windowOf(focus);
    return {
      status: "active",
      focus: {
        id: focus.id,
        title: focus.title,
        instructions: focus.instructions,
        startDate: window.startDate,
        endDate: window.endDate,
        proofRequired: focus.proofRequired,
        heading: focusHeading(window.startDate, window.endDate),
      },
      seen: Boolean(seen),
      proof: {
        photos: await Promise.all((proof?.photoKeys ?? []).map(async (key) => ({ key, url: await photoUrl(key) }))),
        notPossibleReason: proof?.notPossibleReason ?? null,
        updatedAt: proof ? proof.updatedAt.toISOString() : null,
      },
      gate,
    };
  } catch (error) {
    console.error("[cleaning-focus] the job's focus could not be read", error);
    return { status: "unavailable" };
  }
}

/**
 * The submit gate: the focus whose required proof is missing on this job, or
 * null. A failed read is logged and gives null — a submit is never held by a
 * read that could not be made.
 */
export async function missingFocusProof(subject: FocusJobSubject): Promise<{ id: string; title: string } | null> {
  try {
    const focus = await focusForCleanerJob(subject);
    if (!focus || !(await gateApplies(subject, focus))) return null;
    const proof = await db.cleaningFocusProof.findUnique({ where: { focusId_jobId: { focusId: focus.id, jobId: subject.jobId } }, select: { photoKeys: true, notPossibleReason: true } });
    return proofSatisfied(proof) ? null : { id: focus.id, title: focus.title };
  } catch (error) {
    console.error("[cleaning-focus] the focus proof could not be checked at submit", error);
    return null;
  }
}

/** "Got it" on the popup: recorded once per job per cleaner (a repeat returns the first). */
export async function markFocusSeen(subject: FocusJobSubject, focusId: string): Promise<{ seenAt: string }> {
  const focus = await focusForCleanerJob(subject);
  if (!focus || focus.id !== focusId) throw new FocusJobError(409, "This focus no longer applies to this job.", "FOCUS_NOT_CURRENT");
  const row = await db.cleaningFocusSeen.upsert({
    where: { focusId_jobId_userId: { focusId, jobId: subject.jobId, userId: subject.userId } },
    create: { focusId, jobId: subject.jobId, userId: subject.userId },
    update: {},
    select: { seenAt: true },
  });
  return { seenAt: row.seenAt.toISOString() };
}

export type FocusProofChange =
  | { action: "addPhotos"; keys: string[] }
  | { action: "removePhoto"; key: string }
  | { action: "notPossible"; reason: string }
  | { action: "clearNotPossible" };

/**
 * Change the proof on this job (shared by its cleaners). Photos must be
 * uploads into this job's focus folder by someone allowed on the job; a photo
 * taken off the list is kept in `removedPhotoKeys` and the file is never
 * deleted. Refused once the job is finished.
 */
export async function changeFocusProof(subject: FocusJobSubject, focusId: string, status: JobStatus, change: FocusProofChange): Promise<CleaningFocusProof> {
  if (FINISHED.includes(status)) throw new FocusJobError(409, "This job is already finished.", "JOB_FINISHED");
  const focus = await focusForCleanerJob(subject);
  if (!focus || focus.id !== focusId) throw new FocusJobError(409, "This focus no longer applies to this job.", "FOCUS_NOT_CURRENT");
  if (change.action === "addPhotos") {
    if (change.keys.some((key) => !isFocusPhotoKey(key, subject.jobId))) throw new FocusJobError(400, "Upload the photo from this job's focus proof area.", "INVALID_PHOTO");
    const foreign = await findForeignUploadKeys({ keys: change.keys, callerId: subject.userId, jobId: subject.jobId });
    if (foreign.length > 0) throw new FocusJobError(403, "One of the photos was not uploaded by someone on this job.", "FOREIGN_UPLOAD");
  }
  if (change.action === "notPossible" && (!change.reason.trim() || change.reason.trim().length > FOCUS_REASON_MAX)) {
    throw new FocusJobError(400, "Say why it is not possible at this property.", "REASON_REQUIRED");
  }
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`cleaning-focus-proof:${focusId}:${subject.jobId}`}))`;
    const current = await tx.cleaningFocusProof.findUnique({ where: { focusId_jobId: { focusId, jobId: subject.jobId } } });
    let photoKeys = current?.photoKeys ?? [];
    let removedPhotoKeys = current?.removedPhotoKeys ?? [];
    let notPossibleReason = current?.notPossibleReason ?? null;
    if (change.action === "addPhotos") {
      photoKeys = Array.from(new Set([...photoKeys, ...change.keys]));
      if (photoKeys.length > FOCUS_PHOTOS_MAX) throw new FocusJobError(400, `Up to ${FOCUS_PHOTOS_MAX} focus photos per job.`, "TOO_MANY_PHOTOS");
    } else if (change.action === "removePhoto") {
      if (photoKeys.includes(change.key)) {
        photoKeys = photoKeys.filter((key) => key !== change.key);
        removedPhotoKeys = Array.from(new Set([...removedPhotoKeys, change.key]));
      }
    } else if (change.action === "notPossible") {
      notPossibleReason = change.reason.trim();
    } else {
      notPossibleReason = null;
    }
    if (current) {
      return tx.cleaningFocusProof.update({ where: { id: current.id }, data: { photoKeys, removedPhotoKeys, notPossibleReason, updatedById: subject.userId } });
    }
    return tx.cleaningFocusProof.create({ data: { focusId, jobId: subject.jobId, photoKeys, removedPhotoKeys, notPossibleReason, recordedById: subject.userId } });
  });
}

/** What the office's job page shows (GET /api/admin/jobs/[id]/cleaning-focus). */
export type OfficeJobFocusView =
  | { status: "none" }
  | {
      status: "found";
      focus: { id: string; title: string; instructions: string; startDate: string; endDate: string; proofRequired: boolean; ended: boolean };
      /** The focus covers this job now (not ended or edited away). */
      appliesNow: boolean;
      proof: { photoKeys: string[]; removedCount: number; notPossibleReason: string | null; recordedBy: string; recordedAt: string; updatedBy: string | null; updatedAt: string } | null;
      seen: Array<{ name: string; seenAt: string }>;
    };

/**
 * The focus for one job on the office's job page: the focus whose proof is on
 * the job, else the focus saved now that covers the job's day and property
 * (whatever the pilot state, so the office sees what was asked).
 */
export async function officeJobFocus(job: { id: string; propertyId: string | null; scheduledDate: Date; jobType: string | null }): Promise<OfficeJobFocusView> {
  const proof = await db.cleaningFocusProof.findFirst({ where: { jobId: job.id }, orderBy: { updatedAt: "desc" }, include: { focus: true } });
  const dateKey = dateKeyOf(job.scheduledDate)!;
  const focus = proof?.focus ?? (await focusCovering(dateKey, job.propertyId, job.jobType));
  if (!focus) return { status: "none" };
  const seenRows = await db.cleaningFocusSeen.findMany({ where: { focusId: focus.id, jobId: job.id }, orderBy: { seenAt: "asc" } });
  const ids = Array.from(new Set([...seenRows.map((row) => row.userId), proof?.recordedById, proof?.updatedById].filter((id): id is string => Boolean(id))));
  const users = ids.length ? await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true } }) : [];
  const name = new Map(users.map((user) => [user.id, user.name ?? user.email ?? user.id] as const));
  const window = windowOf(focus);
  return {
    status: "found",
    focus: { id: focus.id, title: focus.title, instructions: focus.instructions, startDate: window.startDate, endDate: window.endDate, proofRequired: focus.proofRequired, ended: Boolean(focus.endedAt) },
    appliesNow: !focus.endedAt && focusCoversJob(window, { dateKey, propertyId: job.propertyId, jobType: job.jobType }),
    proof: proof
      ? {
          photoKeys: proof.photoKeys,
          removedCount: proof.removedPhotoKeys.length,
          notPossibleReason: proof.notPossibleReason,
          recordedBy: name.get(proof.recordedById) ?? "Unknown person",
          recordedAt: proof.createdAt.toISOString(),
          updatedBy: proof.updatedById ? name.get(proof.updatedById) ?? "Unknown person" : null,
          updatedAt: proof.updatedAt.toISOString(),
        }
      : null,
    seen: seenRows.map((row) => ({ name: name.get(row.userId) ?? "Unknown person", seenAt: row.seenAt.toISOString() })),
  };
}

/** One of today's jobs that has a focus, as the Today card lists it. */
export type DashboardFocusJob = { jobId: string; time: string | null; propertyName: string };

/** One focus with the cleaner's jobs today that it applies to. */
export type DashboardFocusItem = {
  focusId: string;
  title: string;
  instructions: string;
  startDate: string;
  endDate: string;
  heading: string;
  proofRequired: boolean;
  jobs: DashboardFocusJob[];
};

/** The cleaner's Today card: the focuses on their own jobs today (nothing when none applies). */
export type DashboardFocus = { status: "none" } | { status: "unavailable" } | { status: "active"; items: DashboardFocusItem[] };

/** What the Today card needs of one of the cleaner's jobs today. */
export type DashboardFocusSubject = { jobId: string; propertyId: string | null; propertyName: string; jobType: string | null; time: string | null };

/**
 * The focuses on this cleaner's jobs today, in the order of the jobs: each
 * job is matched by day, property and job type, and only when the pilot is on
 * for the cleaner or that property. A cleaner without a matching job sees
 * nothing (2026-12-18: a focus is a priority on today's jobs, not a notice to
 * everyone).
 */
export async function cleanerDashboardFocus(userId: string, todayKey: string, todayJobs: ReadonlyArray<DashboardFocusSubject>): Promise<DashboardFocus> {
  try {
    if (todayJobs.length === 0) return { status: "none" };
    const day = dateFromKey(todayKey);
    const rows = await db.cleaningFocus.findMany({ where: { endedAt: null, startDate: { lte: day }, endDate: { gte: day } }, orderBy: [{ startDate: "asc" }, { createdAt: "asc" }], take: 20 });
    if (rows.length === 0) return { status: "none" };
    const items = new Map<string, DashboardFocusItem>();
    for (const job of todayJobs) {
      const row = rows.find((candidate) => focusCoversJob(windowOf(candidate), { dateKey: todayKey, propertyId: job.propertyId, jobType: job.jobType }));
      if (!row) continue;
      if (!(await isPilotOn("cleaning-focus", { userId, propertyId: job.propertyId }))) continue;
      const window = windowOf(row);
      const item = items.get(row.id) ?? {
        focusId: row.id,
        title: row.title,
        instructions: row.instructions,
        startDate: window.startDate,
        endDate: window.endDate,
        heading: focusHeading(window.startDate, window.endDate),
        proofRequired: row.proofRequired,
        jobs: [],
      };
      item.jobs.push({ jobId: job.jobId, time: job.time, propertyName: job.propertyName });
      items.set(row.id, item);
    }
    return items.size > 0 ? { status: "active", items: Array.from(items.values()) } : { status: "none" };
  } catch (error) {
    console.error("[cleaning-focus] the cleaner's focus could not be read", error);
    return { status: "unavailable" };
  }
}

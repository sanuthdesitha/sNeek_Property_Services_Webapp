/**
 * The cleaning focus on the cleaner's job (pilot "Cleaning focus", 2026-11-30).
 *
 * GET  the focus that applies to this job now (none, unavailable, or the
 *      focus with whether this cleaner read the popup and the proof so far).
 * POST { action: "seen", focusId } — "Got it" on the popup, once per job per
 *      cleaner (a repeat returns the first);
 *      { action: "addPhotos", focusId, keys } / { action: "removePhoto",
 *      focusId, key } / { action: "notPossible", focusId, reason } /
 *      { action: "clearNotPossible", focusId } — the job's proof.
 *
 * Live guard: CLEANER, assigned to the job (not removed). The pilot and the
 * focus are decided on the server now (off, ended or edited away → none).
 * Writes are refused while an administrator is testing as the cleaner: reading
 * the focus and the proof are the cleaner's own statements. Nothing is
 * notified, nothing reaches the client, and no pay or status changes.
 */
import { NextRequest, NextResponse } from "next/server";
import { Role } from "@prisma/client";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { changeFocusProof, cleanerFocusView, markFocusSeen, type FocusJobSubject } from "@/lib/cleaning-focus/job";
import { FOCUS_PHOTOS_MAX, FOCUS_REASON_MAX } from "@/lib/cleaning-focus/model";
import { focusErrorResponse, privateHeaders, refuse } from "@/lib/cleaning-focus/http";

export const dynamic = "force-dynamic";

const key = z.string().trim().min(1).max(1000);
const focusId = z.string().trim().min(1).max(128);
const postSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("seen"), focusId }),
  z.object({ action: z.literal("addPhotos"), focusId, keys: z.array(key).min(1).max(FOCUS_PHOTOS_MAX) }),
  z.object({ action: z.literal("removePhoto"), focusId, key }),
  z.object({ action: z.literal("notPossible"), focusId, reason: z.string().trim().min(1).max(FOCUS_REASON_MAX) }),
  z.object({ action: z.literal("clearNotPossible"), focusId }),
]);

async function assignedJob(jobId: string, userId: string) {
  const assignment = await db.jobAssignment.findFirst({ where: { jobId, userId, removedAt: null }, select: { id: true } });
  if (!assignment) return null;
  return db.job.findUnique({ where: { id: jobId }, select: { id: true, status: true, propertyId: true, scheduledDate: true, jobType: true } });
}

function subjectOf(job: { id: string; propertyId: string | null; scheduledDate: Date; jobType: string }, userId: string): FocusJobSubject {
  return { jobId: job.id, userId, propertyId: job.propertyId, scheduledDate: job.scheduledDate, jobType: job.jobType };
}

export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const session = await requireRole([Role.CLEANER]);
    const job = await assignedJob(params.id, session.user.id);
    if (!job) return refuse(403, "Not assigned to this job.", "FORBIDDEN");
    return NextResponse.json({ jobId: job.id, ...(await cleanerFocusView(subjectOf(job, session.user.id))) }, { headers: privateHeaders });
  } catch (error) {
    return focusErrorResponse(error, "The cleaning focus could not be loaded.");
  }
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const session = await requireRole([Role.CLEANER]);
    if (session.impersonation) return refuse(403, "Only the cleaner can confirm the focus or add its proof.", "IMPERSONATION_NOT_ALLOWED");
    const parsed = postSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return refuse(400, "Check the focus proof: photos from this job, or a reason up to 500 characters.", "INVALID_INPUT");
    const job = await assignedJob(params.id, session.user.id);
    if (!job) return refuse(403, "Not assigned to this job.", "FORBIDDEN");
    const subject = subjectOf(job, session.user.id);
    const input = parsed.data;
    if (input.action === "seen") {
      return NextResponse.json({ ok: true, ...(await markFocusSeen(subject, input.focusId)) }, { headers: privateHeaders });
    }
    const change =
      input.action === "addPhotos"
        ? { action: input.action, keys: input.keys }
        : input.action === "removePhoto"
          ? { action: input.action, key: input.key }
          : input.action === "notPossible"
            ? { action: input.action, reason: input.reason }
            : { action: input.action };
    await changeFocusProof(subject, input.focusId, job.status, change);
    return NextResponse.json({ jobId: job.id, ...(await cleanerFocusView(subject)) }, { headers: privateHeaders });
  } catch (error) {
    return focusErrorResponse(error, "Not saved. Try again; your photos and reason are kept.");
  }
}

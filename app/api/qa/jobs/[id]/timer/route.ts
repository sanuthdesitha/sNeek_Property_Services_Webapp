import { NextRequest, NextResponse } from "next/server";
import { QaAssignmentStatus, Role } from "@prisma/client";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { qaAssignmentClaimableWhere, qaAssignmentOwnerWhere } from "@/lib/qa/ownership";
import { QA_NOT_ASSIGNED_MESSAGE, QaJobAccessError, isQaOffice, qaJobAccessErrorBody, requireQaJobAccess } from "@/lib/qa/job-access";
import { db } from "@/lib/db";
import { assertNotSelfInspection } from "@/lib/qa/self-review";

const QA_ROLES = [Role.QA_INSPECTOR, Role.OPS_MANAGER, Role.ADMIN] as const;

const bodySchema = z.object({ action: z.enum(["start", "pause"]) });

/**
 * Persist the QA on-site stopwatch on the QaAssignment so it survives tab
 * switches, navigation and refresh (the client clock alone pauses when the tab
 * is backgrounded). `onSiteStartedAt` marks the running segment's start;
 * `onSiteMinutes` accumulates paused time. Elapsed = onSiteMinutes + (now - start).
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const session = await requireRole([...QA_ROLES]);
    const { action } = bodySchema.parse(await req.json());
    // ASSIGNED JOBS ONLY (lib/qa/job-access.ts). The office may still time an
    // ad-hoc review; an inspector only an inspection assigned to them.
    const viewer = { id: session.user.id, role: session.user.role, heldRoles: session.user.heldRoles };
    const office = isQaOffice(viewer);
    if (!office) await requireQaJobAccess(viewer, params.id, { rejectForeignActive: true });

    // NOBODY INSPECTS THEIR OWN CLEAN. Guarded here as well as on pickup:
    // starting the timer creates an assignment when none exists, so this is a
    // second door into the same room.
    try {
      await assertNotSelfInspection(db, {
        jobId: params.id,
        candidateUserId: session.user.id,
        isSelf: true,
      });
    } catch (guardErr: any) {
      return NextResponse.json({ error: guardErr.message }, { status: 409 });
    }

    let assignment = await db.qaAssignment.findFirst({
      where: {
        jobId: params.id,
        status: { in: [QaAssignmentStatus.OPEN, QaAssignmentStatus.ASSIGNED, QaAssignmentStatus.IN_PROGRESS] },
        ...(office ? qaAssignmentClaimableWhere(session.user.id) : qaAssignmentOwnerWhere(session.user.id)),
      },
      orderBy: { createdAt: "desc" },
    });
    // No assignment yet (job opened directly, e.g. admin ad-hoc review): a
    // start must still be recorded, so attach an assignment to this inspector
    // (mirrors pickup/route.ts). A pause with nothing to pause stays local.
    if (!assignment) {
      if (action !== "start") return NextResponse.json({ persisted: false });
      // Only the office starts an inspection with no assignment (an inspector
      // whose only assignment is completed has nothing live to time).
      if (!office) throw new QaJobAccessError("QA_NOT_ASSIGNED", QA_NOT_ASSIGNED_MESSAGE);
      const job = await db.job.findUnique({ where: { id: params.id }, select: { id: true } });
      if (!job) return NextResponse.json({ error: "QA job not found." }, { status: 404 });
      assignment = await db.qaAssignment.create({
        data: {
          jobId: params.id,
          status: QaAssignmentStatus.IN_PROGRESS,
          pickedUpById: session.user.id,
          pickedUpAt: new Date(),
        },
      });
    }

    if (action === "start") {
      if (!assignment.onSiteStartedAt) {
        const updated = await db.qaAssignment.update({
          where: { id: assignment.id },
          data: {
            onSiteStartedAt: new Date(),
            onSiteEndedAt: null,
            status: QaAssignmentStatus.IN_PROGRESS,
            pickedUpById: assignment.pickedUpById ?? session.user.id,
            pickedUpAt: assignment.pickedUpAt ?? new Date(),
          },
        });
        return NextResponse.json({
          persisted: true,
          onSiteStartedAt: updated.onSiteStartedAt,
          onSiteMinutes: updated.onSiteMinutes ?? 0,
        });
      }
      return NextResponse.json({
        persisted: true,
        onSiteStartedAt: assignment.onSiteStartedAt,
        onSiteMinutes: assignment.onSiteMinutes ?? 0,
      });
    }

    // pause → fold the running segment into the accumulated minutes.
    let minutes = assignment.onSiteMinutes ?? 0;
    if (assignment.onSiteStartedAt) {
      const segment = Math.max(0, Math.round((Date.now() - assignment.onSiteStartedAt.getTime()) / 60_000));
      minutes += segment;
    }
    const updated = await db.qaAssignment.update({
      where: { id: assignment.id },
      data: { onSiteStartedAt: null, onSiteMinutes: minutes },
    });
    return NextResponse.json({
      persisted: true,
      onSiteStartedAt: null,
      onSiteMinutes: updated.onSiteMinutes ?? minutes,
    });
  } catch (err: any) {
    if (err instanceof QaJobAccessError) return NextResponse.json(qaJobAccessErrorBody(err), { status: 403 });
    const status = err.message === "UNAUTHORIZED" ? 401 : err.message === "FORBIDDEN" ? 403 : 400;
    return NextResponse.json({ error: err.message }, { status });
  }
}

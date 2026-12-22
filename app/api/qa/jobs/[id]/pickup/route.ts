import { mobilePendingMarker } from "@/lib/notifications/mobile-outbox-marker";
import { NextResponse } from "next/server";
import { JobStatus, NotificationChannel, NotificationStatus, QaAssignmentStatus, Role } from "@prisma/client";
import { db } from "@/lib/db";
import { requireRole } from "@/lib/auth/session";
import { decideInspectionStart } from "@/lib/qa/inspection-gate";
import { sendWebPushToUser } from "@/lib/notifications/web-push";
import { logger } from "@/lib/logger";
import { pickUpQaAssignment } from "@/lib/qa/pickup";
import { QA_ASSIGNED_ELSEWHERE_MESSAGE, QaJobAccessError, isQaOffice, qaJobAccessErrorBody, requireQaJobAccess } from "@/lib/qa/job-access";
import { assertNotSelfInspection } from "@/lib/qa/self-review";
import { loadNotificationWording } from "@/lib/notifications/wording/render";

const QA_ROLES = [Role.QA_INSPECTOR, Role.OPS_MANAGER, Role.ADMIN] as const;

export async function POST(req: Request, { params }: { params: { id: string } }) {
  // The pickup transaction refuses with FORBIDDEN when another inspector holds the visit.
  let assignedElsewhere = false;
  try {
    const session = await requireRole([...QA_ROLES]);
    const body = await req.json().catch(() => ({}));
    // ASSIGNED JOBS ONLY: an inspector starts only an inspection assigned to
    // them; the office may still claim unowned work or start an ad-hoc review.
    const mayClaimUnowned = isQaOffice({ id: session.user.id, role: session.user.role, heldRoles: session.user.heldRoles });
    if (!mayClaimUnowned) {
      await requireQaJobAccess({ id: session.user.id, role: session.user.role, heldRoles: session.user.heldRoles }, params.id);
    }

    // Starting an inspection before the cleaner has filed their form used to be
    // silently possible. It stays possible — but only with a stated reason, and
    // the cleaner gets pushed to finish the form.
    const job = await db.job.findUnique({
      where: { id: params.id },
      select: {
        id: true,
        status: true,
        isRework: true,
        jobNumber: true,
        property: { select: { name: true } },
        formSubmissions: { select: { id: true }, take: 1 },
        assignments: { where: { removedAt: null }, select: { userId: true } },
      },
    });
    if (!job) {
      return NextResponse.json({ error: "Job not found." }, { status: 404 });
    }
    if (job.status === JobStatus.CANCELLED) {
      return NextResponse.json({ error: "This job was cancelled, so there is nothing to inspect.", code: "JOB_LOCKED" }, { status: 409 });
    }

    const decision = decideInspectionStart(
      {
        status: job.status,
        hasSubmission: job.formSubmissions.length > 0,
        isRework: job.isRework,
      },
      (body as Record<string, unknown>)?.reason
    );
    if (decision.outcome === "REASON_REQUIRED") {
      return NextResponse.json(
        { error: decision.message, code: "INSPECTION_REASON_REQUIRED", requiresReason: true },
        { status: 409 }
      );
    }

    // NOBODY INSPECTS THEIR OWN CLEAN. This is the path that matters most: it
    // creates an assignment out of nothing, so guarding only the admin-assign
    // routes would leave the rule bypassable by simply walking up and claiming
    // the inspection instead of waiting to be given it.
    try {
      await assertNotSelfInspection(db, {
        jobId: params.id,
        candidateUserId: session.user.id,
        isSelf: true,
      });
    } catch (guardErr: any) {
      return NextResponse.json({ error: guardErr.message }, { status: 409 });
    }

    const { assignment, unchanged } = await pickUpQaAssignment({ jobId: params.id, userId: session.user.id, earlyStartReason: decision.earlyStartReason, mayClaimUnowned })
      .catch((error: unknown) => {
        assignedElsewhere = error instanceof Error && error.message === "FORBIDDEN";
        throw error;
      });
    if (unchanged) return NextResponse.json(assignment);

    // Push the cleaner to finish their form. Best-effort: a failed nudge must
    // never fail the inspection the inspector just started.
    if (decision.shouldPushCleaner) {
      const cleanerIds = Array.from(new Set(job.assignments.map((row) => row.userId)));
      const where = job.property?.name ?? `job ${job.jobNumber ?? ""}`.trim();
      const formNotice = (await loadNotificationWording("job.qa_and_accountability")).render("complete-form", "INBOX", { place: where });
      const message = formNotice.body;
      try {
        if (cleanerIds.length > 0) {
          await db.notification.createMany({
            data: cleanerIds.map((userId) => ({
              userId,
              jobId: job.id,
              externalId: mobilePendingMarker("jobs"),
              channel: NotificationChannel.PUSH,
              subject: formNotice.title,
              body: message,
              status: NotificationStatus.SENT,
              sentAt: new Date(),
            })),
          });
          await Promise.all(
            cleanerIds.map((userId) =>
              sendWebPushToUser(userId, {
                title: formNotice.title,
                body: message,
                url: `/v2/cleaner/jobs/${job.id}`,
              })
            )
          );
        }
      } catch (pushError) {
        logger.error({ err: pushError, jobId: job.id }, "QA early-start cleaner nudge failed");
      }
    }

    await db.auditLog.create({
      data: {
        userId: session.user.id,
        jobId: job.id,
        action: "QA_ASSIGNMENT_PICKUP",
        entity: "QaAssignment",
        entityId: assignment.id,
        after: {
          ...(assignment as any),
          startedBeforeSubmission: decision.outcome === "ALLOWED_EARLY",
        } as any,
      },
    });
    return NextResponse.json(assignment);
  } catch (err: any) {
    if (err instanceof QaJobAccessError) return NextResponse.json(qaJobAccessErrorBody(err), { status: 403 });
    if (assignedElsewhere) return NextResponse.json({ error: QA_ASSIGNED_ELSEWHERE_MESSAGE, code: "QA_ASSIGNED_ELSEWHERE" }, { status: 403 });
    const status = err.message === "UNAUTHORIZED" ? 401 : err.message === "FORBIDDEN" ? 403 : 400;
    return NextResponse.json({ error: err.message }, { status });
  }
}

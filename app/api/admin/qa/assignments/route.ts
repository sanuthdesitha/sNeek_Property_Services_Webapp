import { NextRequest, NextResponse } from "next/server";
import { QaAssignmentStatus, Role } from "@prisma/client";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireRole } from "@/lib/auth/session";
import { assertNotSelfInspection } from "@/lib/qa/self-review";
import { heldRolesOf } from "@/lib/auth/role-query";

const bodySchema = z.object({
  jobIds: z.array(z.string().trim().min(1)).min(1).max(100),
  assignedToId: z.string().trim().min(1).nullable().optional(),
  dueAt: z.string().datetime().nullable().optional(),
  notes: z.string().trim().max(2000).optional(),
});

/** Who may be given an inspection: holds QA_INSPECTOR or OPS_MANAGER. */
const QA_ASSIGNEE_ROLES: readonly Role[] = [Role.QA_INSPECTOR, Role.OPS_MANAGER];

type AssignInput = z.infer<typeof bodySchema> & { createdById: string };

/**
 * One job's inspection. A submitted clean already carries an unowned OPEN row
 * (lib/qa/auto-assignment.ts); assigning it fills THAT row in rather than adding
 * a second one beside it. Two active rows left the inspector's pickup claiming
 * the older unowned row while the assigned one stayed ASSIGNED for ever.
 */
async function assignJobInspection(jobId: string, input: AssignInput) {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${jobId}))`;
    const unowned = await tx.qaAssignment.findFirst({
      where: { jobId, status: QaAssignmentStatus.OPEN, assignedToId: null, pickedUpById: null },
      orderBy: { createdAt: "asc" },
    });
    // Asked for an unassigned inspection and the job already has one: keep it.
    if (unowned && !input.assignedToId) return unowned;
    const details = {
      dueAt: input.dueAt ? new Date(input.dueAt) : null,
      notes: input.notes || null,
    };
    if (unowned) {
      return tx.qaAssignment.update({
        where: { id: unowned.id },
        data: {
          assignedToId: input.assignedToId ?? null,
          status: QaAssignmentStatus.ASSIGNED,
          ...(input.dueAt !== undefined ? { dueAt: details.dueAt } : {}),
          ...(input.notes ? { notes: details.notes } : {}),
        },
      });
    }
    return tx.qaAssignment.create({
      data: {
        jobId,
        assignedToId: input.assignedToId ?? null,
        createdById: input.createdById,
        status: input.assignedToId ? QaAssignmentStatus.ASSIGNED : QaAssignmentStatus.OPEN,
        ...details,
      },
    });
  });
}

export async function POST(req: NextRequest) {
  try {
    const session = await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    const body = bodySchema.parse(await req.json());
    if (body.assignedToId) {
      const user = await db.user.findUnique({
        where: { id: body.assignedToId },
        select: { role: true, isActive: true, extraRoles: { select: { role: true } } },
      });
      // Held roles, not only the primary: someone who inspects as a second
      // role is assignable (inspectors reach jobs only by assignment now).
      if (!user?.isActive || !heldRolesOf(user).some((role) => QA_ASSIGNEE_ROLES.includes(role))) {
        return NextResponse.json({ error: "Assign QA to an active QA inspector or OPS manager." }, { status: 400 });
      }
    }

    // NOBODY INSPECTS THEIR OWN CLEAN. Checked for EVERY job in the batch
    // before any row is created, so a bulk assign either applies in full or
    // refuses — half a batch leaves an admin with no idea which jobs took.
    if (body.assignedToId) {
      for (const jobId of body.jobIds) {
        try {
          await assertNotSelfInspection(db, {
            jobId,
            candidateUserId: body.assignedToId,
          });
        } catch (guardErr: any) {
          return NextResponse.json({ error: guardErr.message }, { status: 409 });
        }
      }
    }

    const rows = [];
    for (const jobId of body.jobIds) {
      rows.push(await assignJobInspection(jobId, { ...body, createdById: session.user.id }));
    }

    await db.auditLog.create({
      data: {
        userId: session.user.id,
        action: "QA_ASSIGNMENT_CREATE",
        entity: "QaAssignment",
        entityId: rows.map((row) => row.id).join(","),
        after: { jobIds: body.jobIds, assignedToId: body.assignedToId ?? null } as any,
      },
    });

    return NextResponse.json({ created: rows.length, assignments: rows });
  } catch (err: any) {
    const status = err.message === "UNAUTHORIZED" ? 401 : err.message === "FORBIDDEN" ? 403 : 400;
    return NextResponse.json({ error: err.message }, { status });
  }
}

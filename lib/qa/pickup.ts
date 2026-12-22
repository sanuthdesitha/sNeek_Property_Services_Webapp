import { QaAssignmentStatus } from "@prisma/client";
import { db } from "@/lib/db";
import { assertNotSelfInspection } from "@/lib/qa/self-review";
import { QA_NOT_ASSIGNED_MESSAGE, QaJobAccessError } from "@/lib/qa/job-access";

export type QaPickupInput = {
  jobId: string;
  userId: string;
  earlyStartReason?: string | null;
  /**
   * ADMIN / OPS_MANAGER (held, never an impersonated target): may claim the
   * unowned OPEN row or start an ad-hoc inspection with no assignment. A QA
   * inspector may only start an inspection assigned to them
   * (lib/qa/job-access.ts) — no assignment means no access.
   */
  mayClaimUnowned: boolean;
};

export async function pickUpQaAssignment(input: QaPickupInput) {
  return db.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${input.jobId}))`;
    await assertNotSelfInspection(tx, { jobId: input.jobId, candidateUserId: input.userId, isSelf: true });
    const rows = await tx.qaAssignment.findMany({ where: {
      jobId: input.jobId, status: { in: [QaAssignmentStatus.OPEN, QaAssignmentStatus.ASSIGNED, QaAssignmentStatus.IN_PROGRESS] },
    }, orderBy: { createdAt: "asc" } });
    if (rows.some(row => (row.assignedToId && row.assignedToId !== input.userId) || (row.pickedUpById && row.pickedUpById !== input.userId))) throw new Error("FORBIDDEN");
    const own = rows.find(row => row.assignedToId === input.userId || row.pickedUpById === input.userId);
    if (!own && !input.mayClaimUnowned) throw new QaJobAccessError("QA_NOT_ASSIGNED", QA_NOT_ASSIGNED_MESSAGE);
    const existing = own ?? rows[0];
    // A visit already open (check-in or timer) without a reason still takes one:
    // it is what unlocks inspecting before the cleaner submits.
    const addsReason = Boolean(input.earlyStartReason) && !existing?.earlyStartReason;
    if (existing?.status === QaAssignmentStatus.IN_PROGRESS && existing.pickedUpById === input.userId && !addsReason) return { assignment: existing, unchanged: true };
    const assignment = existing
      ? await tx.qaAssignment.update({ where: { id: existing.id }, data: {
        status: QaAssignmentStatus.IN_PROGRESS, pickedUpById: input.userId, pickedUpAt: existing.pickedUpAt ?? new Date(),
        ...(input.earlyStartReason ? { earlyStartReason: input.earlyStartReason } : {}),
      } })
      : await tx.qaAssignment.create({ data: {
        jobId: input.jobId, status: QaAssignmentStatus.IN_PROGRESS, pickedUpById: input.userId,
        pickedUpAt: new Date(), earlyStartReason: input.earlyStartReason,
      } });
    return { assignment, unchanged: false };
  });
}

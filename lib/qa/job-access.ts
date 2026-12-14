/**
 * WHICH JOBS MAY A QA INSPECTOR OPEN? (security review 2026-12-14)
 *
 * Owner decision: "QA inspector limit to assigned jobs." An inspector reaches a
 * job only through a QaAssignment they own — the office assigned it to them
 * (`assignedToId`) or they performed it (`pickedUpById`, which covers their
 * completed history and reopened amendments). No assignment means no access:
 * not to the job detail, its photos, forms, access details, timer, check-in,
 * report or rework screens.
 *
 * What this replaced: the QA job routes admitted any job whose ACTIVE
 * assignment was not someone else's, so an inspector could open every job with
 * no QA assignment at all, or the unowned OPEN row that auto-assignment creates
 * on every submitted clean — and `pickup` / `timer` would create an assignment
 * for them out of nothing. Unowned OPEN rows are now office work: the office
 * assigns them (job page QA panel, calendar agenda QA, bulk assign).
 *
 * The office — anyone HOLDING ADMIN or OPS_MANAGER, never an impersonated
 * target (whose held roles are the target's alone) — keeps the whole board,
 * as it did before. Ops-manager pack limits are enforced upstream by
 * `enforceOpsRequest` inside the live session guard.
 *
 * Pure decision plus a thin loader, so the rule is tested once and every QA
 * route asks the same question.
 */
import { QaAssignmentStatus, Role, type Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { isQaAssignmentOwner, type QaAssignmentOwnerFields } from "@/lib/qa/ownership";

/** The office roles that see every inspection. */
const QA_OFFICE_ROLES: readonly Role[] = [Role.ADMIN, Role.OPS_MANAGER];

/** Assignment statuses that still mean "somebody is (or will be) inspecting". */
const ACTIVE_QA_STATUSES: readonly QaAssignmentStatus[] = [
  QaAssignmentStatus.OPEN,
  QaAssignmentStatus.ASSIGNED,
  QaAssignmentStatus.IN_PROGRESS,
];

export const QA_NOT_ASSIGNED_MESSAGE =
  "This inspection is not assigned to you. Ask the office to assign it before you open it.";
export const QA_ASSIGNED_ELSEWHERE_MESSAGE = "This inspection is assigned to another inspector.";

export type QaJobAccessViewer = {
  id: string;
  role: Role | string;
  heldRoles?: readonly (Role | string)[] | null;
};

export type QaJobAccessRow = QaAssignmentOwnerFields & { status: QaAssignmentStatus | string };

export type QaJobAccessDecision =
  | { allowed: true; basis: "OFFICE" | "OWN_ASSIGNMENT" }
  | { allowed: false; code: "QA_NOT_ASSIGNED" | "QA_ASSIGNED_ELSEWHERE"; message: string };

export type QaJobAccessOptions = {
  /**
   * Refuse when another inspector owns an ACTIVE assignment on the job, even if
   * this inspector owns an older one. The inspection workspace uses it: only
   * the current inspector works a live inspection.
   */
  rejectForeignActive?: boolean;
};

/** MAY I see the whole QA board? Answered against every HELD role. */
export function isQaOffice(viewer: QaJobAccessViewer): boolean {
  const held = viewer.heldRoles && viewer.heldRoles.length > 0 ? viewer.heldRoles : [viewer.role];
  return held.some((role) => QA_OFFICE_ROLES.includes(role as Role));
}

function isActiveStatus(status: QaAssignmentStatus | string): boolean {
  return ACTIVE_QA_STATUSES.includes(status as QaAssignmentStatus);
}

function ownedBySomeoneElse(row: QaAssignmentOwnerFields, userId: string): boolean {
  return (
    (row.assignedToId != null && row.assignedToId !== userId) ||
    (row.pickedUpById != null && row.pickedUpById !== userId)
  );
}

/** The pure rule. `rows` are the job's QA assignments (cancelled rows are ignored). */
export function decideQaJobAccess(
  viewer: QaJobAccessViewer,
  rows: readonly QaJobAccessRow[],
  options: QaJobAccessOptions = {},
): QaJobAccessDecision {
  if (isQaOffice(viewer)) return { allowed: true, basis: "OFFICE" };

  const live = rows.filter((row) => row.status !== QaAssignmentStatus.CANCELLED);
  if (options.rejectForeignActive && live.some((row) => isActiveStatus(row.status) && ownedBySomeoneElse(row, viewer.id))) {
    return { allowed: false, code: "QA_ASSIGNED_ELSEWHERE", message: QA_ASSIGNED_ELSEWHERE_MESSAGE };
  }
  if (live.some((row) => isQaAssignmentOwner(row, viewer.id))) {
    return { allowed: true, basis: "OWN_ASSIGNMENT" };
  }
  return { allowed: false, code: "QA_NOT_ASSIGNED", message: QA_NOT_ASSIGNED_MESSAGE };
}

type QaAccessDatabase = Pick<Prisma.TransactionClient, "qaAssignment"> | typeof db;

/** Load the job's assignments and decide. One query; the office skips it. */
export async function resolveQaJobAccess(
  viewer: QaJobAccessViewer,
  jobId: string,
  options: QaJobAccessOptions = {},
  database: QaAccessDatabase = db,
): Promise<QaJobAccessDecision> {
  if (isQaOffice(viewer)) return { allowed: true, basis: "OFFICE" };
  const rows = await database.qaAssignment.findMany({
    where: { jobId, status: { not: QaAssignmentStatus.CANCELLED } },
    select: { assignedToId: true, pickedUpById: true, status: true },
  });
  return decideQaJobAccess(viewer, rows, options);
}

/** Thrown by `requireQaJobAccess`; routes answer 403 with its message. */
export class QaJobAccessError extends Error {
  readonly code: "QA_NOT_ASSIGNED" | "QA_ASSIGNED_ELSEWHERE";
  constructor(code: "QA_NOT_ASSIGNED" | "QA_ASSIGNED_ELSEWHERE", message: string) {
    super(message);
    this.name = "QaJobAccessError";
    this.code = code;
  }
}

export async function requireQaJobAccess(
  viewer: QaJobAccessViewer,
  jobId: string,
  options: QaJobAccessOptions = {},
  database: QaAccessDatabase = db,
): Promise<void> {
  const decision = await resolveQaJobAccess(viewer, jobId, options, database);
  if (!decision.allowed) throw new QaJobAccessError(decision.code, decision.message);
}

/** The 403 body for a refused inspector. */
export function qaJobAccessErrorBody(error: QaJobAccessError): { error: string; code: string } {
  return { error: error.message, code: error.code };
}

type CandidateWithRate = { hourlyRate?: number | null };

/**
 * What a QA inspector may NOT read on a job they are assigned to.
 *
 * Pay rates are office information: no current rule shows them to inspectors.
 * The workspaces used colleagues' hourly rates only to pre-fill a "Suggested:
 * hours × rate" rework amount, so without a rate the suggestion is simply not
 * offered and the inspector enters the amount (the office still approves
 * every rework transfer). The job's client price, raw office notes (which carry
 * every cleaner's payout) and the rework pay already set are withheld too.
 * Access details stay: the inspector has to get into the property.
 */
const JOB_FIELDS_WITHHELD_FROM_INSPECTOR = ["fixedPrice", "internalNotes", "reworkPayAmount"] as const;

export function withoutRate<T extends CandidateWithRate>(candidate: T): T {
  return { ...candidate, hourlyRate: null };
}

export function redactQaJobForInspector<T>(job: T): T {
  if (!job || typeof job !== "object") return job;
  const redacted: Record<string, unknown> = { ...(job as Record<string, unknown>) };
  for (const field of JOB_FIELDS_WITHHELD_FROM_INSPECTOR) delete redacted[field];
  const assignments = redacted.assignments;
  if (Array.isArray(assignments)) {
    redacted.assignments = assignments.map((row) => {
      if (!row || typeof row !== "object") return row;
      const { payRate: _payRate, ...rest } = row as Record<string, unknown>;
      const user = rest.user;
      return user && typeof user === "object" ? { ...rest, user: withoutRate(user as CandidateWithRate) } : rest;
    });
  }
  return redacted as T;
}

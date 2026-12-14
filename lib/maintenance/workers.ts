/**
 * Maintenance worker + visit-lifecycle service.
 *
 * A maintenance item (PropertyMaintenanceItem) can be assigned to a
 * MaintenanceWorker. The worker then runs a visit: en route → arrived →
 * clock in / start → clock out / complete, with GPS pings and an outcome.
 * Everything here is the data layer; the admin UI (P2) and the worker portal
 * (P3) call these functions.
 */
import {
  MaintenanceStatus,
  MaintenancePingKind,
  MaintenanceOutcome,
  MaintenanceSource,
  Prisma,
} from "@prisma/client";
import { db } from "@/lib/db";
import { assertNotWithClient } from "@/lib/maintenance/client-handling-guard";
import { assertWorkerNotWaitingForApproval } from "@/lib/maintenance/client-workers";
import { logger } from "@/lib/logger";
import {
  buildJobTaskDraftFromMaintenance,
  statusAfterRouting,
  visitFieldsToClear,
} from "@/lib/maintenance/assignment-routing";

/** The MaintenanceWorker linked to a portal user (role MAINTENANCE), if any. */
export async function getWorkerForUser(userId: string) {
  return db.maintenanceWorker.findUnique({ where: { userId } });
}

/** True when the signed-in user is the worker assigned to this item. */
export async function userIsAssignedWorker(userId: string, itemId: string): Promise<boolean> {
  const item = await db.propertyMaintenanceItem.findUnique({
    where: { id: itemId },
    select: { assignedWorker: { select: { userId: true } } },
  });
  return Boolean(item?.assignedWorker?.userId && item.assignedWorker.userId === userId);
}

export async function listMaintenanceWorkers(opts?: { activeOnly?: boolean }) {
  return db.maintenanceWorker.findMany({
    where: opts?.activeOnly ? { isActive: true } : undefined,
    orderBy: [{ isActive: "desc" }, { isPermanent: "desc" }, { name: "asc" }],
    include: {
      user: { select: { id: true, email: true, isActive: true } },
      _count: { select: { assignments: true } },
    },
  });
}

/**
 * Per worker: how many open items they are the visit worker on, and when they
 * last arrived or clocked in on any item. A worker with no recorded visit has
 * `lastVisitAt: null` (shown as "No visit recorded", never a made-up date).
 */
export async function maintenanceWorkerStats(): Promise<Map<string, { openItems: number; lastVisitAt: Date | null }>> {
  const [open, visits] = await Promise.all([
    db.propertyMaintenanceItem.groupBy({
      by: ["assignedWorkerId"],
      where: {
        assignedWorkerId: { not: null },
        status: { in: [MaintenanceStatus.OPEN, MaintenanceStatus.ACKNOWLEDGED, MaintenanceStatus.IN_PROGRESS, MaintenanceStatus.ORDERED] },
      },
      _count: { _all: true },
    }),
    db.propertyMaintenanceItem.groupBy({
      by: ["assignedWorkerId"],
      where: { assignedWorkerId: { not: null } },
      _max: { arrivedAt: true, clockInAt: true },
    }),
  ]);
  const stats = new Map<string, { openItems: number; lastVisitAt: Date | null }>();
  for (const row of visits) {
    if (!row.assignedWorkerId) continue;
    const times = [row._max.arrivedAt, row._max.clockInAt].filter((value): value is Date => value instanceof Date);
    const last = times.length > 0 ? new Date(Math.max(...times.map((value) => value.getTime()))) : null;
    stats.set(row.assignedWorkerId, { openItems: 0, lastVisitAt: last });
  }
  for (const row of open) {
    if (!row.assignedWorkerId) continue;
    const current = stats.get(row.assignedWorkerId) ?? { openItems: 0, lastVisitAt: null };
    stats.set(row.assignedWorkerId, { ...current, openItems: row._count._all });
  }
  return stats;
}

export async function createMaintenanceWorker(input: {
  name: string;
  phone?: string | null;
  email?: string | null;
  trade?: string | null;
  company?: string | null;
  notes?: string | null;
  createdById?: string | null;
}) {
  const name = input.name.trim();
  if (!name) throw new Error("Worker name is required.");
  return db.maintenanceWorker.create({
    data: {
      name,
      phone: input.phone?.trim() || null,
      email: input.email?.trim() || null,
      trade: input.trade?.trim() || null,
      company: input.company?.trim() || null,
      notes: input.notes?.trim() || null,
      createdById: input.createdById ?? null,
    },
  });
}

/** Assign (or reassign) a maintenance item to a worker and arm the visit. */
export async function assignMaintenanceItem(input: {
  itemId: string;
  workerId: string;
  scheduledFor?: Date | null;
  shareAccess?: boolean;
  contactPersonUserId?: string | null;
  assignedByUserId?: string | null;
}) {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`maintenance-assign:${input.itemId}`}))`;
    const item = await tx.propertyMaintenanceItem.findUnique({
      where: { id: input.itemId },
      select: { status: true, assignedWorkerId: true, scheduledFor: true, shareAccess: true, contactPersonUserId: true },
    });
    if (!item) throw new Error("Maintenance item not found.");
    // Client-handled maintenance: the client is arranging it; ours stay off.
    await assertNotWithClient(tx, input.itemId);
    const unchanged = item.assignedWorkerId === input.workerId
      && (input.scheduledFor === undefined || (input.scheduledFor?.getTime() ?? null) === (item.scheduledFor?.getTime() ?? null))
      && (input.shareAccess === undefined || input.shareAccess === item.shareAccess)
      && (input.contactPersonUserId === undefined || input.contactPersonUserId === item.contactPersonUserId);
    if (unchanged) return { ...await tx.propertyMaintenanceItem.findUniqueOrThrow({ where: { id: input.itemId } }), unchanged: true };
    // A login a client asked for waits for office approval before any work.
    if (item.assignedWorkerId !== input.workerId) await assertWorkerNotWaitingForApproval(tx, input.workerId);
    const nextStatus =
      item.status === MaintenanceStatus.OPEN ? MaintenanceStatus.ACKNOWLEDGED : item.status;
    const updated = await tx.propertyMaintenanceItem.update({
      where: { id: input.itemId },
      data: {
        assignedWorkerId: input.workerId,
        assignedAt: item.assignedWorkerId === input.workerId ? undefined : new Date(),
        assignedByUserId: input.assignedByUserId ?? null,
        scheduledFor: input.scheduledFor,
        shareAccess: input.shareAccess,
        contactPersonUserId: input.contactPersonUserId,
        status: nextStatus,
        // Re-arm the visit so a reassignment starts clean.
        ...(item.assignedWorkerId !== input.workerId ? {
          enRouteAt: null, arrivedAt: null, workStartedAt: null,
          clockInAt: null, clockOutAt: null, outcome: null,
        } : {}),
      },
    });
    await tx.propertyMaintenanceEvent.create({
      data: {
        itemId: input.itemId,
        userId: input.assignedByUserId ?? null,
        fromStatus: item.status,
        toStatus: nextStatus,
        note: "Assigned to a maintenance worker.",
      },
    });
    return { ...updated, unchanged: false };
  });
}

/**
 * CP-8 — route an item to ADMIN rather than to a named worker.
 *
 * The other half of "clients may assign directly to a maintenance worker OR to
 * admin": a client who does not know who should do the work hands it back for
 * triage. Clearing `assignedWorkerId` is the whole mechanism — an unassigned
 * item is exactly what the admin queue already lists — but the visit must be
 * re-armed too, or the next worker inherits the last one's arrival stamps.
 *
 * Everything else on the row (title, photos, quote, cost approval, the CP-7
 * case link, CP-6 role assignments) is untouched, which is what "carrying the
 * full record across" means in practice.
 */
export async function routeMaintenanceToAdmin(input: {
  itemId: string;
  routedByUserId?: string | null;
  note?: string | null;
}) {
  return db.$transaction(async (tx) => {
    const item = await tx.propertyMaintenanceItem.findUnique({
      where: { id: input.itemId },
      select: { status: true },
    });
    if (!item) throw new Error("Maintenance item not found.");
    const nextStatus = statusAfterRouting(item.status, { kind: "ADMIN" }) ?? item.status;
    const updated = await tx.propertyMaintenanceItem.update({
      where: { id: input.itemId },
      data: {
        assignedWorkerId: null,
        assignedAt: null,
        assignedByUserId: input.routedByUserId ?? null,
        scheduledFor: null,
        status: nextStatus,
        ...visitFieldsToClear,
      },
    });
    await tx.propertyMaintenanceEvent.create({
      data: {
        itemId: input.itemId,
        userId: input.routedByUserId ?? null,
        fromStatus: item.status,
        toStatus: nextStatus,
        note: input.note?.trim() || "Sent to admin to arrange.",
      },
    });
    return updated;
  });
}

/**
 * CP-8 — attach a maintenance item to a job and put the work ON that job.
 *
 * "auto-creating the job task on attach": without the task, attaching changes a
 * foreign key and nothing else — the cleaner who turns up never learns there is
 * maintenance to do. Only fires when the job actually changed, so re-saving an
 * item already on a job does not mint duplicate tasks.
 *
 * The task write is best-effort: the attach itself is already committed, and a
 * failed task must not roll back the link.
 */
export async function attachMaintenanceItemToJob(input: {
  itemId: string;
  jobId: string;
  actorUserId?: string | null;
}) {
  return db.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`maintenance-task:${input.itemId}`}))`;
    const item = await tx.propertyMaintenanceItem.findUnique({
      where: { id: input.itemId }, include: { property: { select: { clientId: true } } },
    });
    if (!item) throw new Error("Maintenance item not found.");
    const job = await tx.job.findUnique({ where: { id: input.jobId }, select: { propertyId: true, status: true } });
    if (!job || job.propertyId !== item.propertyId) throw new Error("Choose a job for the same property.");
    if (["SUBMITTED", "QA_REVIEW", "COMPLETED", "INVOICED"].includes(job.status)) throw new Error("Choose a job that has not been submitted.");
    const tasks = await tx.jobTask.findMany({
      where: { metadata: { path: ["maintenanceItemId"], equals: item.id }, executionStatus: { not: "CANCELLED" } },
    });
    if (tasks.some(task => task.jobId !== input.jobId && task.executionStatus !== "OPEN")) {
      throw new Error("This maintenance task already has work recorded. Review it before moving jobs.");
    }
    const existing = tasks.find(task => task.jobId === input.jobId);
    await tx.jobTask.updateMany({
      where: { id: { in: tasks.filter(task => task.jobId !== input.jobId && task.executionStatus === "OPEN").map(task => task.id) } },
      data: { executionStatus: "CANCELLED" },
    });
    if (!existing) {
      const draft = buildJobTaskDraftFromMaintenance({ title: item.title, description: item.description, raisedByClient: item.source === MaintenanceSource.CLIENT });
      await tx.jobTask.create({ data: {
        jobId: input.jobId, propertyId: item.propertyId, clientId: item.property?.clientId ?? null,
        ...draft, requestedByUserId: input.actorUserId ?? null,
        metadata: { maintenanceItemId: item.id },
      } });
    }
    return tx.propertyMaintenanceItem.update({ where: { id: item.id }, data: { jobId: input.jobId } });
  });
}

export async function recordMaintenancePing(input: {
  itemId: string;
  workerId?: string | null;
  lat: number;
  lng: number;
  accuracy?: number | null;
  kind?: MaintenancePingKind;
}) {
  return db.maintenanceLocationPing.create({
    data: {
      itemId: input.itemId,
      workerId: input.workerId ?? null,
      lat: input.lat,
      lng: input.lng,
      accuracy: input.accuracy ?? null,
      kind: input.kind ?? MaintenancePingKind.PING,
    },
  });
}

export type MaintenanceVisitEvent =
  | "EN_ROUTE"
  | "ARRIVED"
  | "CLOCK_IN"
  | "START"
  | "CLOCK_OUT"
  | "COMPLETE";

/**
 * Advance a maintenance visit. Stamps the matching timestamp, moves the item
 * status sensibly, drops a GPS marker when coordinates are supplied, and (on
 * COMPLETE) records the outcome + notes + finish photos and resolves the item.
 */
export async function setMaintenanceVisitState(input: {
  itemId: string;
  workerId?: string | null;
  event: MaintenanceVisitEvent;
  lat?: number | null;
  lng?: number | null;
  accuracy?: number | null;
  outcome?: MaintenanceOutcome | null;
  /** The earlier outcome value a screen sent, when it was mapped (lib/maintenance/visit-outcomes.ts). */
  originalOutcome?: string | null;
  workerNote?: string | null;
  issuesNote?: string | null;
  finishPhotoKeys?: string[] | null;
  userId?: string | null;
}) {
  const now = new Date();
  const data: Prisma.PropertyMaintenanceItemUpdateInput = {};
  let nextStatus: MaintenanceStatus | null = null;
  let pingKind: MaintenancePingKind | null = null;

  switch (input.event) {
    case "EN_ROUTE":
      data.enRouteAt = now;
      nextStatus = MaintenanceStatus.IN_PROGRESS;
      break;
    case "ARRIVED":
      data.arrivedAt = now;
      pingKind = MaintenancePingKind.ARRIVED;
      break;
    case "CLOCK_IN":
      data.clockInAt = now;
      data.workStartedAt = now;
      nextStatus = MaintenanceStatus.IN_PROGRESS;
      pingKind = MaintenancePingKind.CLOCK_IN;
      break;
    case "START":
      data.workStartedAt = now;
      nextStatus = MaintenanceStatus.IN_PROGRESS;
      break;
    case "CLOCK_OUT":
      data.clockOutAt = now;
      pingKind = MaintenancePingKind.CLOCK_OUT;
      break;
    case "COMPLETE":
      data.clockOutAt = now;
      data.resolvedAt = now;
      nextStatus = MaintenanceStatus.RESOLVED;
      if (input.outcome) data.outcome = input.outcome;
      if (input.outcome && input.originalOutcome) data.originalOutcome = input.originalOutcome;
      if (input.workerNote != null) data.workerNote = input.workerNote;
      if (input.issuesNote != null) data.issuesNote = input.issuesNote;
      if (input.finishPhotoKeys) data.finishPhotoKeys = input.finishPhotoKeys as Prisma.InputJsonValue;
      break;
  }

  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`maintenance-visit:${input.itemId}`}))`;
    const item = await tx.propertyMaintenanceItem.findUnique({
      where: { id: input.itemId },
      select: { status: true, resolvedByUserId: true, enRouteAt: true, arrivedAt: true, clockInAt: true, workStartedAt: true, clockOutAt: true, resolvedAt: true },
    });
    if (!item) throw new Error("Maintenance item not found.");
    const field = ({ EN_ROUTE: "enRouteAt", ARRIVED: "arrivedAt", CLOCK_IN: "clockInAt", START: "workStartedAt", CLOCK_OUT: "clockOutAt", COMPLETE: "resolvedAt" } as const)[input.event];
    if (item[field]) throw new Error("This visit step has already been recorded.");
    if (item.status === MaintenanceStatus.RESOLVED || item.status === MaintenanceStatus.DISMISSED) throw new Error("Reopen the maintenance item before recording another visit.");
    if ((input.event === "CLOCK_OUT" || input.event === "COMPLETE") && !item.clockInAt && !item.workStartedAt) throw new Error("Start the visit before completing it.");
    if (input.event === "COMPLETE" && (!input.outcome || !input.finishPhotoKeys?.length)) throw new Error("Record the outcome and completion photo before completing the visit.");

    if (nextStatus) data.status = nextStatus;
    if (input.event === "COMPLETE" && input.userId) {
      data.resolvedBy = { connect: { id: input.userId } };
    }

    const updated = await tx.propertyMaintenanceItem.update({
      where: { id: input.itemId },
      data,
    });

    if (nextStatus && nextStatus !== item.status) {
      await tx.propertyMaintenanceEvent.create({
        data: {
          itemId: input.itemId,
          userId: input.userId ?? null,
          fromStatus: item.status,
          toStatus: nextStatus,
          note: `Maintenance visit: ${input.event.replace(/_/g, " ").toLowerCase()}.`,
        },
      });
    }

    if (pingKind && typeof input.lat === "number" && typeof input.lng === "number") {
      await tx.maintenanceLocationPing.create({
        data: {
          itemId: input.itemId,
          workerId: input.workerId ?? null,
          lat: input.lat,
          lng: input.lng,
          accuracy: input.accuracy ?? null,
          kind: pingKind,
        },
      });
    }

    return updated;
  });
}

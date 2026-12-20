import "server-only";
/**
 * Linen on one laundry run, for the cleaner at the job and the laundry team
 * at the stop. It adds to the existing LaundryTask: bags stay in bag custody,
 * and a piece count that differs opens the existing LaundryQuantityException
 * (unit "pieces"). Every call rechecks the pilot, the role and the scope.
 */
import { Prisma, Role } from "@prisma/client";
import { z } from "zod";
import { db } from "@/lib/db";
import { currentBagRecords } from "@/lib/laundry/bag-custody";
import { propertyIsVisibleToLaundry } from "@/lib/laundry/teams";
import { isPilotOn } from "@/lib/pilots/state";
import { LinenError, loadLinenSettings, loadPieceTypes } from "./catalog";
import {
  LINEN_COUNT_STAGES,
  LINEN_REPORT_REASONS,
  pieceCountLinesInput,
  pieceDifferences,
  resolveLinenMethod,
  stageComparedWith,
  totalPieces,
  type BedLevel,
  type LinenCountStage,
  type LinenMethod,
  type PieceCountLine,
  type PieceDifference,
} from "./model";
import { verifyOwnLinenPhoto } from "./photo";
import { loadBeds } from "./property";

export type RunActor = { id: string; role: Role };

const FIELD_ROLES: Role[] = [Role.CLEANER, Role.LAUNDRY, Role.ADMIN, Role.OPS_MANAGER];
const ACTIVE_ASSIGNMENT = { removedAt: null, responseStatus: { in: ["PENDING", "ACCEPTED"] as ("PENDING" | "ACCEPTED")[] } };

type ScopedTask = {
  id: string;
  jobId: string;
  propertyId: string;
  voidedAt: Date | null;
  property: { name: string; linenMethod: string | null; client: { linenMethod: string | null } | null };
};

/** The run, if this person may see it now. Cleaner: assigned to the job. Laundry: the property is theirs. */
async function scopedTask(actor: RunActor, where: { jobId: string } | { id: string }): Promise<ScopedTask> {
  if (!FIELD_ROLES.includes(actor.role)) throw new LinenError(403, "Your account cannot see this run.");
  const task = await db.laundryTask.findUnique({
    where,
    include: {
      property: { select: { name: true, accessInfo: true, laundryEnabled: true, linenMethod: true, client: { select: { linenMethod: true } } } },
      job: { select: { assignments: { where: { userId: actor.id, ...ACTIVE_ASSIGNMENT }, select: { id: true } } } },
    },
  });
  if (!task) throw new LinenError(404, "This job has no laundry run.");
  if (actor.role === Role.CLEANER && !task.job.assignments.length) throw new LinenError(403, "This job is not assigned to you.");
  if (actor.role === Role.LAUNDRY && !propertyIsVisibleToLaundry(task.property, actor.id)) throw new LinenError(403, "This run is not available to you.");
  return task;
}

export type RunBed = {
  id: string;
  name: string;
  kitName: string | null;
  kitItems: { pieceTypeId: string; pieceName: string; quantity: number }[];
  level: BedLevel;
  cleanOnSite: number | null;
};

export type RunBag = { bagId: string; bedId: string | null; status: string; version: number; thisRun: boolean };

export type RunCount = { stage: LinenCountStage; lines: PieceCountLine[]; total: number; createdAt: string };

export type RunLinenView =
  | { pilotOn: false }
  | {
      pilotOn: true;
      taskId: string;
      jobId: string;
      propertyId: string;
      propertyName: string;
      method: LinenMethod;
      beds: RunBed[];
      pieces: { id: string; name: string }[];
      bags: RunBag[];
      /** Latest count at each stage of this run. */
      counts: RunCount[];
      /** The cleaner's count on the property's previous run, as a guide. Null when there is none. */
      usual: PieceCountLine[] | null;
      reports: { id: string; bedName: string | null; pieceName: string; quantity: number; reason: string; status: string }[];
    };

function parseLines(raw: unknown): PieceCountLine[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    const row = entry as Record<string, unknown>;
    return typeof row?.pieceTypeId === "string" && typeof row.name === "string" && Number.isInteger(row.count)
      ? [{ pieceTypeId: row.pieceTypeId, name: row.name, count: row.count as number }]
      : [];
  });
}

function isStage(value: string): value is LinenCountStage {
  return (LINEN_COUNT_STAGES as readonly string[]).includes(value);
}

export async function loadRunLinen(actor: RunActor, where: { jobId: string } | { id: string }): Promise<RunLinenView> {
  const task = await scopedTask(actor, where);
  if (!(await isPilotOn("linen-tracking", { userId: actor.id, propertyId: task.propertyId }))) return { pilotOn: false };
  const [settings, beds, pieces, kits, bagRecords, counts, previous, reports] = await Promise.all([
    loadLinenSettings(),
    loadBeds(task.propertyId, db, true),
    loadPieceTypes(),
    db.linenKit.findMany({ include: { items: { include: { pieceType: { select: { name: true } } } } } }),
    currentBagRecords([task.propertyId]),
    db.linenPieceCount.findMany({ where: { laundryTaskId: task.id }, orderBy: { createdAt: "desc" } }),
    db.linenPieceCount.findFirst({ where: { propertyId: task.propertyId, stage: "CLEANER_PACKED", laundryTaskId: { not: task.id } }, orderBy: { createdAt: "desc" } }),
    db.linenReport.findMany({ where: { jobId: task.jobId }, orderBy: { createdAt: "desc" }, take: 30 }),
  ]);
  const latest: RunCount[] = [];
  for (const row of counts) {
    if (!isStage(row.stage) || latest.some((entry) => entry.stage === row.stage)) continue;
    latest.push({ stage: row.stage, lines: parseLines(row.lines), total: row.total, createdAt: row.createdAt.toISOString() });
  }
  return {
    pilotOn: true,
    taskId: task.id,
    jobId: task.jobId,
    propertyId: task.propertyId,
    propertyName: task.property.name,
    method: resolveLinenMethod({ propertyMethod: task.property.linenMethod, clientMethod: task.property.client?.linenMethod, defaultMethod: settings.defaultMethod }).method,
    beds: beds.map((bed) => ({
      id: bed.id,
      name: bed.name,
      kitName: bed.kitName,
      kitItems: (kits.find((kit) => kit.id === bed.kitId)?.items ?? []).map((item) => ({ pieceTypeId: item.pieceTypeId, pieceName: item.pieceType.name, quantity: item.quantity })),
      level: bed.standing.level,
      cleanOnSite: bed.standing.cleanOnSite,
    })),
    pieces: pieces.filter((piece) => piece.isActive).map((piece) => ({ id: piece.id, name: piece.name })),
    bags: bagRecords
      .filter((record) => record.taskId === task.id || record.status !== "RETURNED")
      .map((record) => ({ bagId: record.bagId, bedId: record.bedId ?? null, status: record.status, version: record.version, thisRun: record.taskId === task.id })),
    counts: latest,
    usual: previous ? parseLines(previous.lines) : null,
    reports: reports.map((row) => ({
      id: row.id,
      bedName: beds.find((bed) => bed.id === row.bedId)?.name ?? null,
      pieceName: row.pieceName,
      quantity: row.quantity,
      reason: row.reason,
      status: row.status,
    })),
  };
}

const requestId = z.string().uuid();

export const linenReportInput = z.object({
  requestId,
  jobId: z.string().min(1).max(64),
  bedId: z.string().min(1).max(64).nullable(),
  pieceTypeId: z.string().min(1).max(64),
  quantity: z.number().int().min(1).max(50),
  reason: z.enum(LINEN_REPORT_REASONS),
  photoKey: z.string().max(300).nullable(),
  note: z.string().trim().max(1000).nullable(),
});
export type LinenReportInput = z.infer<typeof linenReportInput>;

async function requirePilot(actor: RunActor, propertyId: string): Promise<void> {
  if (!(await isPilotOn("linen-tracking", { userId: actor.id, propertyId }))) {
    throw new LinenError(409, "Linen tracking is switched off for this property.");
  }
}

/**
 * A cleaner tells the office a kit was short or a piece is damaged. It is a
 * claim to review: nothing is written off and no set count changes here.
 * A stained or torn piece needs a photo; a piece that is not there cannot be
 * photographed, so the photo is optional for it.
 */
export async function recordLinenReport(actor: RunActor, input: LinenReportInput): Promise<{ id: string }> {
  if (actor.role !== Role.CLEANER && actor.role !== Role.ADMIN) throw new LinenError(403, "Only the cleaner on the job reports linen here.");
  const task = await scopedTask(actor, { jobId: input.jobId });
  if (task.voidedAt) throw new LinenError(409, "This run was voided by the office.");
  await requirePilot(actor, task.propertyId);
  const repeated = await db.linenReport.findUnique({ where: { requestId: input.requestId }, select: { id: true, jobId: true, reportedById: true } });
  if (repeated) {
    if (repeated.jobId !== task.jobId || repeated.reportedById !== actor.id) throw new LinenError(409, "That request was already used. Try again.");
    return { id: repeated.id };
  }
  const [piece, bed] = await Promise.all([
    db.linenPieceType.findFirst({ where: { id: input.pieceTypeId, isActive: true } }),
    input.bedId ? db.propertyLinenBed.findFirst({ where: { id: input.bedId, propertyId: task.propertyId, isActive: true }, select: { id: true } }) : null,
  ]);
  if (!piece) throw new LinenError(400, "That piece is no longer on the list. Reload and pick again.");
  if (input.bedId && !bed) throw new LinenError(400, "That bed is not at this property.");
  const photo = input.reason === "NOT_THERE" && !input.photoKey ? null : await verifyOwnLinenPhoto(input.photoKey, actor.id);
  try {
    return await db.$transaction(async (tx) => {
      const row = await tx.linenReport.create({
        data: {
          propertyId: task.propertyId,
          jobId: task.jobId,
          bedId: input.bedId,
          pieceTypeId: piece.id,
          pieceName: piece.name,
          quantity: input.quantity,
          reason: input.reason,
          photoKey: photo?.photoKey ?? null,
          photoUrl: photo?.photoUrl ?? null,
          note: input.note,
          reportedById: actor.id,
          requestId: input.requestId,
        },
      });
      await tx.auditLog.create({
        data: { userId: actor.id, jobId: task.jobId, action: "LINEN_REPORTED", entity: "LinenReport", entityId: row.id, after: { piece: piece.name, quantity: input.quantity, reason: input.reason, bedId: input.bedId } },
      });
      return { id: row.id };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const saved = await db.linenReport.findUnique({ where: { requestId: input.requestId }, select: { id: true } });
      if (saved) return saved;
    }
    throw error;
  }
}

export const pieceCountInput = z.object({
  requestId,
  taskId: z.string().min(1).max(64),
  stage: z.enum(LINEN_COUNT_STAGES),
  lines: pieceCountLinesInput,
  /** Required when the count differs from the stage before. */
  reason: z.string().trim().max(1000).nullable(),
  photoKey: z.string().max(300).nullable(),
});
export type PieceCountInput = z.infer<typeof pieceCountInput>;

export type PieceCountResult = {
  id: string;
  /** False when there was no earlier count to compare with: unknown, not a match. */
  compared: boolean;
  differences: PieceDifference[];
  exceptionId: string | null;
};

/** The pickupConfirmationId of an exception opened by a piece count: there is no confirmation row behind it. */
export function pieceCountExceptionKey(countId: string): string {
  return `linen-count:${countId}`;
}

/**
 * Save one count of the pieces in a run's bag. The cleaner records what went
 * in; the laundry records what arrived and what is sent back. A count that
 * differs from the stage before must carry a reason and a photo, and opens a
 * bag exception for the office the same moment. With nothing to compare
 * against, the count is saved and marked as not compared.
 */
export async function recordPieceCount(actor: RunActor, input: PieceCountInput): Promise<PieceCountResult> {
  const cleanerStage = input.stage === "CLEANER_PACKED";
  if (actor.role === Role.CLEANER && !cleanerStage) throw new LinenError(403, "The laundry team records what arrived and what is sent back.");
  if (actor.role === Role.LAUNDRY && cleanerStage) throw new LinenError(403, "The cleaner records what went into the bag.");
  const task = await scopedTask(actor, { id: input.taskId });
  if (task.voidedAt) throw new LinenError(409, "This run was voided by the office.");
  await requirePilot(actor, task.propertyId);
  const settings = await loadLinenSettings();
  const method = resolveLinenMethod({ propertyMethod: task.property.linenMethod, clientMethod: task.property.client?.linenMethod, defaultMethod: settings.defaultMethod }).method;
  if (method !== "PIECE_COUNT") throw new LinenError(409, "This property uses kits, so pieces are not counted.");

  const repeated = await db.linenPieceCount.findUnique({ where: { requestId: input.requestId } });
  if (repeated) {
    if (repeated.laundryTaskId !== task.id || repeated.recordedById !== actor.id) throw new LinenError(409, "That request was already used. Try again.");
    const exception = await db.laundryQuantityException.findUnique({ where: { pickupConfirmationId: pieceCountExceptionKey(repeated.id) }, select: { id: true, baseline: true } });
    const saved = (exception?.baseline as Record<string, unknown> | null)?.differences;
    const earlierStage = stageComparedWith(input.stage);
    const earlier = earlierStage
      ? await db.linenPieceCount.findFirst({ where: { laundryTaskId: task.id, stage: earlierStage, createdAt: { lt: repeated.createdAt } }, select: { id: true } })
      : null;
    return { id: repeated.id, compared: Boolean(earlier), differences: Array.isArray(saved) ? (saved as PieceDifference[]) : [], exceptionId: exception?.id ?? null };
  }

  const types = await db.linenPieceType.findMany({ where: { id: { in: input.lines.map((line) => line.pieceTypeId) } }, select: { id: true, name: true } });
  if (types.length !== input.lines.length) throw new LinenError(400, "One of the pieces is no longer on the list. Reload and count again.");
  const lines: PieceCountLine[] = input.lines.map((line) => ({ pieceTypeId: line.pieceTypeId, name: types.find((type) => type.id === line.pieceTypeId)!.name, count: line.count }));
  const comparedWith = stageComparedWith(input.stage);
  const before = comparedWith
    ? await db.linenPieceCount.findFirst({ where: { laundryTaskId: task.id, stage: comparedWith }, orderBy: { createdAt: "desc" } })
    : null;
  const expected = before ? parseLines(before.lines) : null;
  const differences = expected ? pieceDifferences(expected, lines) : [];
  let photo: { photoKey: string; photoUrl: string } | null = null;
  if (differences.length) {
    if (!input.reason || input.reason.length < 3) throw new LinenError(400, "Say why the count is different.");
    photo = await verifyOwnLinenPhoto(input.photoKey, actor.id);
  }
  const total = totalPieces(lines);
  if (total === 0 && differences.length === 0) throw new LinenError(400, "Count the pieces before saving. Nothing was counted.");
  try {
    return await db.$transaction(async (tx) => {
      const count = await tx.linenPieceCount.create({
        data: { laundryTaskId: task.id, propertyId: task.propertyId, jobId: task.jobId, stage: input.stage, lines, total, recordedById: actor.id, requestId: input.requestId },
      });
      let exceptionId: string | null = null;
      if (differences.length && before && photo) {
        const baseline = { unit: "pieces", stage: input.stage, comparedWith, countId: count.id, comparedCountId: before.id, differences, expectedLines: expected, actualLines: lines };
        const exception = await tx.laundryQuantityException.create({
          data: {
            laundryTaskId: task.id,
            originalTaskId: task.id,
            propertyId: task.propertyId,
            jobId: task.jobId,
            pickupConfirmationId: pieceCountExceptionKey(count.id),
            unit: "pieces",
            expectedCount: before.total,
            actualCount: total,
            baseline: baseline as unknown as Prisma.InputJsonValue,
            reason: input.reason!,
            photoKey: photo.photoKey,
            photoUrl: photo.photoUrl,
            reportedById: actor.id,
          },
        });
        exceptionId = exception.id;
        await tx.auditLog.create({
          data: { userId: actor.id, jobId: task.jobId, action: "LAUNDRY_QUANTITY_EXCEPTION_OPENED", entity: "LaundryQuantityException", entityId: exception.id, after: { unit: "pieces", stage: input.stage, expectedCount: before.total, actualCount: total, differences } },
        });
      }
      await tx.auditLog.create({
        data: { userId: actor.id, jobId: task.jobId, action: "LINEN_PIECES_COUNTED", entity: "LinenPieceCount", entityId: count.id, after: { stage: input.stage, total, compared: Boolean(before), differs: differences.length > 0 } },
      });
      return { id: count.id, compared: Boolean(before), differences, exceptionId };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new LinenError(409, "That count was already saved. Reload to see it.");
    }
    throw error;
  }
}

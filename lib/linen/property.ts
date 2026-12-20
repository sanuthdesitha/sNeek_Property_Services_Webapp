import "server-only";
/**
 * Linen at one property and across properties: beds with their target sets
 * and standing, the office's write-offs, cleaner reports waiting for review,
 * and the losses view. Office roles only; routes check the live role.
 */
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { db } from "@/lib/db";
import { currentBagRecords, type BagRecord } from "@/lib/laundry/bag-custody";
import { LinenError, loadKits, loadLinenSettings, loadPieceTypes, type KitRow, type PieceTypeRow } from "./catalog";
import {
  LINEN_MAX_SETS,
  LINEN_METHODS,
  LINEN_WRITE_OFF_REASONS,
  bedStanding,
  costTotal,
  resolveLinenMethod,
  setsLostToWriteOffs,
  type BedStanding,
  type CostTotal,
  type LinenMethod,
  type LinenSettings,
  type ResolvedLinenMethod,
} from "./model";
import { verifyOwnLinenPhoto } from "./photo";

type Tx = Prisma.TransactionClient;
type Client = Tx | typeof db;

const BAG_OUT = new Set(["REGISTERED", "PICKED_UP"]);

export type BedRow = {
  id: string;
  propertyId: string;
  name: string;
  kitId: string | null;
  kitName: string | null;
  targetSets: number;
  setsHeld: number | null;
  setsCountedAt: string | null;
  isActive: boolean;
  standing: BedStanding;
};

type BedRecord = {
  id: string;
  propertyId: string;
  name: string;
  kitId: string | null;
  targetSets: number;
  setsHeld: number | null;
  setsCountedAt: Date | null;
  isActive: boolean;
  kit: { name: string; items: { pieceTypeId: string; quantity: number }[] } | null;
};

const bedInclude = { kit: { select: { name: true, items: { select: { pieceTypeId: true, quantity: true } } } } } as const;

/** Standing for each bed: bags out come from bag custody, sets lost from write-offs made after the last count. */
export async function standBeds(beds: BedRecord[], client: Client = db, bags?: BagRecord[]): Promise<BedRow[]> {
  if (!beds.length) return [];
  const bedIds = beds.map((bed) => bed.id);
  const records = bags ?? (await currentBagRecords(Array.from(new Set(beds.map((bed) => bed.propertyId))), client));
  const writeOffs = await client.linenWriteOff.findMany({
    where: { bedId: { in: bedIds } },
    select: { bedId: true, pieceTypeId: true, quantity: true, createdAt: true },
  });
  return beds.map((bed) => {
    const atLaundry = records.filter((record) => record.bedId === bed.id && BAG_OUT.has(record.status)).length;
    const later = writeOffs.filter((row) => row.bedId === bed.id && (!bed.setsCountedAt || row.createdAt > bed.setsCountedAt));
    const standing = bedStanding({
      targetSets: bed.targetSets,
      setsHeld: bed.setsHeld,
      setsLostSinceCount: setsLostToWriteOffs(bed.kit?.items ?? [], later),
      atLaundry,
    });
    return {
      id: bed.id,
      propertyId: bed.propertyId,
      name: bed.name,
      kitId: bed.kitId,
      kitName: bed.kit?.name ?? null,
      targetSets: bed.targetSets,
      setsHeld: bed.setsHeld,
      setsCountedAt: bed.setsCountedAt?.toISOString() ?? null,
      isActive: bed.isActive,
      standing,
    };
  });
}

export async function loadBeds(propertyId: string, client: Client = db, activeOnly = false): Promise<BedRow[]> {
  const beds = await client.propertyLinenBed.findMany({
    where: { propertyId, ...(activeOnly ? { isActive: true } : {}) },
    include: bedInclude,
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  });
  return standBeds(beds, client);
}

export type WriteOffRow = {
  id: string;
  createdAt: string;
  pieceName: string;
  quantity: number;
  reason: string;
  bedName: string | null;
  photoUrl: string;
  unitCostCents: number | null;
  byName: string | null;
  fromReport: boolean;
  fromException: boolean;
};

export type ReportRow = {
  id: string;
  createdAt: string;
  propertyId: string;
  propertyName: string;
  jobId: string;
  bedId: string | null;
  bedName: string | null;
  pieceTypeId: string;
  pieceName: string;
  quantity: number;
  reason: string;
  photoUrl: string | null;
  note: string | null;
  byName: string | null;
};

async function names(client: Client, userIds: string[]): Promise<Map<string, string>> {
  const rows = userIds.length ? await client.user.findMany({ where: { id: { in: Array.from(new Set(userIds)) } }, select: { id: true, name: true } }) : [];
  return new Map(rows.map((row) => [row.id, row.name ?? "Unnamed"]));
}

export async function loadOpenReports(where: Prisma.LinenReportWhereInput, client: Client = db): Promise<ReportRow[]> {
  const rows = await client.linenReport.findMany({ where: { ...where, status: "OPEN" }, orderBy: { createdAt: "desc" }, take: 100 });
  if (!rows.length) return [];
  const [people, properties, beds] = await Promise.all([
    names(client, rows.map((row) => row.reportedById)),
    client.property.findMany({ where: { id: { in: rows.map((row) => row.propertyId) } }, select: { id: true, name: true } }),
    client.propertyLinenBed.findMany({ where: { id: { in: rows.flatMap((row) => (row.bedId ? [row.bedId] : [])) } }, select: { id: true, name: true } }),
  ]);
  return rows.map((row) => ({
    id: row.id,
    createdAt: row.createdAt.toISOString(),
    propertyId: row.propertyId,
    propertyName: properties.find((property) => property.id === row.propertyId)?.name ?? "Property no longer available",
    jobId: row.jobId,
    bedId: row.bedId,
    bedName: beds.find((bed) => bed.id === row.bedId)?.name ?? null,
    pieceTypeId: row.pieceTypeId,
    pieceName: row.pieceName,
    quantity: row.quantity,
    reason: row.reason,
    photoUrl: row.photoUrl,
    note: row.note,
    byName: people.get(row.reportedById) ?? null,
  }));
}

export type PropertyLinenView = {
  property: { id: string; name: string; clientName: string | null; bagLabel: string | null; bagColor: string | null };
  storedMethod: LinenMethod | null;
  clientMethod: LinenMethod | null;
  resolved: ResolvedLinenMethod;
  settings: LinenSettings;
  beds: BedRow[];
  kits: KitRow[];
  pieces: PieceTypeRow[];
  writeOffs: WriteOffRow[];
  lossTotal: CostTotal;
  lossDays: number;
  reports: ReportRow[];
};

export const PROPERTY_LOSS_DAYS = 90;

function asMethod(value: string | null): LinenMethod | null {
  return (LINEN_METHODS as readonly string[]).includes(value ?? "") ? (value as LinenMethod) : null;
}

export async function loadPropertyLinen(propertyId: string, now = new Date()): Promise<PropertyLinenView> {
  const property = await db.property.findUnique({
    where: { id: propertyId },
    select: { id: true, name: true, linenMethod: true, laundryBagLabel: true, laundryBagColor: true, client: { select: { name: true, linenMethod: true } } },
  });
  if (!property) throw new LinenError(404, "That property no longer exists.");
  const since = new Date(now.getTime() - PROPERTY_LOSS_DAYS * 86_400_000);
  const [settings, beds, kits, pieces, writeOffs, reports] = await Promise.all([
    loadLinenSettings(),
    loadBeds(propertyId),
    loadKits(),
    loadPieceTypes(),
    db.linenWriteOff.findMany({ where: { propertyId, createdAt: { gte: since } }, orderBy: { createdAt: "desc" }, take: 200 }),
    loadOpenReports({ propertyId }),
  ]);
  const people = await names(db, writeOffs.map((row) => row.createdById));
  return {
    property: { id: property.id, name: property.name, clientName: property.client?.name ?? null, bagLabel: property.laundryBagLabel, bagColor: property.laundryBagColor },
    storedMethod: asMethod(property.linenMethod),
    clientMethod: asMethod(property.client?.linenMethod ?? null),
    resolved: resolveLinenMethod({ propertyMethod: property.linenMethod, clientMethod: property.client?.linenMethod, defaultMethod: settings.defaultMethod }),
    settings,
    beds,
    kits,
    pieces,
    writeOffs: writeOffs.map((row) => ({
      id: row.id,
      createdAt: row.createdAt.toISOString(),
      pieceName: row.pieceName,
      quantity: row.quantity,
      reason: row.reason,
      bedName: beds.find((bed) => bed.id === row.bedId)?.name ?? null,
      photoUrl: row.photoUrl,
      unitCostCents: row.unitCostCents,
      byName: people.get(row.createdById) ?? null,
      fromReport: Boolean(row.sourceReportId),
      fromException: Boolean(row.sourceExceptionId),
    })),
    lossTotal: costTotal(writeOffs),
    lossDays: PROPERTY_LOSS_DAYS,
    reports,
  };
}

const requestId = z.string().uuid();

export const propertyAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("setMethod"), method: z.enum(LINEN_METHODS).nullable() }),
  z.object({
    action: z.literal("saveBed"),
    id: z.string().min(1).max(64).nullable(),
    name: z.string().trim().min(1, "Give the bed a name.").max(80),
    kitId: z.string().min(1).max(64).nullable(),
    targetSets: z.number().int().min(1).max(LINEN_MAX_SETS),
    /** Complete sets counted now. Null = not counted. Sending a number records a fresh count. */
    setsHeld: z.number().int().min(0).max(LINEN_MAX_SETS * 2).nullable(),
    recount: z.boolean(),
    isActive: z.boolean(),
  }),
  z.object({
    action: z.literal("writeOff"),
    requestId,
    bedId: z.string().min(1).max(64).nullable(),
    pieceTypeId: z.string().min(1).max(64),
    quantity: z.number().int().min(1).max(200),
    reason: z.enum(LINEN_WRITE_OFF_REASONS),
    photoKey: z.string().max(300).nullable(),
    note: z.string().trim().max(1000).nullable(),
    sourceReportId: z.string().min(1).max(64).nullable(),
    sourceExceptionId: z.string().min(1).max(64).nullable(),
  }),
  z.object({
    action: z.literal("dismissReport"),
    reportId: z.string().min(1).max(64),
    note: z.string().trim().min(3, "Say why nothing is written off.").max(1000),
  }),
]);
export type PropertyAction = z.infer<typeof propertyAction>;

export async function applyPropertyAction(actorId: string, propertyId: string, input: PropertyAction, now = new Date()): Promise<void> {
  if (input.action === "writeOff") return writeOff(actorId, propertyId, input, now);
  await db.$transaction(async (tx) => {
    const property = await tx.property.findUnique({ where: { id: propertyId }, select: { id: true } });
    if (!property) throw new LinenError(404, "That property no longer exists.");
    if (input.action === "setMethod") {
      await tx.property.update({ where: { id: propertyId }, data: { linenMethod: input.method } });
      await tx.auditLog.create({ data: { userId: actorId, action: "LINEN_PROPERTY_METHOD_CHANGED", entity: "Property", entityId: propertyId, after: { method: input.method } } });
      return;
    }
    if (input.action === "saveBed") {
      if (input.kitId && !(await tx.linenKit.findUnique({ where: { id: input.kitId }, select: { id: true } }))) {
        throw new LinenError(400, "That kit no longer exists. Reload and pick again.");
      }
      const base = { name: input.name, kitId: input.kitId, targetSets: input.targetSets, isActive: input.isActive };
      const count = input.recount ? { setsHeld: input.setsHeld, setsCountedAt: input.setsHeld === null ? null : now } : {};
      let bedId = input.id;
      if (bedId) {
        const changed = await tx.propertyLinenBed.updateMany({ where: { id: bedId, propertyId }, data: { ...base, ...count } });
        if (!changed.count) throw new LinenError(404, "That bed no longer exists. Reload and try again.");
      } else {
        const created = await tx.propertyLinenBed.create({
          data: { ...base, ...count, propertyId, sortOrder: await tx.propertyLinenBed.count({ where: { propertyId } }) },
        });
        bedId = created.id;
      }
      await tx.auditLog.create({ data: { userId: actorId, action: "LINEN_BED_SAVED", entity: "PropertyLinenBed", entityId: bedId, after: { ...base, ...(input.recount ? { setsHeld: input.setsHeld } : {}), propertyId } } });
      return;
    }
    const changed = await tx.linenReport.updateMany({
      where: { id: input.reportId, propertyId, status: "OPEN" },
      data: { status: "DISMISSED", resolvedAt: now, resolvedById: actorId, resolutionNote: input.note },
    });
    if (!changed.count) throw new LinenError(409, "That report was already answered. Reload to see it.");
    await tx.auditLog.create({ data: { userId: actorId, action: "LINEN_REPORT_DISMISSED", entity: "LinenReport", entityId: input.reportId, after: { note: input.note } } });
  });
}

type WriteOffInput = Extract<PropertyAction, { action: "writeOff" }>;

/**
 * Write a piece off. The photo is the office's own upload, or the photo on
 * the cleaner's report being answered. The price is copied now; a piece with
 * no price is saved with none, never zero. Repeating the same request returns
 * without writing twice.
 */
async function writeOff(actorId: string, propertyId: string, input: WriteOffInput, now: Date): Promise<void> {
  const repeated = await db.linenWriteOff.findUnique({ where: { requestId: input.requestId }, select: { propertyId: true } });
  if (repeated) {
    if (repeated.propertyId !== propertyId) throw new LinenError(409, "That request was already used. Reload and try again.");
    return;
  }
  const report = input.sourceReportId
    ? await db.linenReport.findFirst({ where: { id: input.sourceReportId, propertyId }, select: { photoKey: true, photoUrl: true, status: true } })
    : null;
  if (input.sourceReportId && !report) throw new LinenError(404, "That report no longer exists. Reload and try again.");
  if (report && report.status !== "OPEN") throw new LinenError(409, "That report was already answered. Reload to see it.");
  const photo =
    !input.photoKey && report?.photoKey && report.photoUrl
      ? { photoKey: report.photoKey, photoUrl: report.photoUrl }
      : await verifyOwnLinenPhoto(input.photoKey, actorId);
  try {
    await db.$transaction(async (tx) => {
      const [property, piece, bed] = await Promise.all([
        tx.property.findUnique({ where: { id: propertyId }, select: { id: true } }),
        tx.linenPieceType.findUnique({ where: { id: input.pieceTypeId } }),
        input.bedId ? tx.propertyLinenBed.findFirst({ where: { id: input.bedId, propertyId }, select: { id: true } }) : null,
      ]);
      if (!property) throw new LinenError(404, "That property no longer exists.");
      if (!piece) throw new LinenError(400, "That piece no longer exists. Reload and pick again.");
      if (input.bedId && !bed) throw new LinenError(400, "That bed is not at this property.");
      if (input.sourceExceptionId) {
        const exception = await tx.laundryQuantityException.findFirst({ where: { id: input.sourceExceptionId, propertyId }, select: { id: true } });
        if (!exception) throw new LinenError(400, "That exception is not for this property.");
      }
      if (input.sourceReportId) {
        const answered = await tx.linenReport.updateMany({
          where: { id: input.sourceReportId, propertyId, status: "OPEN" },
          data: { status: "WRITTEN_OFF", resolvedAt: now, resolvedById: actorId, resolutionNote: input.note },
        });
        if (!answered.count) throw new LinenError(409, "That report was already answered. Reload to see it.");
      }
      const row = await tx.linenWriteOff.create({
        data: {
          propertyId,
          bedId: input.bedId,
          pieceTypeId: piece.id,
          pieceName: piece.name,
          quantity: input.quantity,
          reason: input.reason,
          photoKey: photo.photoKey,
          photoUrl: photo.photoUrl,
          unitCostCents: piece.replacementCostCents,
          note: input.note,
          sourceReportId: input.sourceReportId,
          sourceExceptionId: input.sourceExceptionId,
          createdById: actorId,
          requestId: input.requestId,
          createdAt: now,
        },
      });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          action: "LINEN_WRITTEN_OFF",
          entity: "LinenWriteOff",
          entityId: row.id,
          after: { propertyId, bedId: input.bedId, piece: piece.name, quantity: input.quantity, reason: input.reason, unitCostCents: piece.replacementCostCents, sourceReportId: input.sourceReportId, sourceExceptionId: input.sourceExceptionId },
        },
      });
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return;
    throw error;
  }
}

export type LossRow = {
  propertyId: string;
  propertyName: string;
  method: LinenMethod;
  stained: number;
  torn: number;
  lost: number;
  total: CostTotal;
};

export type WarningRow = {
  propertyId: string;
  propertyName: string;
  bedName: string;
  level: BedStanding["level"];
  cleanOnSite: number | null;
  atLaundry: number;
  targetSets: number;
  nextCleanDate: string;
};

export type PieceExceptionRow = {
  id: string;
  propertyId: string;
  propertyName: string;
  createdAt: string;
  expectedCount: number;
  actualCount: number;
  reason: string;
  photoUrl: string;
  differences: { name: string; expected: number; actual: number }[];
  stage: string | null;
  version: number;
};

export type LinenOverview = {
  days: number;
  losses: LossRow[];
  lossTotal: CostTotal;
  warnings: WarningRow[];
  warningDays: number;
  pieceExceptions: PieceExceptionRow[];
  reports: ReportRow[];
};

export const OVERVIEW_PERIODS = [30, 90, 365] as const;
export const WARNING_DAYS = 7;

function differencesFrom(baseline: unknown): { name: string; expected: number; actual: number }[] {
  const list = baseline && typeof baseline === "object" && !Array.isArray(baseline) ? (baseline as Record<string, unknown>).differences : null;
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry) => {
    const row = entry as Record<string, unknown>;
    return typeof row?.name === "string" && Number.isInteger(row.expected) && Number.isInteger(row.actual)
      ? [{ name: row.name, expected: row.expected as number, actual: row.actual as number }]
      : [];
  });
}

/**
 * The Laundry page's Linen tab. `todayStart` is the start of today in the
 * organisation's time as a UTC instant; jobs are stored as UTC calendar dates.
 */
export async function loadLinenOverview(days: number, todayUtcDate: Date, now = new Date()): Promise<LinenOverview> {
  const since = new Date(now.getTime() - days * 86_400_000);
  const until = new Date(todayUtcDate.getTime() + WARNING_DAYS * 86_400_000);
  const [settings, writeOffs, jobs, exceptions, reports] = await Promise.all([
    loadLinenSettings(),
    db.linenWriteOff.findMany({ where: { createdAt: { gte: since } }, select: { propertyId: true, quantity: true, reason: true, unitCostCents: true } }),
    db.job.findMany({
      where: { scheduledDate: { gte: todayUtcDate, lt: until }, status: { in: ["UNASSIGNED", "OFFERED", "ASSIGNED", "EN_ROUTE", "IN_PROGRESS", "PAUSED"] }, property: { linenBeds: { some: { isActive: true } } } },
      select: { propertyId: true, scheduledDate: true },
      orderBy: { scheduledDate: "asc" },
    }),
    db.laundryQuantityException.findMany({ where: { unit: "pieces", resolvedAt: null }, orderBy: { createdAt: "desc" }, take: 50 }),
    loadOpenReports({}),
  ]);
  const nextClean = new Map<string, Date>();
  for (const job of jobs) if (!nextClean.has(job.propertyId)) nextClean.set(job.propertyId, job.scheduledDate);
  const propertyIds = Array.from(new Set([...writeOffs.map((row) => row.propertyId), ...Array.from(nextClean.keys()), ...exceptions.map((row) => row.propertyId)]));
  const [properties, beds] = await Promise.all([
    db.property.findMany({ where: { id: { in: propertyIds } }, select: { id: true, name: true, linenMethod: true, client: { select: { linenMethod: true } } } }),
    db.propertyLinenBed.findMany({ where: { propertyId: { in: Array.from(nextClean.keys()) }, isActive: true }, include: bedInclude, orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] }),
  ]);
  const byId = new Map(properties.map((property) => [property.id, property]));
  const nameOf = (id: string) => byId.get(id)?.name ?? "Property no longer available";

  const losses: LossRow[] = [];
  for (const propertyId of Array.from(new Set(writeOffs.map((row) => row.propertyId)))) {
    const rows = writeOffs.filter((row) => row.propertyId === propertyId);
    const property = byId.get(propertyId);
    const count = (reason: string) => rows.filter((row) => row.reason === reason).reduce((sum, row) => sum + row.quantity, 0);
    losses.push({
      propertyId,
      propertyName: nameOf(propertyId),
      method: resolveLinenMethod({ propertyMethod: property?.linenMethod, clientMethod: property?.client?.linenMethod, defaultMethod: settings.defaultMethod }).method,
      stained: count("STAINED"),
      torn: count("TORN"),
      lost: count("LOST"),
      total: costTotal(rows),
    });
  }
  losses.sort((a, b) => b.total.pieces - a.total.pieces || a.propertyName.localeCompare(b.propertyName));

  const stood = await standBeds(beds);
  const warnings: WarningRow[] = stood
    .filter((bed) => bed.standing.level !== "ENOUGH")
    .map((bed) => ({
      propertyId: bed.propertyId,
      propertyName: nameOf(bed.propertyId),
      bedName: bed.name,
      level: bed.standing.level,
      cleanOnSite: bed.standing.cleanOnSite,
      atLaundry: bed.standing.atLaundry,
      targetSets: bed.targetSets,
      nextCleanDate: nextClean.get(bed.propertyId)!.toISOString().slice(0, 10),
    }))
    .sort((a, b) => a.nextCleanDate.localeCompare(b.nextCleanDate) || a.propertyName.localeCompare(b.propertyName));

  return {
    days,
    losses,
    lossTotal: costTotal(writeOffs),
    warnings,
    warningDays: WARNING_DAYS,
    pieceExceptions: exceptions.map((row) => {
      const baseline = row.baseline as Record<string, unknown> | null;
      return {
        id: row.id,
        propertyId: row.propertyId,
        propertyName: nameOf(row.propertyId),
        createdAt: row.createdAt.toISOString(),
        expectedCount: row.expectedCount,
        actualCount: row.actualCount,
        reason: row.reason,
        photoUrl: row.photoUrl,
        differences: differencesFrom(baseline),
        stage: typeof baseline?.stage === "string" ? baseline.stage : null,
        version: row.version,
      };
    }),
    reports,
  };
}

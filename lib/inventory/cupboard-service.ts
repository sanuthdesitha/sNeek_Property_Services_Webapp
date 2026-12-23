import "server-only";
/**
 * Cupboard view (build brief feature 1, 2026-12-20): saved cupboard types and
 * where each stocked item sits at a property. Reads and writes for the office
 * (Settings › Cupboard types, the property's Stock tab) and the read the
 * cleaner's restock view uses. Every change is audited with the actual actor.
 *
 * Counts are never changed here: on hand, maximum (par) and reorder levels
 * keep their existing routes (set-levels, restock, stock counts).
 */
import { Prisma, type Role } from "@prisma/client";
import { db } from "@/lib/db";
import {
  buildCupboardView,
  type CupboardStockRow,
  type CupboardTypeInput,
  type CupboardTypeShape,
  type CupboardView,
  type PropertyCupboardInput,
} from "@/lib/inventory/cupboard";

export class CupboardError extends Error {
  constructor(readonly status: number, message: string, readonly code: string) {
    super(message);
  }
}

export type CupboardActor = { id: string; role: Role };

const TYPE_SELECT = {
  id: true,
  name: true,
  widthCm: true,
  depthCm: true,
  heightCm: true,
  isActive: true,
  updatedAt: true,
  levels: { select: { id: true, position: true, name: true, heightCm: true }, orderBy: { position: "asc" } },
  _count: { select: { properties: true } },
} satisfies Prisma.CupboardTypeSelect;

type TypeRow = Prisma.CupboardTypeGetPayload<{ select: typeof TYPE_SELECT }>;

export type CupboardTypeSummary = CupboardTypeShape & { propertyCount: number; updatedAt: string };

function shapeOf(row: Omit<TypeRow, "_count" | "updatedAt">): CupboardTypeShape {
  return { id: row.id, name: row.name, widthCm: row.widthCm, depthCm: row.depthCm, heightCm: row.heightCm, isActive: row.isActive, levels: row.levels };
}

function summaryOf(row: TypeRow): CupboardTypeSummary {
  return { ...shapeOf(row), propertyCount: row._count.properties, updatedAt: row.updatedAt.toISOString() };
}

/** Every cupboard type, active first then by name. */
export async function listCupboardTypes(): Promise<CupboardTypeSummary[]> {
  const rows = await db.cupboardType.findMany({ select: TYPE_SELECT, orderBy: [{ isActive: "desc" }, { name: "asc" }] });
  return rows.map(summaryOf);
}

/** Active types only, for choosing one (plus `keepId`, the type already chosen, even when archived). */
export async function cupboardTypeChoices(keepId: string | null = null): Promise<CupboardTypeShape[]> {
  const rows = await db.cupboardType.findMany({
    where: keepId ? { OR: [{ isActive: true }, { id: keepId }] } : { isActive: true },
    select: TYPE_SELECT,
    orderBy: { name: "asc" },
  });
  return rows.map(shapeOf);
}

function typeAudit(row: Omit<TypeRow, "_count" | "updatedAt">) {
  return {
    name: row.name,
    widthCm: row.widthCm,
    depthCm: row.depthCm,
    heightCm: row.heightCm,
    isActive: row.isActive,
    levels: row.levels.map((level) => ({ id: level.id, name: level.name, heightCm: level.heightCm })),
  } as Prisma.InputJsonValue;
}

export async function createCupboardType(actor: CupboardActor, input: CupboardTypeInput): Promise<CupboardTypeSummary> {
  if (input.levels.some((level) => level.id)) throw new CupboardError(400, "A new cupboard type cannot reuse another type's levels.", "INVALID_LEVEL");
  const created = await db.$transaction(async (tx) => {
    const row = await tx.cupboardType.create({
      data: {
        name: input.name,
        widthCm: input.widthCm,
        depthCm: input.depthCm,
        heightCm: input.heightCm,
        levels: { create: input.levels.map((level, position) => ({ position, name: level.name, heightCm: level.heightCm })) },
      },
      select: TYPE_SELECT,
    });
    await tx.auditLog.create({
      data: { userId: actor.id, action: "CUPBOARD_TYPE_CREATED", entity: "CupboardType", entityId: row.id, after: typeAudit(row) },
    });
    return row;
  });
  return summaryOf(created);
}

/**
 * Change a type's name, size and levels. Levels sent with their id are kept
 * (with the items on them); levels left out are removed, and the items on
 * them become "not placed" at every property using the type. Refused when
 * the type changed since it was read (`expectedUpdatedAt`).
 */
export async function updateCupboardType(
  actor: CupboardActor,
  id: string,
  input: CupboardTypeInput & { expectedUpdatedAt: string },
): Promise<CupboardTypeSummary> {
  const updated = await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`cupboard-type:${id}`}))`;
    const before = await tx.cupboardType.findUnique({ where: { id }, select: TYPE_SELECT });
    if (!before) throw new CupboardError(404, "That cupboard type no longer exists.", "NOT_FOUND");
    if (before.updatedAt.toISOString() !== input.expectedUpdatedAt) {
      throw new CupboardError(409, "Someone else changed this cupboard type. Reload it and make your change again.", "STALE");
    }
    const existing = new Set(before.levels.map((level) => level.id));
    const kept = input.levels.filter((level) => level.id).map((level) => level.id as string);
    if (kept.some((levelId) => !existing.has(levelId))) throw new CupboardError(400, "A level does not belong to this cupboard type.", "INVALID_LEVEL");
    const removed = before.levels.filter((level) => !kept.includes(level.id)).map((level) => level.id);
    if (removed.length) await tx.cupboardLevel.deleteMany({ where: { id: { in: removed }, cupboardTypeId: id } });
    for (let position = 0; position < input.levels.length; position += 1) {
      const level = input.levels[position];
      if (level.id) await tx.cupboardLevel.update({ where: { id: level.id }, data: { position, name: level.name, heightCm: level.heightCm } });
      else await tx.cupboardLevel.create({ data: { cupboardTypeId: id, position, name: level.name, heightCm: level.heightCm } });
    }
    const row = await tx.cupboardType.update({
      where: { id },
      data: { name: input.name, widthCm: input.widthCm, depthCm: input.depthCm, heightCm: input.heightCm },
      select: TYPE_SELECT,
    });
    await tx.auditLog.create({
      data: {
        userId: actor.id,
        action: "CUPBOARD_TYPE_UPDATED",
        entity: "CupboardType",
        entityId: id,
        before: typeAudit(before),
        after: { ...(typeAudit(row) as Prisma.JsonObject), removedLevelIds: removed } as Prisma.InputJsonValue,
      },
    });
    return row;
  });
  return summaryOf(updated);
}

/** Archive (hidden from new choices, kept where used) or bring back. */
export async function setCupboardTypeActive(actor: CupboardActor, id: string, isActive: boolean): Promise<CupboardTypeSummary> {
  const row = await db.$transaction(async (tx) => {
    const before = await tx.cupboardType.findUnique({ where: { id }, select: { isActive: true } });
    if (!before) throw new CupboardError(404, "That cupboard type no longer exists.", "NOT_FOUND");
    const next = await tx.cupboardType.update({ where: { id }, data: { isActive }, select: TYPE_SELECT });
    if (before.isActive !== isActive) {
      await tx.auditLog.create({
        data: { userId: actor.id, action: isActive ? "CUPBOARD_TYPE_RESTORED" : "CUPBOARD_TYPE_ARCHIVED", entity: "CupboardType", entityId: id, before, after: { isActive } },
      });
    }
    return next;
  });
  return summaryOf(row);
}

export type PropertyCupboard = {
  propertyId: string;
  cupboardTypeId: string | null;
  rows: CupboardStockRow[];
  view: CupboardView | null;
};

const STOCK_SELECT = {
  id: true,
  itemId: true,
  onHand: true,
  parLevel: true,
  reorderThreshold: true,
  cupboardLevelId: true,
  cupboardOrder: true,
  item: { select: { name: true, unit: true, category: true } },
} satisfies Prisma.PropertyStockSelect;

/** The property's cupboard: its type (if any), its active stocked items and the drawing. */
export async function loadPropertyCupboard(propertyId: string): Promise<PropertyCupboard | null> {
  const property = await db.property.findUnique({
    where: { id: propertyId },
    select: { id: true, cupboardType: { select: TYPE_SELECT } },
  });
  if (!property) return null;
  const stock = await db.propertyStock.findMany({
    where: { propertyId, item: { isActive: true } },
    select: STOCK_SELECT,
    orderBy: { item: { name: "asc" } },
  });
  const rows: CupboardStockRow[] = stock.map((row) => ({
    propertyStockId: row.id,
    itemId: row.itemId,
    name: row.item.name,
    unit: row.item.unit,
    category: row.item.category,
    onHand: row.onHand,
    parLevel: row.parLevel,
    reorderThreshold: row.reorderThreshold,
    cupboardLevelId: row.cupboardLevelId,
    cupboardOrder: row.cupboardOrder,
  }));
  const type = property.cupboardType ? shapeOf(property.cupboardType) : null;
  return { propertyId, cupboardTypeId: type?.id ?? null, rows, view: type ? buildCupboardView(type, rows) : null };
}

/**
 * Choose the property's cupboard type and place its items. A placement must
 * be a level of the chosen type; choosing another type clears every
 * placement not sent again for it, and "no cupboard" clears them all.
 */
export async function savePropertyCupboard(actor: CupboardActor, propertyId: string, input: PropertyCupboardInput): Promise<PropertyCupboard> {
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`property-cupboard:${propertyId}`}))`;
    const property = await tx.property.findUnique({ where: { id: propertyId }, select: { id: true, cupboardTypeId: true } });
    if (!property) throw new CupboardError(404, "That property no longer exists.", "NOT_FOUND");
    let levelIds = new Set<string>();
    if (input.cupboardTypeId) {
      const type = await tx.cupboardType.findUnique({ where: { id: input.cupboardTypeId }, select: { id: true, isActive: true, levels: { select: { id: true } } } });
      if (!type) throw new CupboardError(400, "That cupboard type no longer exists.", "INVALID_TYPE");
      if (!type.isActive && type.id !== property.cupboardTypeId) throw new CupboardError(400, "That cupboard type is archived. Choose another.", "INVALID_TYPE");
      levelIds = new Set(type.levels.map((level) => level.id));
    }
    const stocks = await tx.propertyStock.findMany({ where: { propertyId }, select: { id: true, cupboardLevelId: true, cupboardOrder: true } });
    const byId = new Map(stocks.map((row) => [row.id, row]));
    const sent = new Map(input.placements.map((placement) => [placement.propertyStockId, placement]));
    for (const placement of input.placements) {
      if (!byId.has(placement.propertyStockId)) throw new CupboardError(400, "An item is not stocked at this property.", "INVALID_ITEM");
      if (placement.cupboardLevelId && !levelIds.has(placement.cupboardLevelId)) {
        throw new CupboardError(400, "An item was placed on a level of a different cupboard.", "INVALID_LEVEL");
      }
    }
    const changes: Array<{ id: string; from: string | null; to: string | null; order: number | null }> = [];
    for (const row of stocks) {
      const placement = sent.get(row.id);
      // Not sent: kept only while it is still a level of the chosen type.
      const level = placement ? placement.cupboardLevelId : row.cupboardLevelId && levelIds.has(row.cupboardLevelId) ? row.cupboardLevelId : null;
      const order = level ? (placement ? placement.cupboardOrder : row.cupboardOrder) : null;
      if (level === row.cupboardLevelId && order === row.cupboardOrder) continue;
      await tx.propertyStock.update({ where: { id: row.id }, data: { cupboardLevelId: level, cupboardOrder: order } });
      changes.push({ id: row.id, from: row.cupboardLevelId, to: level, order });
    }
    if (property.cupboardTypeId !== input.cupboardTypeId) {
      await tx.property.update({ where: { id: propertyId }, data: { cupboardTypeId: input.cupboardTypeId } });
    }
    if (property.cupboardTypeId !== input.cupboardTypeId || changes.length) {
      await tx.auditLog.create({
        data: {
          userId: actor.id,
          action: "PROPERTY_CUPBOARD_SAVED",
          entity: "Property",
          entityId: propertyId,
          before: { cupboardTypeId: property.cupboardTypeId },
          after: { cupboardTypeId: input.cupboardTypeId, placements: changes, actorRole: actor.role } as Prisma.InputJsonValue,
        },
      });
    }
  });
  const result = await loadPropertyCupboard(propertyId);
  if (!result) throw new CupboardError(404, "That property no longer exists.", "NOT_FOUND");
  return result;
}

// @vitest-environment node
/**
 * Cupboard view (brief feature 1) on PostgreSQL: cupboard types with levels
 * (stale edits refused, a removed level unplaces its items everywhere), the
 * property's placements (levels must belong to the chosen type; another type
 * unplaces the rest; audited with the actual actor), and onboarding
 * activation (starting count, levels kept only when they belong to the type,
 * an archived type refused with a warning, never a made-up count).
 */
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ client: null as unknown as PrismaClient }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({
  db: new Proxy({}, { get(_t, key) { const value = (m.client as unknown as Record<string | symbol, unknown>)[key]; return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(m.client) : value; } }),
}));

import { createCupboardType, loadPropertyCupboard, savePropertyCupboard, setCupboardTypeActive, updateCupboardType } from "@/lib/inventory/cupboard-service";
import { applyOnboardingStockList } from "@/lib/onboarding/workspace/stock-activation";
import { ensureDefaultInventoryItems } from "@/lib/inventory/default-items";

const url = process.env.SNEEK_TEST_DATABASE_URL;
const run = randomUUID().slice(0, 8);
const adminId = `cup-admin-${run}`;
const opsId = `cup-ops-${run}`;
const clientId = `cup-client-${run}`;
const propertyId = `cup-prop-${run}`;
const onboardedId = `cup-onb-${run}`;
const typeIds: string[] = [];
const ADMIN = { id: adminId, role: "ADMIN" as const };
const OPS = { id: opsId, role: "OPS_MANAGER" as const };

const KLEPPSTAD = {
  name: `KLEPPSTAD ${run}`,
  widthCm: 79,
  depthCm: 55,
  heightCm: 176,
  levels: [
    { name: "Top", heightCm: 44 },
    { name: "Upper middle", heightCm: 44 },
    { name: "Lower middle", heightCm: 44 },
    { name: "Bottom", heightCm: 44 },
  ],
};

async function stockIdFor(property: string, sku: string): Promise<string> {
  const row = await m.client.propertyStock.findFirstOrThrow({ where: { propertyId: property, item: { sku } }, select: { id: true } });
  return row.id;
}

describe.skipIf(!url)("cupboard view (PostgreSQL)", () => {
  beforeAll(async () => {
    const parsed = new URL(url!);
    if (parsed.hostname !== "127.0.0.1" || parsed.port !== "55439") throw new Error("Dedicated loopback fixture database required");
    m.client = new PrismaClient({ datasources: { db: { url } } });
    await m.client.user.createMany({ data: [{ id: adminId, email: `${adminId}@example.invalid`, role: "ADMIN" }, { id: opsId, email: `${opsId}@example.invalid`, role: "OPS_MANAGER" }] });
    await m.client.client.create({ data: { id: clientId, name: "Cupboard fixture client" } });
    await m.client.property.createMany({
      data: [
        { id: propertyId, name: "Cupboard fixture", clientId, address: "Fixture", suburb: "Fixture", inventoryEnabled: true },
        { id: onboardedId, name: "Cupboard onboarding fixture", clientId, address: "Fixture", suburb: "Fixture", inventoryEnabled: true },
      ],
    });
    const catalog = await ensureDefaultInventoryItems();
    const bySku = new Map(catalog.map((item) => [item.sku, item.id]));
    await m.client.propertyStock.createMany({
      data: ["DEF-TP", "DEF-COFFEECAPS", "DEF-TEABAG"].map((sku) => ({ propertyId, itemId: bySku.get(sku)!, onHand: 2, parLevel: 4, reorderThreshold: 1 })),
    });
  });

  afterAll(async () => {
    if (!m.client) return;
    await m.client.propertyStock.deleteMany({ where: { propertyId: { in: [propertyId, onboardedId] } } });
    await m.client.property.deleteMany({ where: { id: { in: [propertyId, onboardedId] } } });
    await m.client.cupboardType.deleteMany({ where: { id: { in: typeIds } } });
    await m.client.client.deleteMany({ where: { id: clientId } });
    await m.client.auditLog.deleteMany({ where: { userId: { in: [adminId, opsId] } } });
    await m.client.user.deleteMany({ where: { id: { in: [adminId, opsId] } } });
    await m.client.$disconnect();
  });

  it("creates a type with ordered levels and audits it with the actual actor", async () => {
    const type = await createCupboardType(OPS, KLEPPSTAD);
    typeIds.push(type.id);
    expect(type.levels.map((level) => [level.position, level.name, level.heightCm])).toEqual([[0, "Top", 44], [1, "Upper middle", 44], [2, "Lower middle", 44], [3, "Bottom", 44]]);
    const audit = await m.client.auditLog.findFirstOrThrow({ where: { action: "CUPBOARD_TYPE_CREATED", entityId: type.id } });
    expect(audit.userId).toBe(opsId);
  });

  it("places items only on levels of the chosen type and draws them", async () => {
    const type = (await m.client.cupboardType.findUniqueOrThrow({ where: { id: typeIds[0] }, include: { levels: { orderBy: { position: "asc" } } } }));
    const tp = await stockIdFor(propertyId, "DEF-TP");
    const coffee = await stockIdFor(propertyId, "DEF-COFFEECAPS");
    const tea = await stockIdFor(propertyId, "DEF-TEABAG");
    const saved = await savePropertyCupboard(ADMIN, propertyId, {
      cupboardTypeId: type.id,
      placements: [
        { propertyStockId: coffee, cupboardLevelId: type.levels[0].id, cupboardOrder: 1 },
        { propertyStockId: tea, cupboardLevelId: type.levels[0].id, cupboardOrder: 0 },
        { propertyStockId: tp, cupboardLevelId: type.levels[3].id, cupboardOrder: null },
      ],
    });
    expect(saved.view?.levels[0].tiles.map((tile) => [tile.spot, tile.itemId])).toHaveLength(2);
    expect(saved.view?.levels[0].tiles[0].spot).toBe("1A");
    expect(saved.view?.levels[3].tiles).toHaveLength(1);
    expect(saved.view?.unplaced).toHaveLength(0);
    const audit = await m.client.auditLog.findFirstOrThrow({ where: { action: "PROPERTY_CUPBOARD_SAVED", entityId: propertyId } });
    expect(audit.userId).toBe(adminId);
    expect((audit.after as { placements: unknown[] }).placements).toHaveLength(3);

    const other = await createCupboardType(ADMIN, { ...KLEPPSTAD, name: `Other ${run}`, levels: [{ name: "Only", heightCm: 100 }] });
    typeIds.push(other.id);
    await expect(
      savePropertyCupboard(ADMIN, propertyId, { cupboardTypeId: type.id, placements: [{ propertyStockId: tp, cupboardLevelId: other.levels[0].id, cupboardOrder: null }] }),
    ).rejects.toMatchObject({ status: 400, code: "INVALID_LEVEL" });
    await expect(
      savePropertyCupboard(ADMIN, propertyId, { cupboardTypeId: type.id, placements: [{ propertyStockId: "not-stocked", cupboardLevelId: null, cupboardOrder: null }] }),
    ).rejects.toMatchObject({ status: 400, code: "INVALID_ITEM" });
  });

  it("refuses a stale edit; removing a level unplaces its items, keeping counts", async () => {
    const before = await m.client.cupboardType.findUniqueOrThrow({ where: { id: typeIds[0] }, include: { levels: { orderBy: { position: "asc" } } } });
    await expect(
      updateCupboardType(ADMIN, before.id, { ...KLEPPSTAD, expectedUpdatedAt: "2000-01-01T00:00:00.000Z" }),
    ).rejects.toMatchObject({ status: 409, code: "STALE" });
    const kept = before.levels.slice(1).map((level) => ({ id: level.id, name: level.name, heightCm: level.heightCm }));
    const updated = await updateCupboardType(ADMIN, before.id, { ...KLEPPSTAD, levels: kept, expectedUpdatedAt: before.updatedAt.toISOString() });
    expect(updated.levels).toHaveLength(3);
    const cupboard = await loadPropertyCupboard(propertyId);
    expect(cupboard?.view?.unplaced.map((tile) => tile.onHand)).toEqual([2, 2]);
    expect(cupboard?.view?.counts.placed).toBe(1);
    const coffee = await m.client.propertyStock.findUniqueOrThrow({ where: { id: await stockIdFor(propertyId, "DEF-COFFEECAPS") } });
    expect(coffee).toMatchObject({ cupboardLevelId: null, onHand: 2, parLevel: 4 });
    const audit = await m.client.auditLog.findFirstOrThrow({ where: { action: "CUPBOARD_TYPE_UPDATED", entityId: before.id } });
    expect((audit.after as { removedLevelIds: string[] }).removedLevelIds).toEqual([before.levels[0].id]);
  });

  it("choosing no cupboard unplaces everything; an archived type stays only where it is already used", async () => {
    await savePropertyCupboard(ADMIN, propertyId, { cupboardTypeId: null, placements: [] });
    const rows = await m.client.propertyStock.findMany({ where: { propertyId }, select: { cupboardLevelId: true, cupboardOrder: true } });
    expect(rows.every((row) => row.cupboardLevelId === null && row.cupboardOrder === null)).toBe(true);
    await setCupboardTypeActive(ADMIN, typeIds[1], false);
    await expect(savePropertyCupboard(ADMIN, propertyId, { cupboardTypeId: typeIds[1], placements: [] })).rejects.toMatchObject({ code: "INVALID_TYPE" });
    const archivedAudit = await m.client.auditLog.findFirst({ where: { action: "CUPBOARD_TYPE_ARCHIVED", entityId: typeIds[1] } });
    expect(archivedAudit?.userId).toBe(adminId);
  });

  it("activation uses the starting count, keeps only levels of the type and never invents a count", async () => {
    const type = await m.client.cupboardType.findUniqueOrThrow({ where: { id: typeIds[0] }, include: { levels: { orderBy: { position: "asc" } } } });
    const outcome = await applyOnboardingStockList(
      onboardedId,
      [
        { sku: "DEF-TP", parLevel: 12, reorderAt: 6, onHand: 7, cupboardLevelId: type.levels[0].id, cupboardOrder: 2 },
        { sku: "DEF-COFFEECAPS", parLevel: 2, reorderAt: 1, onHand: null, cupboardLevelId: "level-from-elsewhere", cupboardOrder: 1 },
        { sku: "DEF-TEABAG", parLevel: null, reorderAt: 1, onHand: 3 },
      ],
      { cupboardTypeId: type.id },
    );
    expect(outcome.created).toBe(2);
    expect(outcome.warnings.some((warning) => warning.includes("not placed"))).toBe(true);
    expect(outcome.warnings.some((warning) => warning.includes("no par level"))).toBe(true);
    expect((await m.client.property.findUniqueOrThrow({ where: { id: onboardedId } })).cupboardTypeId).toBe(type.id);
    const tp = await m.client.propertyStock.findUniqueOrThrow({ where: { id: await stockIdFor(onboardedId, "DEF-TP") } });
    expect(tp).toMatchObject({ onHand: 7, parLevel: 12, cupboardLevelId: type.levels[0].id, cupboardOrder: 2 });
    const coffee = await m.client.propertyStock.findUniqueOrThrow({ where: { id: await stockIdFor(onboardedId, "DEF-COFFEECAPS") } });
    expect(coffee).toMatchObject({ onHand: 2, cupboardLevelId: null, cupboardOrder: null });
    expect(await m.client.propertyStock.count({ where: { propertyId: onboardedId, item: { sku: "DEF-TEABAG" } } })).toBe(0);
  });

  it("an archived cupboard type is not set on activation and says so", async () => {
    await m.client.propertyStock.deleteMany({ where: { propertyId: onboardedId } });
    await m.client.property.update({ where: { id: onboardedId }, data: { cupboardTypeId: null } });
    const outcome = await applyOnboardingStockList(onboardedId, [{ sku: "DEF-TP", parLevel: 4, reorderAt: 1 }], { cupboardTypeId: typeIds[1] });
    expect(outcome.warnings.some((warning) => warning.includes("archived"))).toBe(true);
    expect((await m.client.property.findUniqueOrThrow({ where: { id: onboardedId } })).cupboardTypeId).toBeNull();
    const tp = await m.client.propertyStock.findUniqueOrThrow({ where: { id: await stockIdFor(onboardedId, "DEF-TP") } });
    expect(tp.onHand).toBe(4);
  });
});

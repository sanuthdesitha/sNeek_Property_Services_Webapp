import "server-only";
/**
 * Creates the onboarding stock list on activation: ordinary PropertyStock rows
 * for the default catalog items named by SKU, with the par and reorder levels
 * the office set. Existing rows are left exactly as they are (re-activation is
 * a no-op). A row without a par level is not created and is reported, never
 * stored with a made-up zero.
 *
 * On hand: the office's starting count when it entered one (Cupboard view
 * pilot, brief feature 1); otherwise PropertyStock.onHand, which cannot be
 * empty in the schema, starts at the par level, exactly as the existing
 * default-stock seeding does (lib/inventory/default-items.ts). The first
 * stock count corrects it.
 *
 * Cupboard (brief feature 1): with a cupboard type, the property gets that
 * type and each row its level and order. A level that is not part of the
 * type is left out (the item is "not placed") and reported, never guessed.
 */
import { db } from "@/lib/db";
import { DEFAULT_INVENTORY_ITEMS, ensureDefaultInventoryItems } from "@/lib/inventory/default-items";

export type OnboardingStockActivationRow = {
  sku: string;
  parLevel: number | null;
  reorderAt: number | null;
  /** Starting count; absent or empty = start at the par level (as before). */
  onHand?: number | null;
  cupboardLevelId?: string | null;
  cupboardOrder?: number | null;
};

export type OnboardingStockActivationOptions = { cupboardTypeId?: string | null };

/** The chosen cupboard type's levels, and the property set to it; null when there is none to use. */
async function useCupboardType(propertyId: string, cupboardTypeId: string | null | undefined, warnings: string[]): Promise<Set<string> | null> {
  if (!cupboardTypeId) return null;
  const type = await db.cupboardType.findUnique({ where: { id: cupboardTypeId }, select: { id: true, isActive: true, levels: { select: { id: true } } } });
  if (!type || !type.isActive) {
    warnings.push("The chosen cupboard type no longer exists or is archived, so no cupboard was set. Choose one on the property's Stock tab.");
    return null;
  }
  await db.property.update({ where: { id: propertyId }, data: { cupboardTypeId: type.id } });
  return new Set(type.levels.map((level) => level.id));
}

export async function applyOnboardingStockList(
  propertyId: string,
  rows: readonly OnboardingStockActivationRow[],
  options: OnboardingStockActivationOptions = {},
): Promise<{ created: number; warnings: string[] }> {
  const warnings: string[] = [];
  const levelIds = await useCupboardType(propertyId, options.cupboardTypeId, warnings);
  const notPlaced: string[] = [];
  const catalog = await ensureDefaultInventoryItems();
  const bySku = new Map(catalog.map((item) => [item.sku, item.id]));
  let created = 0;
  const withoutPar: string[] = [];
  const unknown: string[] = [];
  const defaultReorder: string[] = [];
  for (const row of rows) {
    const itemId = bySku.get(row.sku);
    if (!itemId) {
      unknown.push(row.sku);
      continue;
    }
    if (typeof row.parLevel !== "number" || !Number.isFinite(row.parLevel)) {
      withoutPar.push(row.sku);
      continue;
    }
    const existing = await db.propertyStock.findUnique({ where: { propertyId_itemId: { propertyId, itemId } }, select: { id: true } });
    if (existing) continue;
    const startingCount = typeof row.onHand === "number" && Number.isFinite(row.onHand) && row.onHand >= 0 ? row.onHand : row.parLevel;
    const level = row.cupboardLevelId && levelIds?.has(row.cupboardLevelId) ? row.cupboardLevelId : null;
    if (row.cupboardLevelId && !level) notPlaced.push(row.sku);
    const order = level && typeof row.cupboardOrder === "number" && Number.isInteger(row.cupboardOrder) && row.cupboardOrder >= 0 ? row.cupboardOrder : null;
    await db.propertyStock.create({
      data: {
        propertyId,
        itemId,
        parLevel: row.parLevel,
        onHand: startingCount,
        reorderThreshold: reorderLevel(row, defaultReorder),
        cupboardLevelId: level,
        cupboardOrder: order,
      },
    });
    created += 1;
  }
  if (withoutPar.length) warnings.push(`${withoutPar.length} stock item${withoutPar.length === 1 ? " had" : "s had"} no par level and ${withoutPar.length === 1 ? "was" : "were"} not created.`);
  if (defaultReorder.length) warnings.push(`${defaultReorder.length} stock item${defaultReorder.length === 1 ? " had" : "s had"} no reorder level; the catalog's standard level was used.`);
  if (notPlaced.length) warnings.push(`${notPlaced.length} stock item${notPlaced.length === 1 ? " was" : "s were"} on a cupboard level that is not part of the cupboard type and ${notPlaced.length === 1 ? "is" : "are"} not placed. Place ${notPlaced.length === 1 ? "it" : "them"} on the property's Stock tab.`);
  if (unknown.length) warnings.push(`${unknown.length} stock item${unknown.length === 1 ? " is" : "s are"} not in the stock catalog and ${unknown.length === 1 ? "was" : "were"} not created.`);
  return { created, warnings };
}

/** The office's reorder level, or the catalog's standard one (reported), never an invented zero. */
function reorderLevel(row: OnboardingStockActivationRow, usedDefault: string[]): number {
  if (typeof row.reorderAt === "number" && Number.isFinite(row.reorderAt)) return row.reorderAt;
  usedDefault.push(row.sku);
  return DEFAULT_INVENTORY_ITEMS.find((item) => item.sku === row.sku)?.defaultThreshold ?? 1;
}

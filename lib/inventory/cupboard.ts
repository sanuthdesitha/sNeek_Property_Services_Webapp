/**
 * Cupboard view (build brief feature 1, 2026-12-20): the plain rules shared by
 * the office's set-up, the onboarding stock step, and the cleaner's view.
 *
 * A cupboard type is a saved shape (outside width, depth and height, and its
 * levels from the top) reused by many properties. Each stocked item at a
 * property may sit on one level of that property's cupboard type, in an order.
 * An item without a level is "not placed": it is left out of the drawing and
 * listed separately, never put in a made-up spot.
 *
 * Low and out use the shopping list's rule (lib/inventory/shopping-list-report.ts):
 * an item needs restocking when on hand is at or below its reorder level.
 */
import { z } from "zod";

export const MAX_CUPBOARD_LEVELS = 8;
export const MAX_CUPBOARD_SIZE_CM = 1_000;

export type CupboardLevelShape = { id: string; position: number; name: string; heightCm: number };

export type CupboardTypeShape = {
  id: string;
  name: string;
  widthCm: number;
  depthCm: number;
  heightCm: number;
  isActive: boolean;
  levels: CupboardLevelShape[];
};

export type StockStatus = "ok" | "low" | "out";

export type CupboardStockRow = {
  propertyStockId: string;
  itemId: string;
  name: string;
  unit: string;
  category: string | null;
  onHand: number;
  parLevel: number;
  reorderThreshold: number;
  cupboardLevelId: string | null;
  cupboardOrder: number | null;
};

export type CupboardTile = CupboardStockRow & {
  status: StockStatus;
  /** Spot label as on the paper layout: level number then letter (1A, 1B, …). */
  spot: string;
  /** Places free up to the maximum (never below zero). */
  free: number;
};

export type CupboardLevelView = CupboardLevelShape & { number: number; tiles: CupboardTile[] };

export type CupboardView = {
  type: CupboardTypeShape;
  levels: CupboardLevelView[];
  /** Stocked items not placed on a level of this type. */
  unplaced: CupboardTile[];
  counts: { placed: number; ok: number; low: number; out: number };
};

/** Same rule as the shopping list: low at or below the reorder level; out at none. */
export function stockStatus(onHand: number, reorderThreshold: number): StockStatus {
  if (onHand <= 0) return "out";
  if (onHand <= reorderThreshold) return "low";
  return "ok";
}

/** "Split height equally": the type's height shared over the levels, to one decimal. */
export function splitHeightEqually(count: number, heightCm: number): number[] {
  const levels = Math.max(1, Math.min(MAX_CUPBOARD_LEVELS, Math.round(count)));
  const each = Math.round((heightCm / levels) * 10) / 10;
  return Array.from({ length: levels }, () => each);
}

function spotLetter(index: number): string {
  // A–Z, then AA, AB… (a level rarely holds more than a dozen spots).
  let value = index;
  let letters = "";
  do {
    letters = String.fromCharCode(65 + (value % 26)) + letters;
    value = Math.floor(value / 26) - 1;
  } while (value >= 0);
  return letters;
}

function byOrderThenName(a: CupboardStockRow, b: CupboardStockRow): number {
  const orderA = a.cupboardOrder ?? Number.MAX_SAFE_INTEGER;
  const orderB = b.cupboardOrder ?? Number.MAX_SAFE_INTEGER;
  if (orderA !== orderB) return orderA - orderB;
  return a.name.localeCompare(b.name);
}

function tile(row: CupboardStockRow, spot: string): CupboardTile {
  return { ...row, status: stockStatus(row.onHand, row.reorderThreshold), spot, free: Math.max(0, row.parLevel - row.onHand) };
}

/** The front-on drawing: each level with its items in order, plus the items not placed. */
export function buildCupboardView(type: CupboardTypeShape, rows: readonly CupboardStockRow[]): CupboardView {
  const levels = [...type.levels].sort((a, b) => a.position - b.position);
  const levelIds = new Set(levels.map((level) => level.id));
  const levelViews: CupboardLevelView[] = levels.map((level, index) => {
    const onLevel = rows.filter((row) => row.cupboardLevelId === level.id).sort(byOrderThenName);
    return { ...level, number: index + 1, tiles: onLevel.map((row, at) => tile(row, `${index + 1}${spotLetter(at)}`)) };
  });
  const unplaced = rows
    .filter((row) => !row.cupboardLevelId || !levelIds.has(row.cupboardLevelId))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((row) => tile(row, ""));
  const placed = levelViews.flatMap((level) => level.tiles);
  const low = placed.filter((item) => item.status === "low").length;
  const out = placed.filter((item) => item.status === "out").length;
  return { type: { ...type, levels }, levels: levelViews, unplaced, counts: { placed: placed.length, ok: placed.length - low - out, low, out } };
}

/** Whole numbers stay whole; others show up to two decimals. */
export function formatCount(value: number): string {
  if (Number.isInteger(value)) return String(value);
  return value.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
}

const sizeCm = z.number().positive("Enter a size above 0 cm.").max(MAX_CUPBOARD_SIZE_CM);

export const cupboardLevelInput = z.object({
  /** Existing level to keep (its placements stay); absent for a new level. */
  id: z.string().min(1).max(60).optional(),
  name: z.string().trim().min(1, "Name each level.").max(60),
  heightCm: sizeCm,
});

export const cupboardTypeInput = z
  .object({
    name: z.string().trim().min(1, "Name the cupboard type.").max(80),
    widthCm: sizeCm,
    depthCm: sizeCm,
    heightCm: sizeCm,
    levels: z.array(cupboardLevelInput).min(1, "Add at least one level.").max(MAX_CUPBOARD_LEVELS),
  })
  .superRefine((value, ctx) => {
    const ids = value.levels.map((level) => level.id).filter(Boolean);
    if (new Set(ids).size !== ids.length) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "A level is listed twice.", path: ["levels"] });
    const total = value.levels.reduce((sum, level) => sum + level.heightCm, 0);
    if (total > value.heightCm + 0.5) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "The levels add up to more than the cupboard's height.", path: ["levels"] });
    }
  });

export type CupboardTypeInput = z.infer<typeof cupboardTypeInput>;

export const cupboardPlacementInput = z.object({
  propertyStockId: z.string().min(1).max(60),
  cupboardLevelId: z.string().min(1).max(60).nullable(),
  cupboardOrder: z.number().int().min(0).max(999).nullable(),
});

export const propertyCupboardInput = z.object({
  cupboardTypeId: z.string().min(1).max(60).nullable(),
  placements: z.array(cupboardPlacementInput).max(300),
});

export type PropertyCupboardInput = z.infer<typeof propertyCupboardInput>;

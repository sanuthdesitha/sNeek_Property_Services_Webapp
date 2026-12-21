/**
 * Pack units (owner decision 2026-12-20): coffee capsules, tea bags and the
 * three bin bag sizes are counted in unopened packs. The default list and the
 * onboarding starting lists must agree with each other and with the pack
 * sizes the data migration (20261220120000_stock_pack_units) converts by.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {} }));

import { DEFAULT_INVENTORY_ITEMS } from "@/lib/inventory/default-items";
import { stockStartingList } from "@/lib/onboarding/workspace/stock-lists";

type PackUnit = { sku: string; fromUnit: string; unit: string; pack: number; oldPar: number; oldThreshold: number };

const PACK_UNITS: PackUnit[] = [
  { sku: "DEF-COFFEECAPS", fromUnit: "capsule", unit: "box", pack: 24, oldPar: 30, oldThreshold: 10 },
  { sku: "DEF-TEABAG", fromUnit: "bag", unit: "box", pack: 100, oldPar: 40, oldThreshold: 15 },
  { sku: "DEF-BINBAG-S", fromUnit: "bag", unit: "roll", pack: 30, oldPar: 40, oldThreshold: 15 },
  { sku: "DEF-BINBAG-M", fromUnit: "bag", unit: "roll", pack: 30, oldPar: 30, oldThreshold: 10 },
  { sku: "DEF-BINBAG-L", fromUnit: "bag", unit: "roll", pack: 20, oldPar: 25, oldThreshold: 8 },
];

const migration = readFileSync(
  path.resolve(__dirname, "../../prisma/migrations/20261220120000_stock_pack_units/migration.sql"),
  "utf8",
);

describe("pack units for loose stock items", () => {
  it("defaults count the five items in packs, at the old level rounded up to whole packs", () => {
    for (const expected of PACK_UNITS) {
      const item = DEFAULT_INVENTORY_ITEMS.find((entry) => entry.sku === expected.sku);
      expect(item, expected.sku).toBeDefined();
      expect(item!.unit).toBe(expected.unit);
      expect(item!.defaultParLevel).toBe(Math.max(1, Math.ceil(expected.oldPar / expected.pack)));
      expect(item!.defaultThreshold).toBe(Math.max(1, Math.ceil(expected.oldThreshold / expected.pack)));
      expect(item!.defaultThreshold).toBeLessThanOrEqual(item!.defaultParLevel);
    }
  });

  it("no default item is still counted in single capsules or bags", () => {
    const singles = DEFAULT_INVENTORY_ITEMS.filter((item) => item.unit === "capsule" || (item.unit === "bag" && item.sku !== "DEF-COFFEEBEANS"));
    expect(singles.map((item) => item.sku)).toEqual([]);
  });

  it("onboarding starting lists use the same unit as the default list", () => {
    for (const list of ["ONE_BED", "TWO_BED", "THREE_PLUS"] as const) {
      for (const row of stockStartingList(list)) {
        const item = DEFAULT_INVENTORY_ITEMS.find((entry) => entry.sku === row.sku);
        expect(item, row.sku).toBeDefined();
        expect(row.unit, `${list} ${row.sku}`).toBe(item!.unit);
        expect(Number.isInteger(row.parLevel), `${list} ${row.sku}`).toBe(true);
      }
    }
  });

  it("the data migration converts each item by the same pack size and unit", () => {
    for (const expected of PACK_UNITS) {
      expect(migration).toContain(`('${expected.sku}', '${expected.fromUnit}', '${expected.unit}', ${expected.pack})`);
    }
  });
});

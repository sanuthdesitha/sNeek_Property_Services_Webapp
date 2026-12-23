// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  buildCupboardView,
  cupboardTypeInput,
  formatCount,
  propertyCupboardInput,
  splitHeightEqually,
  stockStatus,
  type CupboardStockRow,
  type CupboardTypeShape,
} from "@/lib/inventory/cupboard";

const KLEPPSTAD: CupboardTypeShape = {
  id: "t1",
  name: "KLEPPSTAD",
  widthCm: 79,
  depthCm: 55,
  heightCm: 176,
  isActive: true,
  levels: [
    { id: "l2", position: 1, name: "Middle", heightCm: 44 },
    { id: "l1", position: 0, name: "Top", heightCm: 44 },
  ],
};

function row(partial: Partial<CupboardStockRow> & { propertyStockId: string; name: string }): CupboardStockRow {
  return {
    itemId: `item-${partial.propertyStockId}`,
    unit: "each",
    category: null,
    onHand: 4,
    parLevel: 4,
    reorderThreshold: 1,
    cupboardLevelId: null,
    cupboardOrder: null,
    ...partial,
  };
}

describe("stockStatus", () => {
  it("uses the shopping-list rule: low at or below the reorder level, out at none", () => {
    expect(stockStatus(0, 1)).toBe("out");
    expect(stockStatus(-1, 1)).toBe("out");
    expect(stockStatus(1, 1)).toBe("low");
    expect(stockStatus(2, 1)).toBe("ok");
  });
});

describe("splitHeightEqually", () => {
  it("shares the height over the levels to one decimal", () => {
    expect(splitHeightEqually(4, 176)).toEqual([44, 44, 44, 44]);
    expect(splitHeightEqually(3, 100)).toEqual([33.3, 33.3, 33.3]);
  });
  it("keeps the level count between 1 and 8", () => {
    expect(splitHeightEqually(0, 100)).toHaveLength(1);
    expect(splitHeightEqually(20, 160)).toHaveLength(8);
  });
});

describe("buildCupboardView", () => {
  const rows = [
    row({ propertyStockId: "a", name: "Tea", cupboardLevelId: "l1", cupboardOrder: 2 }),
    row({ propertyStockId: "b", name: "Coffee", cupboardLevelId: "l1", cupboardOrder: 1, onHand: 1 }),
    row({ propertyStockId: "c", name: "Bin bags", cupboardLevelId: "l2", onHand: 0 }),
    row({ propertyStockId: "d", name: "Soap" }),
    row({ propertyStockId: "e", name: "Old level", cupboardLevelId: "gone" }),
  ];
  const view = buildCupboardView(KLEPPSTAD, rows);

  it("orders levels by position and items by order then name, with spot labels", () => {
    expect(view.levels.map((level) => level.name)).toEqual(["Top", "Middle"]);
    expect(view.levels[0].tiles.map((t) => [t.name, t.spot])).toEqual([["Coffee", "1A"], ["Tea", "1B"]]);
    expect(view.levels[1].tiles.map((t) => t.spot)).toEqual(["2A"]);
  });

  it("lists items without a level, or on a level not in the type, as not placed", () => {
    expect(view.unplaced.map((t) => t.name)).toEqual(["Old level", "Soap"]);
  });

  it("counts placed items by status and the free places up to the maximum", () => {
    expect(view.counts).toEqual({ placed: 3, ok: 1, low: 1, out: 1 });
    expect(view.levels[0].tiles[0].free).toBe(3);
    expect(view.levels[1].tiles[0].free).toBe(4);
  });

  it("never reports negative free places when over the maximum", () => {
    const over = buildCupboardView(KLEPPSTAD, [row({ propertyStockId: "x", name: "Extra", cupboardLevelId: "l1", onHand: 9 })]);
    expect(over.levels[0].tiles[0].free).toBe(0);
  });
});

describe("formatCount", () => {
  it("keeps whole numbers whole and trims decimals", () => {
    expect(formatCount(3)).toBe("3");
    expect(formatCount(1.5)).toBe("1.5");
    expect(formatCount(0.25)).toBe("0.25");
  });
});

describe("cupboardTypeInput", () => {
  const valid = { name: "KLEPPSTAD", widthCm: 79, depthCm: 55, heightCm: 176, levels: [{ name: "Top", heightCm: 44 }] };
  it("accepts a sensible type", () => {
    expect(cupboardTypeInput.safeParse(valid).success).toBe(true);
  });
  it("refuses zero sizes, no levels, too many levels, duplicate level ids and levels taller than the cupboard", () => {
    expect(cupboardTypeInput.safeParse({ ...valid, widthCm: 0 }).success).toBe(false);
    expect(cupboardTypeInput.safeParse({ ...valid, levels: [] }).success).toBe(false);
    expect(cupboardTypeInput.safeParse({ ...valid, levels: Array.from({ length: 9 }, () => ({ name: "L", heightCm: 10 })) }).success).toBe(false);
    expect(cupboardTypeInput.safeParse({ ...valid, levels: [{ id: "x", name: "A", heightCm: 10 }, { id: "x", name: "B", heightCm: 10 }] }).success).toBe(false);
    expect(cupboardTypeInput.safeParse({ ...valid, levels: [{ name: "A", heightCm: 100 }, { name: "B", heightCm: 100 }] }).success).toBe(false);
  });
});

describe("propertyCupboardInput", () => {
  it("refuses a negative or fractional order", () => {
    const base = { cupboardTypeId: "t1", placements: [{ propertyStockId: "a", cupboardLevelId: "l1", cupboardOrder: 1 }] };
    expect(propertyCupboardInput.safeParse(base).success).toBe(true);
    expect(propertyCupboardInput.safeParse({ ...base, placements: [{ ...base.placements[0], cupboardOrder: -1 }] }).success).toBe(false);
    expect(propertyCupboardInput.safeParse({ ...base, placements: [{ ...base.placements[0], cupboardOrder: 1.5 }] }).success).toBe(false);
  });
});

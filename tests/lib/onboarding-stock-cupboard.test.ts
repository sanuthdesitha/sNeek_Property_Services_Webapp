// @vitest-environment node
/** Onboarding stock step, cupboard fields (brief feature 1): older drafts, patches and the starting lists. */
import { describe, expect, it } from "vitest";
import { readWorkspace } from "@/lib/onboarding/workspace/types";
import { stockPatchSchema } from "@/lib/onboarding/workspace/schemas";
import { stockStartingList } from "@/lib/onboarding/workspace/stock-lists";

describe("onboarding stock cupboard fields", () => {
  it("reads an older draft without cupboard fields as empty, never zero", () => {
    const workspace = readWorkspace({ stock: { startFrom: "ONE_BED", rows: [{ sku: "DEF-TP", name: "Toilet Paper", unit: "roll", parLevel: 6, reorderAt: 2 }] } });
    expect(workspace.stock.cupboardTypeId).toBeNull();
    expect(workspace.stock.rows[0]).toMatchObject({ onHand: null, cupboardLevelId: null, cupboardOrder: null });
  });

  it("keeps a stored count, level and order, and drops a fractional or negative order", () => {
    const workspace = readWorkspace({
      stock: {
        cupboardTypeId: "t1",
        rows: [
          { sku: "A", name: "A", unit: "each", parLevel: 2, reorderAt: 1, onHand: 0, cupboardLevelId: "l1", cupboardOrder: 3 },
          { sku: "B", name: "B", unit: "each", parLevel: 2, reorderAt: 1, onHand: 1, cupboardLevelId: "l1", cupboardOrder: 1.5 },
          { sku: "C", name: "C", unit: "each", parLevel: 2, reorderAt: 1, cupboardLevelId: "", cupboardOrder: -1 },
        ],
      },
    });
    expect(workspace.stock.cupboardTypeId).toBe("t1");
    expect(workspace.stock.rows.map((row) => [row.onHand, row.cupboardLevelId, row.cupboardOrder])).toEqual([[0, "l1", 3], [1, "l1", null], [null, null, null]]);
  });

  it("accepts patches from older screens without the new fields and refuses bad counts", () => {
    const base = { sku: "DEF-TP", name: "Toilet Paper", unit: "roll", parLevel: 6, reorderAt: 2 };
    expect(stockPatchSchema.safeParse({ rows: [base] }).success).toBe(true);
    expect(stockPatchSchema.safeParse({ cupboardTypeId: null }).success).toBe(true);
    expect(stockPatchSchema.safeParse({ rows: [{ ...base, onHand: -1 }] }).success).toBe(false);
    expect(stockPatchSchema.safeParse({ rows: [{ ...base, cupboardOrder: 1.5 }] }).success).toBe(false);
  });

  it("starts the standard lists uncounted and not placed", () => {
    expect(stockStartingList("TWO_BED").every((row) => row.onHand === null && row.cupboardLevelId === null && row.cupboardOrder === null)).toBe(true);
  });
});

// @vitest-environment jsdom
import * as React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { CupboardDrawing } from "@/components/v2/shared/cupboard-drawing";
import { buildCupboardView, type CupboardStockRow } from "@/lib/inventory/cupboard";

const TYPE = {
  id: "t1",
  name: "KLEPPSTAD",
  widthCm: 79,
  depthCm: 55,
  heightCm: 176,
  isActive: true,
  levels: [
    { id: "l1", position: 0, name: "Top", heightCm: 44 },
    { id: "l2", position: 1, name: "Bottom", heightCm: 44 },
  ],
};

const rows: CupboardStockRow[] = [
  { propertyStockId: "s1", itemId: "i1", name: "Coffee capsules", unit: "box", category: null, onHand: 0, parLevel: 2, reorderThreshold: 1, cupboardLevelId: "l1", cupboardOrder: 0 },
  { propertyStockId: "s2", itemId: "i2", name: "Toilet paper", unit: "roll", category: null, onHand: 6, parLevel: 12, reorderThreshold: 6, cupboardLevelId: "l1", cupboardOrder: 1 },
  { propertyStockId: "s3", itemId: "i3", name: "Hand soap", unit: "bottle", category: null, onHand: 2, parLevel: 2, reorderThreshold: 1, cupboardLevelId: null, cupboardOrder: null },
];

describe("CupboardDrawing", () => {
  it("draws the size, each level with its height, items with on hand against the maximum, and items not placed", () => {
    render(<CupboardDrawing view={buildCupboardView(TYPE, rows)} selectedId={null} onSelect={() => {}} />);
    const drawing = screen.getByRole("figure", { name: "KLEPPSTAD cupboard" });
    expect(within(drawing).getByText("Width 79 cm · depth 55 cm")).toBeTruthy();
    const top = screen.getByRole("region", { name: "Level 1, Top" });
    expect(within(top).getByRole("button", { name: /1A · Coffee capsules.*0 of 2 box.*Out/ })).toBeTruthy();
    expect(within(top).getByRole("button", { name: /1B · Toilet paper.*6 of 12 roll.*Low/ })).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Level 2, Bottom" })).getByText("Nothing placed on this level yet.")).toBeTruthy();
    expect(screen.getByText("Not placed in the cupboard (1)")).toBeTruthy();
  });

  it("selects an item by keyboard-reachable button and marks it pressed", () => {
    const onSelect = vi.fn();
    const { rerender } = render(<CupboardDrawing view={buildCupboardView(TYPE, rows)} selectedId={null} onSelect={onSelect} />);
    fireEvent.click(screen.getByRole("button", { name: /Toilet paper/ }));
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ propertyStockId: "s2", status: "low", free: 6 }));
    rerender(<CupboardDrawing view={buildCupboardView(TYPE, rows)} selectedId="s2" onSelect={onSelect} />);
    expect(screen.getByRole("button", { name: /Toilet paper/ }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: /Coffee capsules/ }).getAttribute("aria-pressed")).toBe("false");
  });
});

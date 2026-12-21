// @vitest-environment jsdom
/**
 * Count card for the item tapped in the cupboard drawing (design approved
 * 2026-12-20). It only adds stock through the existing restock route: raising
 * the count sends the difference, and a count below the record is never sent.
 */
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { RestockCountCard, spotInWords } from "@/components/v2/cleaner/restock-count-card";
import { buildCupboardView, type CupboardStockRow, type CupboardTypeShape } from "@/lib/inventory/cupboard";

const type: CupboardTypeShape = {
  id: "type-1",
  name: "IKEA KLEPPSTAD, 2 doors",
  widthCm: 79,
  depthCm: 55,
  heightCm: 176,
  isActive: true,
  levels: [
    { id: "l1", position: 0, name: "Top shelf", heightCm: 44 },
    { id: "l2", position: 1, name: "Coffee and tea", heightCm: 44 },
  ],
};

function row(id: string, name: string, onHand: number, level: string | null, order: number | null): CupboardStockRow {
  return { propertyStockId: id, itemId: `item-${id}`, name, unit: "boxes", category: null, onHand, parLevel: 4, reorderThreshold: 1, cupboardLevelId: level, cupboardOrder: order };
}

const view = buildCupboardView(type, [
  row("a", "Coffee capsules", 2, "l2", 1),
  row("b", "Tea bags", 1, "l2", 2),
  row("c", "Sugar sticks", 0, "l2", 3),
  row("d", "Hand soap", 2, null, null),
]);
const sugar = view.levels[1].tiles[2];

function Harness({ onSave, saving = false }: { onSave: (addQty: number) => void; saving?: boolean }) {
  const [added, setAdded] = React.useState("");
  return (
    <>
      <RestockCountCard tile={sugar} view={view} added={added} saving={saving} onAdded={setAdded} onSave={onSave} />
      <output data-testid="added">{added}</output>
    </>
  );
}

afterEach(cleanup);

describe("restock count card", () => {
  it("says where the item sits in words, and that an unplaced item is not placed", () => {
    expect(spotInWords(view, sugar)).toBe("Level 2, third from the left");
    expect(spotInWords(view, view.unplaced[0])).toBe("Not placed in the cupboard");
  });

  it("starts at the recorded count with nothing to save, and cannot go below the record", () => {
    const onSave = vi.fn();
    render(<Harness onSave={onSave} />);
    expect(screen.getByLabelText("In the cupboard now")).toHaveProperty("value", "0");
    expect(screen.getByRole("button", { name: "One less" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Save count" })).toHaveProperty("disabled", true);
    expect(screen.getByText(/Needs 4 boxes to fill\./)).toBeTruthy();
  });

  it("raising the count shares the list's draft and saves the difference", () => {
    const onSave = vi.fn();
    render(<Harness onSave={onSave} />);
    fireEvent.click(screen.getByRole("button", { name: "One more" }));
    fireEvent.click(screen.getByRole("button", { name: "One more" }));
    expect(screen.getByTestId("added").textContent).toBe("2");
    expect(screen.getByText(/Needs 2 boxes to fill\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save count (+2)" }));
    expect(onSave).toHaveBeenCalledWith(2);
  });

  it("a typed count below the record is refused in words and never sent", () => {
    const onSave = vi.fn();
    const coffee = view.levels[1].tiles[0];
    function Lower() {
      const [added, setAdded] = React.useState("1");
      return <RestockCountCard tile={coffee} view={view} added={added} saving={false} onAdded={setAdded} onSave={onSave} />;
    }
    render(<Lower />);
    const input = screen.getByLabelText("In the cupboard now");
    expect(input).toHaveProperty("value", "3");
    fireEvent.change(input, { target: { value: "1" } });
    expect(screen.getByRole("alert").textContent).toContain("The record says 2 boxes");
    expect(screen.getByRole("button", { name: /Save count/ })).toHaveProperty("disabled", true);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("is frozen while saving", () => {
    render(<Harness onSave={vi.fn()} saving />);
    expect(screen.getByLabelText("In the cupboard now")).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "One more" })).toHaveProperty("disabled", true);
  });
});

import { describe, expect, it } from "vitest";
import {
  checkLaundryInvoicePeriod,
  defaultLaundryInvoicePeriod,
  formatLaundryInvoiceNumber,
  laundryActionNeedsAdmin,
  laundryInvoiceStillMatches,
  laundryLineDifferences,
  nextLaundryInvoiceSequence,
  readLaundryRunFacts,
  summarizeLaundryInvoiceRuns,
  type LaundryInvoiceRun,
} from "@/lib/laundry/laundry-invoice-rules";

const note = (value: object) => ({ notes: JSON.stringify(value) });

describe("laundry run facts", () => {
  it("prices from the last drop-off note, then the stored cost, and never invents zero", () => {
    expect(readLaundryRunFacts([note({ event: "DROPPED", totalPrice: 10 }), note({ event: "DROPPED", totalPrice: 12.5 })], 99)).toEqual({ bagCount: null, price: 12.5 });
    expect(readLaundryRunFacts([note({ event: "DROPPED" })], 30)).toEqual({ bagCount: null, price: 30 });
    expect(readLaundryRunFacts([note({ event: "DROPPED" })], null)).toEqual({ bagCount: null, price: null });
    expect(readLaundryRunFacts([{ notes: "not json" }], undefined).price).toBeNull();
  });

  it("counts bags from pickup first, then drop-off", () => {
    expect(readLaundryRunFacts([note({ event: "PICKED_UP", bagCount: 3.4 }), note({ event: "DROPPED", bagCount: 9 })], 1).bagCount).toBe(3);
    expect(readLaundryRunFacts([note({ event: "DROPPED", bagCount: 2 })], 1).bagCount).toBe(2);
  });
});

describe("laundry invoice period", () => {
  it("accepts real, ordered days up to today and at most 92 days", () => {
    expect(checkLaundryInvoicePeriod("2026-12-01", "2026-12-14", "2026-12-21")).toEqual({ ok: true });
    expect(checkLaundryInvoicePeriod("2026-12-14", "2026-12-01", "2026-12-21").ok).toBe(false);
    expect(checkLaundryInvoicePeriod("2026-12-01", "2026-12-22", "2026-12-21").ok).toBe(false);
    expect(checkLaundryInvoicePeriod("2026-09-20", "2026-12-21", "2026-12-21").ok).toBe(false);
    expect(checkLaundryInvoicePeriod("2026-09-21", "2026-12-21", "2026-12-21").ok).toBe(true);
    expect(checkLaundryInvoicePeriod("2026-12", "2026-12-21", "2026-12-21").ok).toBe(false);
  });

  it("starts the day after the last invoice, else the first of the month", () => {
    expect(defaultLaundryInvoicePeriod(null, "2026-12-21")).toEqual({ startDay: "2026-12-01", endDay: "2026-12-21" });
    expect(defaultLaundryInvoicePeriod("2026-12-14", "2026-12-21")).toEqual({ startDay: "2026-12-15", endDay: "2026-12-21" });
    expect(defaultLaundryInvoicePeriod("2026-12-21", "2026-12-21")).toEqual({ startDay: "2026-12-21", endDay: "2026-12-21" });
    expect(defaultLaundryInvoicePeriod("2025-01-01", "2026-12-21").startDay).toBe("2026-09-21");
  });
});

const run = (taskId: string, propertyId: string, price: number | null, bagCount: number | null): LaundryInvoiceRun => ({
  taskId,
  propertyId,
  propertyName: propertyId === "p1" ? "Bondi Studio" : "Kirra Beach House",
  droppedAt: "2026-12-10T00:00:00.000Z",
  bagCount,
  price,
});

describe("laundry invoice summary", () => {
  it("groups by property in cents and leaves unpriced runs out", () => {
    const summary = summarizeLaundryInvoiceRuns([run("a", "p1", 0.1, 2), run("b", "p1", 0.2, null), run("c", "p2", 20, 3), run("d", "p2", null, 4)]);
    expect(summary.total).toBe(20.3);
    expect(summary.bags).toBe(5);
    expect(summary.runsWithoutBagCount).toBe(1);
    expect(summary.unpriced.map((item) => item.taskId)).toEqual(["d"]);
    expect(summary.groups).toEqual([
      { propertyId: "p1", propertyName: "Bondi Studio", runs: 2, bags: 2, runsWithoutBagCount: 1, amount: 0.3 },
      { propertyId: "p2", propertyName: "Kirra Beach House", runs: 1, bags: 3, runsWithoutBagCount: 0, amount: 20 },
    ]);
  });

  it("matches only the same runs and total the sender checked", () => {
    const summary = summarizeLaundryInvoiceRuns([run("a", "p1", 10, 1), run("b", "p2", 5, 1)]);
    expect(laundryInvoiceStillMatches({ taskIds: ["b", "a"], expectedTotal: 15 }, summary)).toBe(true);
    expect(laundryInvoiceStillMatches({ taskIds: ["a"], expectedTotal: 15 }, summary)).toBe(false);
    expect(laundryInvoiceStillMatches({ taskIds: ["a", "b"], expectedTotal: 15.01 }, summary)).toBe(false);
  });
});

describe("laundry invoice numbers and decisions", () => {
  it("numbers LN-0001 onwards", () => {
    expect(formatLaundryInvoiceNumber(nextLaundryInvoiceSequence(null))).toBe("LN-0001");
    expect(formatLaundryInvoiceNumber(nextLaundryInvoiceSequence("LN-0031"))).toBe("LN-0032");
    expect(formatLaundryInvoiceNumber(nextLaundryInvoiceSequence("LN-9999"))).toBe("LN-10000");
  });

  it("names what changed on a run since it was sent", () => {
    const line = { bagCount: 3, amount: 20 };
    const current = { exists: true, status: "DROPPED", voided: false, bagCount: 3, price: 20 };
    expect(laundryLineDifferences({ line, current })).toEqual([]);
    expect(laundryLineDifferences({ line, current: { ...current, exists: false } })).toEqual(["RUN_REMOVED"]);
    expect(laundryLineDifferences({ line, current: { ...current, voided: true, status: "SKIPPED_PICKUP" } })).toEqual(["RUN_VOIDED", "NOT_RETURNED"]);
    expect(laundryLineDifferences({ line, current: { ...current, bagCount: 2, price: null } })).toEqual(["BAGS_CHANGED", "PRICE_MISSING"]);
    expect(laundryLineDifferences({ line, current: { ...current, price: 20.001 } })).toEqual([]);
    expect(laundryLineDifferences({ line, current: { ...current, price: 22 } })).toEqual(["PRICE_CHANGED"]);
  });

  it("keeps approval and payment for administrators", () => {
    expect(laundryActionNeedsAdmin("approve")).toBe(true);
    expect(laundryActionNeedsAdmin("pay")).toBe(true);
    expect(laundryActionNeedsAdmin("return")).toBe(false);
  });
});

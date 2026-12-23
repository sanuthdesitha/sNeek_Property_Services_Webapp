import { describe, expect, it } from "vitest";
import {
  bedStanding,
  costInWords,
  costTotal,
  parseLinenSettings,
  parsePriceToCents,
  pieceCountLinesInput,
  pieceDifferences,
  resolveLinenMethod,
  setsLostToWriteOffs,
  stageComparedWith,
  writeOffReasonForReport,
} from "@/lib/linen/model";
import { PILOTS, parsePilotState, pilotApplies } from "@/lib/pilots/registry";

describe("linen method", () => {
  it("lets the property beat the client and the client beat the default", () => {
    expect(resolveLinenMethod({ propertyMethod: "PIECE_COUNT", clientMethod: "KIT", defaultMethod: "KIT" })).toEqual({ method: "PIECE_COUNT", source: "PROPERTY" });
    expect(resolveLinenMethod({ propertyMethod: null, clientMethod: "PIECE_COUNT", defaultMethod: "KIT" })).toEqual({ method: "PIECE_COUNT", source: "CLIENT" });
    expect(resolveLinenMethod({ propertyMethod: null, clientMethod: null, defaultMethod: "KIT" })).toEqual({ method: "KIT", source: "DEFAULT" });
  });

  it("skips a stored value it does not know instead of guessing", () => {
    expect(resolveLinenMethod({ propertyMethod: "WEIGH", clientMethod: "bags", defaultMethod: "PIECE_COUNT" })).toEqual({ method: "PIECE_COUNT", source: "DEFAULT" });
  });

  it("reads settings safely", () => {
    expect(parseLinenSettings(null)).toEqual({ defaultMethod: "KIT", defaultTargetSets: 3 });
    expect(parseLinenSettings({ defaultMethod: "PIECE_COUNT", defaultTargetSets: 4 })).toEqual({ defaultMethod: "PIECE_COUNT", defaultTargetSets: 4 });
    expect(parseLinenSettings({ defaultMethod: "X", defaultTargetSets: 0 })).toEqual({ defaultMethod: "KIT", defaultTargetSets: 3 });
  });
});

describe("bed standing", () => {
  it("does not invent a warning for a bed nobody has counted", () => {
    expect(bedStanding({ targetSets: 3, setsHeld: null, setsLostSinceCount: 0, atLaundry: 1 })).toEqual({ level: "NOT_COUNTED", setsNow: null, atLaundry: 1, cleanOnSite: null });
  });

  it("is enough at target with a clean set on site", () => {
    expect(bedStanding({ targetSets: 3, setsHeld: 3, setsLostSinceCount: 0, atLaundry: 1 })).toMatchObject({ level: "ENOUGH", cleanOnSite: 1, setsNow: 3 });
  });

  it("is low under target while a clean set is still on site", () => {
    expect(bedStanding({ targetSets: 3, setsHeld: 2, setsLostSinceCount: 0, atLaundry: 0 })).toMatchObject({ level: "LOW", cleanOnSite: 1 });
  });

  it("is short when no clean set is on site, even at target", () => {
    expect(bedStanding({ targetSets: 3, setsHeld: 3, setsLostSinceCount: 0, atLaundry: 2 })).toMatchObject({ level: "SHORT", cleanOnSite: 0 });
    expect(bedStanding({ targetSets: 3, setsHeld: 3, setsLostSinceCount: 1, atLaundry: 1 })).toMatchObject({ level: "SHORT", setsNow: 2, cleanOnSite: 0 });
  });

  it("never goes below zero", () => {
    expect(bedStanding({ targetSets: 2, setsHeld: 1, setsLostSinceCount: 5, atLaundry: 4 })).toMatchObject({ setsNow: 0, cleanOnSite: 0, level: "SHORT" });
  });
});

describe("sets lost to write-offs", () => {
  const kit = [
    { pieceTypeId: "sheet", quantity: 1 },
    { pieceTypeId: "pillowcase", quantity: 4 },
  ];

  it("counts by the piece that runs out first", () => {
    expect(setsLostToWriteOffs(kit, [{ pieceTypeId: "pillowcase", quantity: 2 }])).toBe(1);
    expect(setsLostToWriteOffs(kit, [{ pieceTypeId: "pillowcase", quantity: 5 }])).toBe(2);
    expect(setsLostToWriteOffs(kit, [{ pieceTypeId: "pillowcase", quantity: 2 }, { pieceTypeId: "sheet", quantity: 2 }])).toBe(2);
  });

  it("ignores pieces that are not in the kit and a bed with no kit", () => {
    expect(setsLostToWriteOffs(kit, [{ pieceTypeId: "towel", quantity: 9 }])).toBe(0);
    expect(setsLostToWriteOffs([], [{ pieceTypeId: "sheet", quantity: 1 }])).toBe(0);
  });
});

describe("piece counts", () => {
  const packed = [
    { pieceTypeId: "sheet", name: "Fitted sheet", count: 2 },
    { pieceTypeId: "pillowcase", name: "Pillowcase", count: 7 },
  ];

  it("finds no difference when the counts match", () => {
    expect(pieceDifferences(packed, [...packed].reverse())).toEqual([]);
  });

  it("names each piece that differs, treating a missing piece as none", () => {
    const received = [
      { pieceTypeId: "pillowcase", name: "Pillowcase", count: 6 },
      { pieceTypeId: "towel", name: "Bath towel", count: 1 },
    ];
    expect(pieceDifferences(packed, received)).toEqual([
      { pieceTypeId: "sheet", name: "Fitted sheet", expected: 2, actual: 0 },
      { pieceTypeId: "pillowcase", name: "Pillowcase", expected: 7, actual: 6 },
      { pieceTypeId: "towel", name: "Bath towel", expected: 0, actual: 1 },
    ]);
  });

  it("compares each stage with the one before it", () => {
    expect(stageComparedWith("CLEANER_PACKED")).toBeNull();
    expect(stageComparedWith("LAUNDRY_RECEIVED")).toBe("CLEANER_PACKED");
    expect(stageComparedWith("LAUNDRY_RETURNED")).toBe("LAUNDRY_RECEIVED");
  });

  it("refuses a piece listed twice, a negative count and a fraction", () => {
    expect(pieceCountLinesInput.safeParse([{ pieceTypeId: "a", count: 1 }, { pieceTypeId: "a", count: 2 }]).success).toBe(false);
    expect(pieceCountLinesInput.safeParse([{ pieceTypeId: "a", count: -1 }]).success).toBe(false);
    expect(pieceCountLinesInput.safeParse([{ pieceTypeId: "a", count: 1.5 }]).success).toBe(false);
    expect(pieceCountLinesInput.safeParse([{ pieceTypeId: "a", count: 0 }]).success).toBe(true);
  });
});

describe("cost", () => {
  it("never counts a piece with no price as zero", () => {
    const total = costTotal([
      { quantity: 2, unitCostCents: 1250 },
      { quantity: 3, unitCostCents: null },
    ]);
    expect(total).toEqual({ knownCents: 2500, unknownPieces: 3, pieces: 5 });
    expect(costInWords(total)).toBe("$25.00 + 3 not priced");
  });

  it("says not known when nothing had a price, and a plain amount when all did", () => {
    expect(costInWords(costTotal([{ quantity: 1, unitCostCents: null }]))).toBe("Not known");
    expect(costInWords(costTotal([{ quantity: 2, unitCostCents: 999 }]))).toBe("$19.98");
    expect(costInWords(costTotal([]))).toBe("$0.00");
  });

  it("reads a typed price to whole cents", () => {
    expect(parsePriceToCents("12")).toBe(1200);
    expect(parsePriceToCents("$12.5")).toBe(1250);
    expect(parsePriceToCents("0.99")).toBe(99);
    expect(parsePriceToCents("  ")).toBeNull();
    expect(parsePriceToCents("12.345")).toBeUndefined();
    expect(parsePriceToCents("abc")).toBeUndefined();
    expect(parsePriceToCents("-3")).toBeUndefined();
  });
});

describe("reports and the pilot", () => {
  it("turns a piece that is not there into a lost write-off", () => {
    expect(writeOffReasonForReport("NOT_THERE")).toBe("LOST");
    expect(writeOffReasonForReport("STAINED")).toBe("STAINED");
    expect(writeOffReasonForReport("TORN")).toBe("TORN");
  });

  it("is registered as a pilot that is off until switched on", () => {
    expect(PILOTS.find((pilot) => pilot.key === "linen-tracking")?.built).toBe(true);
    expect(pilotApplies(parsePilotState(null), "linen-tracking", { userId: "u", propertyId: "p" })).toBe(false);
  });
});

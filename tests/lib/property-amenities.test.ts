/**
 * The property › What's here answers (2026-12-16): a line is "Not answered"
 * until the office answers it, an older stored value never counts as an
 * answer, and a save merges only the lines sent.
 */
import { describe, expect, it } from "vitest";
import {
  AMENITIES,
  AMENITY_KEYS,
  amenityDef,
  amenityForFormFact,
  applyAmenityAnswers,
  isAmenityKey,
  readAmenityAnswers,
  unansweredAmenityKeys,
} from "@/lib/properties/amenities";
import { FEATURE_DEFS } from "@/lib/checklists/features";

const answerOf = (source: Parameters<typeof readAmenityAnswers>[0], key: string) => readAmenityAnswers(source).find((row) => row.key === key)!;

describe("What's here lines", () => {
  it("lists balcony plus every checklist feature once, each in a group", () => {
    expect(new Set(AMENITY_KEYS).size).toBe(AMENITY_KEYS.length);
    expect(AMENITY_KEYS).toContain("balcony");
    for (const feature of FEATURE_DEFS) expect(AMENITIES.some((def) => def.storage.kind === "feature" && def.storage.feature === feature.key)).toBe(true);
    expect(amenityDef("balcony")?.storage).toEqual({ kind: "column", column: "hasBalcony" });
    expect(amenityForFormFact("hasBalcony")?.key).toBe("balcony");
    expect(isAmenityKey("balcony")).toBe(true);
    expect(isAmenityKey("helipad")).toBe(false);
  });

  it("puts house manual and Wi-Fi card under Left for guests and the sofa bed under Beds", () => {
    expect(amenityDef("houseManual")?.group).toBe("GUESTS");
    expect(amenityDef("wifiCard")?.group).toBe("GUESTS");
    expect(amenityDef("sofaBedMadeUp")?.group).toBe("BEDS");
  });
});

describe("reading answers", () => {
  it("a new property has every line Not answered", () => {
    expect(unansweredAmenityKeys({ features: null, hasBalcony: false, amenitiesConfirmed: [] })).toEqual([...AMENITY_KEYS]);
  });

  it("an older stored Yes is shown as stored, never as the office's answer", () => {
    const row = answerOf({ features: { bbq: true }, hasBalcony: true, amenitiesConfirmed: [] }, "bbq");
    expect(row).toEqual({ key: "bbq", answer: null, stored: true });
    expect(answerOf({ features: {}, hasBalcony: true, amenitiesConfirmed: [] }, "balcony")).toEqual({ key: "balcony", answer: null, stored: true });
  });

  it("an answered line returns its stored value, No included", () => {
    const source = { features: { bbq: false, pool: true }, hasBalcony: false, amenitiesConfirmed: ["bbq", "pool", "balcony"] };
    expect(answerOf(source, "bbq").answer).toBe(false);
    expect(answerOf(source, "pool").answer).toBe(true);
    expect(answerOf(source, "balcony").answer).toBe(false);
  });

  it("confirmed with nothing stored stays Not answered rather than becoming No", () => {
    expect(answerOf({ features: {}, hasBalcony: null, amenitiesConfirmed: ["bbq", "balcony"] }, "bbq").answer).toBeNull();
    expect(answerOf({ features: {}, hasBalcony: null, amenitiesConfirmed: ["balcony"] }, "balcony").answer).toBeNull();
  });

  it("ignores malformed stored values", () => {
    expect(answerOf({ features: { bbq: "yes" }, amenitiesConfirmed: ["bbq"] }, "bbq")).toEqual({ key: "bbq", answer: null, stored: null });
    expect(answerOf({ features: [true], amenitiesConfirmed: ["bbq"] }, "bbq").stored).toBeNull();
  });
});

describe("applying a save", () => {
  it("merges only the lines sent and keeps others' values and confirmations", () => {
    const source = { features: { bbq: true, pool: false, legacyFlag: true }, hasBalcony: true, amenitiesConfirmed: ["pool"] };
    const next = applyAmenityAnswers(source, { bbq: false });
    expect(next.features).toEqual({ bbq: false, pool: false, legacyFlag: true });
    expect(next.hasBalcony).toBeUndefined();
    expect(next.confirmed).toEqual(AMENITY_KEYS.filter((key) => key === "pool" || key === "bbq"));
    expect(next.changed).toEqual(["bbq"]);
  });

  it("writes balcony to its column, and confirming the stored value is not a change", () => {
    const next = applyAmenityAnswers({ features: {}, hasBalcony: true, amenitiesConfirmed: [] }, { balcony: true, pool: true });
    expect(next.hasBalcony).toBe(true);
    expect(next.features).toEqual({ pool: true });
    expect(next.changed).toEqual(["pool"]);
    expect(next.confirmed).toContain("balcony");
  });

  it("skips unknown keys rather than storing them", () => {
    const next = applyAmenityAnswers({ features: {}, amenitiesConfirmed: [] }, { helipad: true });
    expect(next.features).toEqual({});
    expect(next.confirmed).toEqual([]);
    expect(next.changed).toEqual([]);
  });
});

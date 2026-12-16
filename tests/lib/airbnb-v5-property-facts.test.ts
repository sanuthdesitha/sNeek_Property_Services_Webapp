// @vitest-environment node
/**
 * Amenity facts for form rules (Airbnb general form v5, 2026-12-16). Each is
 * true only when its Property.features switch is on; a property loaded without
 * features knows nothing (no fact, so the question stays hidden). `hasSofaBed`
 * is worked out from the number of sofa beds and is unknown when that number
 * is missing or unreadable.
 */
import { describe, expect, it } from "vitest";
import { deriveJobFormPropertyFacts, isJobFormPropertyKey, withJobFormPropertyFacts } from "@/lib/forms/job-form-property";
import { PROPERTY_CONDITION_KEYS } from "@/lib/forms/property-conditions";
import { FEATURE_DEFS, sanitizeFeatures } from "@/lib/checklists/features";

const AMENITY_FACTS: Array<[string, string]> = [
  ["hasDishwasher", "dishwasher"],
  ["hasBbq", "bbq"],
  ["hasPool", "pool"],
  ["hasSpa", "spa"],
  ["hasGarden", "garden"],
  ["hasAirConditioner", "airConditioner"],
  ["isPetFriendly", "petFriendly"],
  ["hasHouseManual", "houseManual"],
  ["hasWifiCard", "wifiCard"],
  ["makeUpSofaBed", "sofaBedMadeUp"],
];

describe("amenity facts a form may show or hide questions on", () => {
  it("are rule keys offered in the builder, each backed by an amenity switch", () => {
    for (const [key, feature] of AMENITY_FACTS) {
      expect(isJobFormPropertyKey(key), key).toBe(true);
      expect(PROPERTY_CONDITION_KEYS.find((entry) => entry.key === key)?.kind, key).toBe("boolean");
      expect(FEATURE_DEFS.some((def) => def.key === feature), feature).toBe(true);
    }
    expect(isJobFormPropertyKey("hasSofaBed")).toBe(true);
    expect(PROPERTY_CONDITION_KEYS.find((entry) => entry.key === "hasSofaBed")?.kind).toBe("boolean");
  });

  it("are true only for a switch that is exactly on, and unknown without features", () => {
    for (const [key, feature] of AMENITY_FACTS) {
      expect(deriveJobFormPropertyFacts({ features: { [feature]: true } })[key], key).toBe(true);
      expect(deriveJobFormPropertyFacts({ features: { [feature]: "true" } })[key], key).toBe(false);
      expect(deriveJobFormPropertyFacts({ features: {} })[key], key).toBe(false);
      expect(deriveJobFormPropertyFacts({ bedrooms: 2 })[key], key).toBeUndefined();
    }
  });

  it("works out hasSofaBed from the number of sofa beds, unknown when the number is not readable", () => {
    expect(deriveJobFormPropertyFacts({ sofaBedCount: 2 }).hasSofaBed).toBe(true);
    expect(deriveJobFormPropertyFacts({ sofaBedCount: 0 }).hasSofaBed).toBe(false);
    expect(deriveJobFormPropertyFacts({ sofaBedCount: null }).hasSofaBed).toBeUndefined();
    expect(deriveJobFormPropertyFacts({ sofaBedCount: -1 }).hasSofaBed).toBeUndefined();
    expect(deriveJobFormPropertyFacts({ bedrooms: 2 }).hasSofaBed).toBeUndefined();
    // An already-projected payload carries the fact itself.
    expect(deriveJobFormPropertyFacts({ hasSofaBed: true }).hasSofaBed).toBe(true);
  });

  it("keeps the new switches when an admin or client saves amenities, and never sends the raw JSON to a cleaner", () => {
    expect(sanitizeFeatures({ houseManual: true, wifiCard: true, sofaBedMadeUp: true, unknownThing: true })).toEqual({ houseManual: true, wifiCard: true, sofaBedMadeUp: true });
    const projected = withJobFormPropertyFacts({ name: "Unit 4", sofaBedCount: 1, features: { houseManual: true } });
    expect(Object.hasOwn(projected, "features")).toBe(false);
    expect(projected).toMatchObject({ hasHouseManual: true, hasWifiCard: false, hasSofaBed: true });
  });
});

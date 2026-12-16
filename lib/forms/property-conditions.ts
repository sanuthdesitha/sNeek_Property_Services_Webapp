/**
 * Property facts a show/hide rule can read ("Shown if the property has a
 * balcony"). Every key here is in the cleaner-visible projection
 * (lib/forms/job-form-property.ts → isJobFormPropertyKey: a column, or a fact
 * derived from one such as hasLivePlants), so the phone and
 * the submit route evaluate the rule from the same data. Equality only, as
 * lib/forms/visibility.ts compares them.
 *
 * Client-safe: no database.
 */
import type { PropertyFieldCondition } from "./types";

export type PropertyConditionKind = "boolean" | "number";

export type PropertyConditionKey = {
  key: string;
  label: string;
  kind: PropertyConditionKind;
  /** Wording for a badge: `Property ${phrase(value)}`. */
  phrase: (value: unknown) => string;
};

const yesNo = (yes: string, no: string) => (value: unknown) => (value === true || value === "true" ? yes : no);
const count = (noun: string) => (value: unknown) => `has ${String(value ?? "?")} ${noun}`;

export const PROPERTY_CONDITION_KEYS: readonly PropertyConditionKey[] = [
  { key: "hasBalcony", label: "Has a balcony", kind: "boolean", phrase: yesNo("has a balcony", "has no balcony") },
  { key: "inventoryEnabled", label: "Tracks stock", kind: "boolean", phrase: yesNo("tracks stock", "does not track stock") },
  { key: "laundryEnabled", label: "Has laundry service", kind: "boolean", phrase: yesNo("has laundry service", "has no laundry service") },
  // Derived from Property.features.livePlants (lib/forms/job-form-property.ts).
  { key: "hasLivePlants", label: "Has live plants", kind: "boolean", phrase: yesNo("has live plants", "has no live plants") },
  // Amenity switches (Property.features), for the Airbnb general form v5.
  { key: "hasDishwasher", label: "Has a dishwasher", kind: "boolean", phrase: yesNo("has a dishwasher", "has no dishwasher") },
  { key: "hasBbq", label: "Has a BBQ", kind: "boolean", phrase: yesNo("has a BBQ", "has no BBQ") },
  { key: "hasPool", label: "Has a pool", kind: "boolean", phrase: yesNo("has a pool", "has no pool") },
  { key: "hasSpa", label: "Has a spa or hot tub", kind: "boolean", phrase: yesNo("has a spa or hot tub", "has no spa or hot tub") },
  { key: "hasGarden", label: "Has a garden or patio", kind: "boolean", phrase: yesNo("has a garden or patio", "has no garden or patio") },
  { key: "hasAirConditioner", label: "Has air conditioning", kind: "boolean", phrase: yesNo("has air conditioning", "has no air conditioning") },
  { key: "isPetFriendly", label: "Is pet-friendly", kind: "boolean", phrase: yesNo("is pet-friendly", "is not pet-friendly") },
  { key: "hasHouseManual", label: "Has a house manual for guests", kind: "boolean", phrase: yesNo("has a house manual", "has no house manual") },
  { key: "hasWifiCard", label: "Has a Wi-Fi card for guests", kind: "boolean", phrase: yesNo("has a Wi-Fi card", "has no Wi-Fi card") },
  { key: "makeUpSofaBed", label: "Client wants the sofa bed made up", kind: "boolean", phrase: yesNo("wants the sofa bed made up", "does not want the sofa bed made up") },
  // Worked out from the number of sofa beds (more than 0).
  { key: "hasSofaBed", label: "Has a sofa bed", kind: "boolean", phrase: yesNo("has a sofa bed", "has no sofa bed") },
  { key: "bedrooms", label: "Number of bedrooms", kind: "number", phrase: count("bedrooms") },
  { key: "bathrooms", label: "Number of bathrooms", kind: "number", phrase: count("bathrooms") },
  { key: "sofaBedCount", label: "Number of sofa beds", kind: "number", phrase: count("sofa beds") },
  { key: "floorCount", label: "Number of floors", kind: "number", phrase: count("floors") },
  { key: "linenBufferSets", label: "Spare linen sets", kind: "number", phrase: count("spare linen sets") },
];

export function propertyConditionKey(key: string): PropertyConditionKey | undefined {
  return PROPERTY_CONDITION_KEYS.find((entry) => entry.key === key);
}

/** The operand a stored property rule compares against (`value`, else legacy `equals`). */
export function propertyConditionValue(condition: PropertyFieldCondition): unknown {
  return "value" in condition ? condition.value : condition.equals;
}

/** Short badge text, e.g. "If property has a balcony". */
export function describePropertyCondition(condition: PropertyFieldCondition): string {
  const meta = propertyConditionKey(condition.propertyField);
  const value = propertyConditionValue(condition);
  if (!meta) return `If property ${condition.propertyField} is ${String(value)}`;
  return `If property ${meta.phrase(value)}`;
}

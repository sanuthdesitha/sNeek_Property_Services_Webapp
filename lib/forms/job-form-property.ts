/** Cleaner-visible operational context. Kept explicit to exclude customer,
 * financial and internal fields from template conditions and API payloads. */
const jobFormPropertyColumns = {
  name: true, address: true, suburb: true, state: true, postcode: true,
  latitude: true, longitude: true, placeId: true, linenBufferSets: true,
  accessInfo: true, hasBalcony: true, bedrooms: true, bathrooms: true,
  inventoryEnabled: true, laundryEnabled: true, cleaningDurationMinutes: true,
  laundryBagLabel: true, laundryBagColor: true, sofaBedCount: true, setupGuide: true,
  floorCount: true, defaultCheckinTime: true, defaultCheckoutTime: true,
} as const;

/**
 * Facts derived from a stored column rather than read from one. The raw
 * column (`features`, the amenity JSON) is selected so the fact can be worked
 * out, but only the derived boolean ever reaches a form, a rule or a payload.
 */
type FeatureFact = {
  /** The key a form rule reads, e.g. "hasLivePlants". */
  key: string;
  /** The Property.features flag it is true for, e.g. "livePlants". */
  feature: string;
};

/**
 * Amenity switches a form may show or hide questions on (Airbnb general form
 * v5, 2026-12-16). Each is true only when the property's switch is on; a
 * property that never recorded the amenity does not get its questions.
 */
const FEATURE_FACTS: readonly FeatureFact[] = [
  { key: "hasLivePlants", feature: "livePlants" },
  { key: "hasDishwasher", feature: "dishwasher" },
  { key: "hasBbq", feature: "bbq" },
  { key: "hasPool", feature: "pool" },
  { key: "hasSpa", feature: "spa" },
  { key: "hasGarden", feature: "garden" },
  { key: "hasAirConditioner", feature: "airConditioner" },
  { key: "isPetFriendly", feature: "petFriendly" },
  { key: "hasHouseManual", feature: "houseManual" },
  { key: "hasWifiCard", feature: "wifiCard" },
  { key: "makeUpSofaBed", feature: "sofaBedMadeUp" },
];

/** The form fact an amenity switch feeds, e.g. "bbq" → "hasBbq"; undefined when forms do not read it. */
export function formFactForFeature(feature: string): string | undefined {
  return FEATURE_FACTS.find((fact) => fact.feature === feature)?.key;
}

/** Facts worked out from a visible number column (`hasSofaBed` from sofaBedCount). */
type CountFact = {
  key: string;
  column: "sofaBedCount";
};

const COUNT_FACTS: readonly CountFact[] = [
  { key: "hasSofaBed", column: "sofaBedCount" },
];

function isFeatureFactKey(key: string): boolean {
  return FEATURE_FACTS.some((fact) => fact.key === key) || COUNT_FACTS.some((fact) => fact.key === key);
}

/**
 * True only when `features[feature] === true`. A property loaded without its
 * features gives undefined (unknown), never false; a property that was
 * already projected (the cleaner payload) carries the fact itself.
 */
function readFeatureFact(property: Record<string, unknown>, fact: FeatureFact): boolean | undefined {
  if (Object.hasOwn(property, "features")) {
    const features = property.features;
    if (!features || typeof features !== "object" || Array.isArray(features)) return false;
    return (features as Record<string, unknown>)[fact.feature] === true;
  }
  const carried = property[fact.key];
  return typeof carried === "boolean" ? carried : undefined;
}

/**
 * True when the count is a whole number above zero, false for zero. A missing
 * or unreadable count is unknown: no fact, so the question stays hidden.
 */
function readCountFact(property: Record<string, unknown>, fact: CountFact): boolean | undefined {
  if (Object.hasOwn(property, fact.column)) {
    const count = property[fact.column];
    if (typeof count !== "number" || !Number.isInteger(count) || count < 0) return undefined;
    return count > 0;
  }
  const carried = property[fact.key];
  return typeof carried === "boolean" ? carried : undefined;
}

/** Prisma select for the cleaner-visible property: the columns plus the inputs of derived facts. */
export const jobFormPropertySelect = { ...jobFormPropertyColumns, features: true } as const;

/** Keys a form's property rule may read: the visible columns and the derived facts. */
export function isJobFormPropertyKey(key: unknown): key is string {
  return typeof key === "string" && (Object.hasOwn(jobFormPropertyColumns, key) || isFeatureFactKey(key));
}

/** The derived facts of one property (`hasLivePlants`, `hasSofaBed`…), omitted when the input is not known. */
export function deriveJobFormPropertyFacts(property: Record<string, unknown> | null | undefined): Record<string, boolean> {
  const facts: Record<string, boolean> = {};
  if (!property || typeof property !== "object") return facts;
  for (const fact of FEATURE_FACTS) {
    const value = readFeatureFact(property, fact);
    if (value !== undefined) facts[fact.key] = value;
  }
  for (const fact of COUNT_FACTS) {
    const value = readCountFact(property, fact);
    if (value !== undefined) facts[fact.key] = value;
  }
  return facts;
}

/**
 * The property as a cleaner's form payload carries it: the raw amenity JSON
 * replaced by its derived facts. Other keys are left as they are.
 */
export function withJobFormPropertyFacts<T extends Record<string, unknown>>(property: T): Omit<T, "features"> & Record<string, unknown> {
  const facts = deriveJobFormPropertyFacts(property);
  const { features: _features, ...rest } = property;
  return { ...rest, ...facts };
}

export class UnsupportedFormPropertyConditionError extends Error {
  constructor() { super("The form uses an unsupported property condition. Contact the office to update the form."); }
}

/** Literal-key projection shared by the renderer, validation and fingerprint.
 * An unsupported condition fails closed; it must never hide required evidence. */
export function jobFormProperty(schema: unknown, property: Record<string, unknown>): Record<string, unknown> {
  function visit(node: any) {
    if (!node || typeof node !== "object") return;
    if (node.conditional && Object.hasOwn(node.conditional, "propertyField")) {
      const key = node.conditional.propertyField;
      if (!isJobFormPropertyKey(key)) {
        throw new UnsupportedFormPropertyConditionError();
      }
    }
    for (const key of ["sections", "fields", "children"]) {
      if (Array.isArray(node[key])) node[key].forEach(visit);
    }
  }
  visit(schema);
  const columns = Object.keys(jobFormPropertyColumns)
    .filter(key => Object.hasOwn(property, key) && property[key] !== undefined)
    .map(key => [key, property[key]] as const);
  return { ...Object.fromEntries(columns), ...deriveJobFormPropertyFacts(property) };
}

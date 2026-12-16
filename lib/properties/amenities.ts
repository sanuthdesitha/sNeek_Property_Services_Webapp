/**
 * What a property has, as The property › What's here shows it (2026-12-16).
 *
 * One catalog for the office page, the API and the cleaner's "Property
 * details wrong?" action. Each amenity is stored where it always was: the
 * amenity JSON (`Property.features`, keys from lib/checklists/features.ts) or,
 * for the balcony, the `hasBalcony` column. Whether the office has answered it
 * is a separate list, `Property.amenitiesConfirmed`: a key that is not listed
 * is "Not answered", even when an older editor stored a value for it.
 *
 * Plain module: no database, safe for client components.
 */
import { FEATURE_DEFS } from "@/lib/checklists/features";
import { formFactForFeature } from "@/lib/forms/job-form-property";

export type AmenityGroup = "OUTDOOR" | "KITCHEN" | "LAUNDRY" | "INSIDE" | "GUESTS" | "BEDS";

export const AMENITY_GROUP_LABEL: Record<AmenityGroup, string> = {
  OUTDOOR: "Outdoor",
  KITCHEN: "Kitchen",
  LAUNDRY: "Laundry",
  INSIDE: "Inside",
  GUESTS: "Left for guests",
  BEDS: "Beds",
};

/** Where an amenity's value is stored. */
export type AmenityStorage =
  | { kind: "feature"; feature: string }
  | { kind: "column"; column: "hasBalcony" };

export type AmenityDef = {
  key: string;
  label: string;
  hint?: string;
  group: AmenityGroup;
  storage: AmenityStorage;
  /** The property fact a form's show/hide rule reads (e.g. "hasBbq"), if any. */
  formFact?: string;
};

/** Amenity switches that are not in the default groups of lib/checklists/features.ts. */
const GROUP_OVERRIDES: Record<string, AmenityGroup> = {
  houseManual: "GUESTS",
  wifiCard: "GUESTS",
  sofaBedMadeUp: "BEDS",
};

const LABEL_OVERRIDES: Record<string, string> = {
  garden: "Garden or patio",
  spa: "Spa or hot tub",
  oven: "Oven or grill",
  fridge: "Fridge or freezer",
  petFriendly: "Pets allowed",
  plants: "Plants or artificial plants to dust",
  livePlants: "Live plants",
  houseManual: "House manual",
  wifiCard: "Wi-Fi card",
};

function groupFor(key: string, group: string): AmenityGroup {
  if (GROUP_OVERRIDES[key]) return GROUP_OVERRIDES[key];
  if (group === "OUTDOOR" || group === "KITCHEN" || group === "LAUNDRY") return group;
  return "INSIDE";
}

export const AMENITIES: readonly AmenityDef[] = [
  { key: "balcony", label: "Balcony", group: "OUTDOOR", storage: { kind: "column", column: "hasBalcony" }, formFact: "hasBalcony" },
  ...FEATURE_DEFS.map((def): AmenityDef => ({
    key: def.key,
    label: LABEL_OVERRIDES[def.key] ?? def.label,
    hint: def.hint,
    group: groupFor(def.key, def.group),
    storage: { kind: "feature", feature: def.key },
    formFact: formFactForFeature(def.key),
  })),
];

export const AMENITY_KEYS: readonly string[] = AMENITIES.map((amenity) => amenity.key);

export function amenityDef(key: string): AmenityDef | undefined {
  return AMENITIES.find((amenity) => amenity.key === key);
}

export function isAmenityKey(key: unknown): key is string {
  return typeof key === "string" && AMENITY_KEYS.includes(key);
}

/** The amenity a form fact comes from ("hasBbq" → bbq), if any. */
export function amenityForFormFact(fact: string): AmenityDef | undefined {
  return AMENITIES.find((amenity) => amenity.formFact === fact);
}

/** The stored inputs the answers are read from. */
export type AmenitySource = {
  features?: unknown;
  hasBalcony?: boolean | null;
  amenitiesConfirmed?: readonly string[] | null;
};

/**
 * One amenity as the office sees it. `answer` is null while not answered.
 * `stored` is what is saved today (forms read it), which for an unanswered
 * line may be an older editor's value: null when nothing is stored.
 */
export type AmenityAnswer = {
  key: string;
  answer: boolean | null;
  stored: boolean | null;
};

function storedValue(def: AmenityDef, source: AmenitySource): boolean | null {
  if (def.storage.kind === "column") return typeof source.hasBalcony === "boolean" ? source.hasBalcony : null;
  const features = source.features;
  if (!features || typeof features !== "object" || Array.isArray(features)) return null;
  const value = (features as Record<string, unknown>)[def.storage.feature];
  return typeof value === "boolean" ? value : null;
}

export function readAmenityAnswers(source: AmenitySource): AmenityAnswer[] {
  const confirmed = new Set(source.amenitiesConfirmed ?? []);
  return AMENITIES.map((def) => {
    const stored = storedValue(def, source);
    // Confirmed with nothing stored cannot happen through the save path; treat it as unanswered.
    const answer = confirmed.has(def.key) && stored !== null ? stored : null;
    return { key: def.key, answer, stored };
  });
}

/** Keys still "Not answered". */
export function unansweredAmenityKeys(source: AmenitySource): string[] {
  return readAmenityAnswers(source).filter((row) => row.answer === null).map((row) => row.key);
}

/**
 * What a save writes: the merged amenity JSON, the balcony column when it was
 * answered, and the confirmed list with the answered keys added. Keys not in
 * `answers` keep their stored value and confirmation.
 */
export function applyAmenityAnswers(source: AmenitySource, answers: Readonly<Record<string, boolean>>) {
  const features: Record<string, boolean> = {};
  if (source.features && typeof source.features === "object" && !Array.isArray(source.features)) {
    for (const [key, value] of Object.entries(source.features as Record<string, unknown>)) {
      if (typeof value === "boolean") features[key] = value;
    }
  }
  let hasBalcony: boolean | undefined;
  const confirmed = new Set(source.amenitiesConfirmed ?? []);
  const changed: string[] = [];
  for (const [key, value] of Object.entries(answers)) {
    const def = amenityDef(key);
    if (!def) continue;
    const before = storedValue(def, source);
    if (def.storage.kind === "column") hasBalcony = value;
    else features[def.storage.feature] = value;
    if (before !== value) changed.push(key);
    confirmed.add(key);
  }
  return { features, hasBalcony, confirmed: AMENITY_KEYS.filter((key) => confirmed.has(key)), changed };
}

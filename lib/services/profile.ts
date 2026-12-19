/**
 * The service registry (2026-12-18, plan "Every service type, not only Airbnb").
 *
 * One entry per JobType decides what that service needs. Screens and routes
 * ask this module instead of keeping their own lists of job types, so a new
 * rule for a service changes in one place. A test fails when a JobType has no
 * entry. Plain module with no Prisma import: safe in client components.
 *
 * Owner decisions (2026-12-18):
 * - All current job types stay.
 * - Home cleans: laundry is an add-on, not included; they repeat on a
 *   schedule set by the office, never from a calendar link.
 * - Maintenance reports: included for short stays, an add-on for homes and
 *   commercial sites.
 *
 * Stock lists: included for short stays, an add-on for commercial sites.
 * Phase 2 (onboarding) reads `group`, `repeats`, `laundry` and `stock`.
 */

export const SERVICE_JOB_TYPES = [
  "AIRBNB_TURNOVER",
  "DEEP_CLEAN",
  "END_OF_LEASE",
  "MOVE_IN_CLEAN",
  "GENERAL_CLEAN",
  "POST_CONSTRUCTION",
  "PRESSURE_WASH",
  "WINDOW_CLEAN",
  "LAWN_MOWING",
  "SPECIAL_CLEAN",
  "COMMERCIAL_RECURRING",
  "CARPET_STEAM_CLEAN",
  "MOLD_TREATMENT",
  "UPHOLSTERY_CLEANING",
  "TILE_GROUT_CLEANING",
  "GUTTER_CLEANING",
  "SPRING_CLEANING",
] as const;

export type ServiceJobType = (typeof SERVICE_JOB_TYPES)[number];

/** The service families from the plan. */
export type ServiceGroup = "SHORT_STAY" | "HOME" | "MOVE" | "SPECIALIST" | "OUTDOOR" | "CONSTRUCTION" | "COMMERCIAL" | "SPECIAL";

/** What a quote asks to size the job: bedrooms and bathrooms, an area, or a count of units. */
export type QuoteSizing = "ROOMS" | "AREA" | "UNITS";

/** How the jobs repeat: from a booking calendar link, on an office schedule, or one at a time. */
export type ServiceRepeats = "CALENDAR" | "SCHEDULE" | "ONE_OFF";

/** Whether a feature comes with the service, can be added on, or is not offered. */
export type ServiceOption = "INCLUDED" | "ADDON" | "NONE";

export type ServiceProfile = {
  jobType: ServiceJobType;
  label: string;
  group: ServiceGroup;
  quoteSizing: QuoteSizing;
  /** Clients may book it themselves from the portal. */
  clientBookable: boolean;
  repeats: ServiceRepeats;
  laundry: ServiceOption;
  /** A stock list of consumables the team restocks. */
  stock: ServiceOption;
  maintenance: ServiceOption;
};

export const SERVICE_GROUP_LABELS: Record<ServiceGroup, string> = {
  SHORT_STAY: "Short-stay turnover",
  HOME: "Home clean",
  MOVE: "Move and bond",
  SPECIALIST: "Specialist",
  OUTDOOR: "Outdoor",
  CONSTRUCTION: "Construction",
  COMMERCIAL: "Commercial",
  SPECIAL: "Special",
};

type ProfileRow = Omit<ServiceProfile, "jobType">;

const PROFILES: Record<ServiceJobType, ProfileRow> = {
  AIRBNB_TURNOVER: { label: "Airbnb turnover", group: "SHORT_STAY", quoteSizing: "ROOMS", clientBookable: true, repeats: "CALENDAR", laundry: "INCLUDED", stock: "INCLUDED", maintenance: "INCLUDED" },
  GENERAL_CLEAN: { label: "General clean", group: "HOME", quoteSizing: "ROOMS", clientBookable: true, repeats: "SCHEDULE", laundry: "ADDON", stock: "NONE", maintenance: "ADDON" },
  DEEP_CLEAN: { label: "Deep clean", group: "HOME", quoteSizing: "ROOMS", clientBookable: true, repeats: "SCHEDULE", laundry: "ADDON", stock: "NONE", maintenance: "ADDON" },
  SPRING_CLEANING: { label: "Spring clean", group: "HOME", quoteSizing: "ROOMS", clientBookable: true, repeats: "SCHEDULE", laundry: "ADDON", stock: "NONE", maintenance: "ADDON" },
  END_OF_LEASE: { label: "End of lease", group: "MOVE", quoteSizing: "ROOMS", clientBookable: true, repeats: "ONE_OFF", laundry: "NONE", stock: "NONE", maintenance: "NONE" },
  MOVE_IN_CLEAN: { label: "Move-in clean", group: "MOVE", quoteSizing: "ROOMS", clientBookable: false, repeats: "ONE_OFF", laundry: "NONE", stock: "NONE", maintenance: "NONE" },
  CARPET_STEAM_CLEAN: { label: "Carpet steam clean", group: "SPECIALIST", quoteSizing: "UNITS", clientBookable: false, repeats: "ONE_OFF", laundry: "NONE", stock: "NONE", maintenance: "NONE" },
  UPHOLSTERY_CLEANING: { label: "Upholstery cleaning", group: "SPECIALIST", quoteSizing: "UNITS", clientBookable: false, repeats: "ONE_OFF", laundry: "NONE", stock: "NONE", maintenance: "NONE" },
  WINDOW_CLEAN: { label: "Window clean", group: "SPECIALIST", quoteSizing: "UNITS", clientBookable: false, repeats: "ONE_OFF", laundry: "NONE", stock: "NONE", maintenance: "NONE" },
  TILE_GROUT_CLEANING: { label: "Tile and grout cleaning", group: "SPECIALIST", quoteSizing: "AREA", clientBookable: false, repeats: "ONE_OFF", laundry: "NONE", stock: "NONE", maintenance: "NONE" },
  MOLD_TREATMENT: { label: "Mould treatment", group: "SPECIALIST", quoteSizing: "AREA", clientBookable: false, repeats: "ONE_OFF", laundry: "NONE", stock: "NONE", maintenance: "NONE" },
  PRESSURE_WASH: { label: "Pressure wash", group: "OUTDOOR", quoteSizing: "AREA", clientBookable: false, repeats: "ONE_OFF", laundry: "NONE", stock: "NONE", maintenance: "NONE" },
  GUTTER_CLEANING: { label: "Gutter cleaning", group: "OUTDOOR", quoteSizing: "AREA", clientBookable: false, repeats: "ONE_OFF", laundry: "NONE", stock: "NONE", maintenance: "NONE" },
  LAWN_MOWING: { label: "Lawn mowing", group: "OUTDOOR", quoteSizing: "AREA", clientBookable: false, repeats: "SCHEDULE", laundry: "NONE", stock: "NONE", maintenance: "NONE" },
  POST_CONSTRUCTION: { label: "Post-construction clean", group: "CONSTRUCTION", quoteSizing: "AREA", clientBookable: false, repeats: "ONE_OFF", laundry: "NONE", stock: "NONE", maintenance: "NONE" },
  COMMERCIAL_RECURRING: { label: "Commercial recurring", group: "COMMERCIAL", quoteSizing: "AREA", clientBookable: false, repeats: "SCHEDULE", laundry: "NONE", stock: "ADDON", maintenance: "ADDON" },
  SPECIAL_CLEAN: { label: "Special clean", group: "SPECIAL", quoteSizing: "ROOMS", clientBookable: false, repeats: "ONE_OFF", laundry: "NONE", stock: "NONE", maintenance: "NONE" },
};

export function isServiceJobType(value: unknown): value is ServiceJobType {
  return typeof value === "string" && (SERVICE_JOB_TYPES as readonly string[]).includes(value);
}

/** The profile of a job type, or null for a value that is not a job type (never a guessed default). */
export function serviceProfile(jobType: string): ServiceProfile | null {
  return isServiceJobType(jobType) ? { jobType, ...PROFILES[jobType] } : null;
}

/** Every profile, in JobType enum order. */
export function allServiceProfiles(): ServiceProfile[] {
  return SERVICE_JOB_TYPES.map((jobType) => ({ jobType, ...PROFILES[jobType] }));
}

export function serviceLabel(jobType: string): string {
  return serviceProfile(jobType)?.label ?? jobType.replace(/_/g, " ").toLowerCase();
}

export function jobTypesSizedBy(sizing: QuoteSizing): ServiceJobType[] {
  return SERVICE_JOB_TYPES.filter((jobType) => PROFILES[jobType].quoteSizing === sizing);
}

/** Job types clients may book from the portal, in enum order. */
export const CLIENT_BOOKABLE_JOB_TYPES: readonly ServiceJobType[] = SERVICE_JOB_TYPES.filter((jobType) => PROFILES[jobType].clientBookable);

/**
 * A short-stay turnover (Airbnb and other holiday lets): the only jobs with
 * guests checking out and in, early check-in and late checkout, the arriving
 * guest's headcount and guest-related exceptions (2026-12-18). General, deep,
 * end-of-lease and every other clean have none of these. An unknown value is
 * not short stay.
 */
export function isShortStay(jobType: string | null | undefined): boolean {
  return typeof jobType === "string" && serviceProfile(jobType)?.group === "SHORT_STAY";
}

export function isClientBookable(jobType: string): boolean {
  return serviceProfile(jobType)?.clientBookable === true;
}

/**
 * The per-cleaner job form permissions (2026-12-18). Each is a list of cleaner
 * ids in the app settings; the job form and its routes read the lists on every
 * request. Edited for all cleaners in Settings › Accountability and for one
 * cleaner on their profile (Access tab). Plain module: the profile card, the
 * route and the tests read it.
 */
export const CLEANER_JOB_PERMISSION_KEYS = [
  "selectAllAllowedCleanerIds",
  "clockOutWithoutFormAllowedCleanerIds",
  "noPhotoExemptCleanerIds",
] as const;

export type CleanerJobPermissionKey = (typeof CLEANER_JOB_PERMISSION_KEYS)[number];

export type CleanerJobPermissionInfo = { title: string; description: string };

export const CLEANER_JOB_PERMISSIONS: Record<CleanerJobPermissionKey, CleanerJobPermissionInfo> = {
  selectAllAllowedCleanerIds: {
    title: "Select all on checklists",
    description: "A Select all button on checklist sections of the job form ticks every item in that section at once.",
  },
  clockOutWithoutFormAllowedCleanerIds: {
    title: "Clock out before finishing the form",
    description: "Clock out (finish form later) at Wrap up stops the clock and leaves the job waiting for the form.",
  },
  noPhotoExemptCleanerIds: {
    title: '"No photo taken" exemption',
    description: "An \"I couldn't take a photo\" option on photo fields, with a coded reason. It shows on the report and deducts QA points.",
  },
};

export type CleanerJobPermissionState = Record<CleanerJobPermissionKey, boolean>;

export function isCleanerJobPermissionKey(value: unknown): value is CleanerJobPermissionKey {
  return typeof value === "string" && (CLEANER_JOB_PERMISSION_KEYS as readonly string[]).includes(value);
}

/** PURE: which permissions this cleaner holds in the stored lists. */
export function cleanerJobPermissionState(lists: Record<CleanerJobPermissionKey, readonly string[]>, cleanerId: string): CleanerJobPermissionState {
  return {
    selectAllAllowedCleanerIds: lists.selectAllAllowedCleanerIds.includes(cleanerId),
    clockOutWithoutFormAllowedCleanerIds: lists.clockOutWithoutFormAllowedCleanerIds.includes(cleanerId),
    noPhotoExemptCleanerIds: lists.noPhotoExemptCleanerIds.includes(cleanerId),
  };
}

/** PURE: the list with this cleaner added or removed; other ids and their order are kept. */
export function withCleaner(list: readonly string[], cleanerId: string, allowed: boolean): string[] {
  const without = list.filter((id) => id !== cleanerId);
  return allowed ? [...without, cleanerId] : without;
}

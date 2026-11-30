/**
 * Thresholds for the review flags and the "Needs review" list (pilot "Review
 * flags and Needs review list", 2026-11-28). Stored in the AppSetting row
 * `reviewFlagSettings`; ADMIN changes them on Settings › Cleaners & quality ›
 * Review flags. Plain module: no server imports.
 *
 * The bedroom/bathroom estimate is unset by default: "nobody has said how long
 * a clean takes" stays unknown (no flag) instead of becoming an invented
 * number.
 *
 * Photo timing is not a threshold (owner decision 2026-11-30: cleaners take
 * photos whenever they like, in any order). The "Photos taken in a few
 * minutes" flag and its two keys (`photoBurstMinutes`, `photoBurstMinPhotos`)
 * were removed; a stored value that still carries them is read normally —
 * the schema is not strict, so unknown keys are dropped, never "unreadable".
 */
import { z } from "zod";

export const REVIEW_FLAG_SETTINGS_KEY = "reviewFlagSettings";

const minutes = z.number().int().min(0).max(1440);

export const reviewFlagSettingsSchema = z.object({
  /** Flag "Much shorter than expected" when time on site is under this percentage of the expected time. */
  shortSharePercent: z.number().int().min(10).max(90),
  /** One in N unflagged submissions is listed as a random sample; 0 = no sample. */
  sampleOneIn: z.number().int().min(0).max(100),
  /** Settings-based estimate when the job and property carry no hours. Null base = no estimate. */
  estimate: z.object({
    baseMinutes: minutes.nullable(),
    perBedroomMinutes: minutes.nullable(),
    perBathroomMinutes: minutes.nullable(),
  }),
});

export type ReviewFlagSettings = z.infer<typeof reviewFlagSettingsSchema>;

export const DEFAULT_REVIEW_FLAG_SETTINGS: ReviewFlagSettings = {
  shortSharePercent: 50,
  sampleOneIn: 5,
  estimate: { baseMinutes: null, perBedroomMinutes: null, perBathroomMinutes: null },
};

/** The stored value with who changed it. */
export type StoredReviewFlagSettings = {
  settings: ReviewFlagSettings;
  changedAt: string | null;
  changedById: string | null;
};

export type ReviewFlagSettingsRead =
  | ({ readable: true } & StoredReviewFlagSettings)
  | { readable: false; settings: ReviewFlagSettings; changedAt: null; changedById: null };

/**
 * Nothing saved → the defaults (readable). A value that cannot be read →
 * the defaults, marked unreadable so the screens say so.
 */
export function parseReviewFlagSettings(raw: unknown): ReviewFlagSettingsRead {
  if (raw === undefined || raw === null) return { readable: true, settings: DEFAULT_REVIEW_FLAG_SETTINGS, changedAt: null, changedById: null };
  const record = typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  const parsed = record ? reviewFlagSettingsSchema.safeParse(record.settings) : null;
  if (!record || !parsed?.success) return { readable: false, settings: DEFAULT_REVIEW_FLAG_SETTINGS, changedAt: null, changedById: null };
  return {
    readable: true,
    settings: parsed.data,
    changedAt: typeof record.changedAt === "string" ? record.changedAt : null,
    changedById: typeof record.changedById === "string" ? record.changedById : null,
  };
}

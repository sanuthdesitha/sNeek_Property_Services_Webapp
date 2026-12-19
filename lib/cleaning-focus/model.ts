/**
 * Cleaning focus (pilot "Cleaning focus", 2026-11-30): the office picks one
 * extra area to clean at every property for a week or two ("Inside
 * wardrobes"), and rotates it so untouched areas get done in turn.
 *
 * Plain module (no server imports): the input shapes, the calendar rules and
 * the proof rules, shared by the routes, the screens and the tests. Dates are
 * organisation calendar days as "yyyy-MM-dd" strings, never shifted.
 */
import { z } from "zod";
import { SERVICE_JOB_TYPES, type ServiceJobType } from "@/lib/services/profile";

export const FOCUS_TITLE_MAX = 80;
export const FOCUS_INSTRUCTIONS_MAX = 1000;
export const FOCUS_REASON_MAX = 500;
/** The longest period the office can set (four weeks). */
export const FOCUS_MAX_DAYS = 28;
/** The form's default length (two weeks) and the one-tap alternative (one week). */
export const FOCUS_DEFAULT_DAYS = 14;
export const FOCUS_SHORT_DAYS = 7;
export const FOCUS_PROPERTIES_MAX = 200;
export const FOCUS_PHOTOS_MAX = 10;

/**
 * Job types a focus applies to (2026-12-18). A focus is for short-stay
 * turnovers unless the office ticks other types: a general clean or an end of
 * lease never gets one on its own.
 */
export const FOCUS_DEFAULT_JOB_TYPES: readonly ServiceJobType[] = ["AIRBNB_TURNOVER"];
const JOB_TYPE_VALUES = [...SERVICE_JOB_TYPES] as [ServiceJobType, ...ServiceJobType[]];

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

export function isDateKey(value: unknown): value is string {
  if (typeof value !== "string" || !DATE_KEY.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** A calendar day stored as a DATE column (UTC midnight) → its key. */
export function dateKeyOf(value: Date | null | undefined): string | null {
  return value ? value.toISOString().slice(0, 10) : null;
}

export function dateFromKey(key: string): Date {
  return new Date(`${key}T00:00:00.000Z`);
}

export function addDaysToDateKey(key: string, days: number): string {
  const date = dateFromKey(key);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Days from start to end, both counted. */
export function daysInclusive(startKey: string, endKey: string): number {
  return Math.round((dateFromKey(endKey).getTime() - dateFromKey(startKey).getTime()) / 86_400_000) + 1;
}

/** The end date the form offers for a start: `days` days in all (14 by default, 7 in one tap). */
export function defaultEndKey(startKey: string, days: number = FOCUS_DEFAULT_DAYS): string {
  return addDaysToDateKey(startKey, days - 1);
}

export const focusInput = z
  .object({
    title: z.string().trim().min(1, "Give the focus a short title.").max(FOCUS_TITLE_MAX, `Keep the title to ${FOCUS_TITLE_MAX} characters.`),
    instructions: z.string().trim().min(1, "Say what to clean and how.").max(FOCUS_INSTRUCTIONS_MAX, `Keep the instructions to ${FOCUS_INSTRUCTIONS_MAX} characters.`),
    startDate: z.string().refine(isDateKey, "Choose the first day."),
    endDate: z.string().refine(isDateKey, "Choose the last day."),
    proofRequired: z.boolean().default(true),
    allProperties: z.boolean().default(true),
    propertyIds: z.array(z.string().trim().min(1).max(128)).max(FOCUS_PROPERTIES_MAX).default([]),
    jobTypes: z.array(z.enum(JOB_TYPE_VALUES)).max(JOB_TYPE_VALUES.length).default([...FOCUS_DEFAULT_JOB_TYPES]),
  })
  .superRefine((value, ctx) => {
    if (isDateKey(value.startDate) && isDateKey(value.endDate)) {
      if (value.endDate < value.startDate) ctx.addIssue({ code: "custom", path: ["endDate"], message: "The last day cannot be before the first day." });
      else if (daysInclusive(value.startDate, value.endDate) > FOCUS_MAX_DAYS) ctx.addIssue({ code: "custom", path: ["endDate"], message: `A focus can last up to ${FOCUS_MAX_DAYS} days.` });
    }
    if (value.jobTypes.length === 0) ctx.addIssue({ code: "custom", path: ["jobTypes"], message: "Choose at least one job type." });
    if (!value.allProperties && value.propertyIds.length === 0) ctx.addIssue({ code: "custom", path: ["propertyIds"], message: "Choose at least one property, or all properties." });
  });
export type FocusInput = z.infer<typeof focusInput>;

export const focusPatch = z.discriminatedUnion("action", [
  z.object({ action: z.literal("end"), expectedUpdatedAt: z.string().datetime() }),
  z.object({ action: z.literal("edit"), expectedUpdatedAt: z.string().datetime(), focus: focusInput }),
]);
export type FocusPatch = z.infer<typeof focusPatch>;

/** What the calendar and scope rules need of a stored focus. */
export type FocusWindow = {
  id: string;
  startDate: string;
  endDate: string;
  /** The day it was ended early (it applies to no job from that day), or null. */
  endedOn: string | null;
  allProperties: boolean;
  propertyIds: readonly string[];
  /** The job types it applies to (never empty once saved). */
  jobTypes: readonly string[];
};

/**
 * The last day the focus applies: its end date, or the day before it was
 * ended early. Null when it was ended before it started (it never applied).
 */
export function effectiveLastDay(focus: Pick<FocusWindow, "startDate" | "endDate" | "endedOn">): string | null {
  const last = focus.endedOn ? minKey(focus.endDate, addDaysToDateKey(focus.endedOn, -1)) : focus.endDate;
  return last < focus.startDate ? null : last;
}

function minKey(a: string, b: string): string {
  return a < b ? a : b;
}

export function focusCoversDate(focus: Pick<FocusWindow, "startDate" | "endDate" | "endedOn">, dateKey: string): boolean {
  const last = effectiveLastDay(focus);
  return last !== null && dateKey >= focus.startDate && dateKey <= last;
}

export function focusCoversProperty(focus: Pick<FocusWindow, "allProperties" | "propertyIds">, propertyId: string | null | undefined): boolean {
  if (focus.allProperties) return true;
  return Boolean(propertyId) && focus.propertyIds.includes(String(propertyId));
}

/** A job type the focus does not list is never covered (an unknown type neither). */
export function focusCoversJobType(focus: Pick<FocusWindow, "jobTypes">, jobType: string | null | undefined): boolean {
  return Boolean(jobType) && focus.jobTypes.includes(String(jobType));
}

/** Day, property and job type: the whole rule for "this focus applies to this job". */
export function focusCoversJob(focus: FocusWindow, job: { dateKey: string; propertyId: string | null; jobType: string | null }): boolean {
  return focusCoversDate(focus, job.dateKey) && focusCoversProperty(focus, job.propertyId) && focusCoversJobType(focus, job.jobType);
}

/** The focus that applies to one job (at most one, enforced when saved). */
export function focusForJob<T extends FocusWindow>(focuses: readonly T[], job: { dateKey: string; propertyId: string | null; jobType: string | null }): T | null {
  return focuses.find((focus) => focusCoversJob(focus, job)) ?? null;
}

type FocusScope = Pick<FocusWindow, "allProperties" | "propertyIds" | "jobTypes">;

/** Two focuses meet when they share a job type and a property. */
function scopesIntersect(a: FocusScope, b: FocusScope): boolean {
  if (!a.jobTypes.some((type) => b.jobTypes.includes(type))) return false;
  if (a.allProperties || b.allProperties) return true;
  return a.propertyIds.some((id) => b.propertyIds.includes(id));
}

/**
 * The saved focus a new or edited one would clash with: a day both cover at
 * a property and job type both cover would give a job two focuses. Ended focuses count
 * only up to the day before they were ended.
 */
export function findOverlap<T extends FocusWindow>(candidate: Omit<FocusWindow, "id"> & { id?: string | null }, others: readonly T[]): T | null {
  const candidateLast = effectiveLastDay(candidate);
  if (candidateLast === null) return null;
  for (const other of others) {
    if (candidate.id && other.id === candidate.id) continue;
    const otherLast = effectiveLastDay(other);
    if (otherLast === null) continue;
    const datesOverlap = candidate.startDate <= otherLast && other.startDate <= candidateLast;
    if (datesOverlap && scopesIntersect(candidate, other)) return other;
  }
  return null;
}

/**
 * The owner's wording of what a focus is, for cleaners (walk finding F26,
 * 2026-12-03): one area set by the office at every property for the period,
 * not on the general cleaning list, to keep properties in very good condition.
 * The app never promises extra hours: extra time is arranged with the office.
 */
export function focusExplainer(startKey: string, endKey: string, where: "every" | "chosen" | "here" = "every"): string {
  const noun = periodNoun(startKey, endKey);
  const each = noun === "period" ? "For this period" : `Each ${noun}`;
  const at = where === "every" ? "at every property" : where === "chosen" ? "at the properties it chooses" : "for the properties";
  return `${each} the office sets one focus area ${at}. It is not on the general cleaning list and keeps the property in very good condition. If it needs extra time, tell the office.`;
}

/** "week" up to 7 days, "fortnight" up to 14, otherwise a plain "period". */
export function periodNoun(startKey: string, endKey: string): "week" | "fortnight" | "period" {
  const days = daysInclusive(startKey, endKey);
  if (days <= FOCUS_SHORT_DAYS) return "week";
  if (days <= FOCUS_DEFAULT_DAYS) return "fortnight";
  return "period";
}

/** The cleaner's card heading: "This week's focus", "This fortnight's focus" or "Current cleaning focus". */
export function focusHeading(startKey: string, endKey: string): string {
  const noun = periodNoun(startKey, endKey);
  return noun === "period" ? "Current cleaning focus" : `This ${noun}'s focus`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "1 Dec 2026" from a calendar key, without any time zone shift. */
export function formatDateKey(key: string): string {
  const [year, month, day] = key.split("-").map(Number);
  return `${day} ${MONTHS[month - 1]} ${year}`;
}

/** "1 Dec – 14 Dec 2026" (the year once when both days share it). */
export function formatDateRange(startKey: string, endKey: string): string {
  const start = formatDateKey(startKey);
  const end = formatDateKey(endKey);
  if (startKey.slice(0, 4) === endKey.slice(0, 4)) return `${start.replace(/ \d{4}$/, "")} – ${end}`;
  return `${start} – ${end}`;
}

/** What the proof on one job says. Photos and a not-possible reason may both be present. */
export type FocusProofFacts = { photoKeys: readonly string[]; notPossibleReason: string | null };

export function proofSatisfied(proof: FocusProofFacts | null | undefined): boolean {
  if (!proof) return false;
  return proof.photoKeys.length > 0 || Boolean(proof.notPossibleReason?.trim());
}

/** One job in a period, as the office's list shows it. */
export type FocusJobOutcome = "PHOTOS" | "NOT_POSSIBLE" | "MISSING" | "NOT_FINISHED";

export const FOCUS_JOB_OUTCOME_LABEL: Record<FocusJobOutcome, string> = {
  PHOTOS: "With proof",
  NOT_POSSIBLE: "Not possible",
  MISSING: "Missing",
  NOT_FINISHED: "Not finished yet",
};

const FINISHED_JOB_STATUSES = new Set(["SUBMITTED", "QA_REVIEW", "COMPLETED", "INVOICED"]);

/** Photos win over "not possible"; a finished job with neither is missing; an open job is not finished yet. */
export function classifyJobOutcome(status: string, proof: FocusProofFacts | null | undefined): FocusJobOutcome {
  if (proof && proof.photoKeys.length > 0) return "PHOTOS";
  if (proof?.notPossibleReason?.trim()) return "NOT_POSSIBLE";
  return FINISHED_JOB_STATUSES.has(status) ? "MISSING" : "NOT_FINISHED";
}

export function isFinishedJobStatus(status: string): boolean {
  return FINISHED_JOB_STATUSES.has(status);
}

/** The proof photo folder for one job: under the job, so the cleaner's own preview route accepts it. */
export function focusPhotoFolder(jobId: string): string {
  return `jobs/${jobId}/cleaning-focus`;
}

export function isFocusPhotoKey(key: string, jobId: string): boolean {
  return key.startsWith(`${focusPhotoFolder(jobId)}/`) && key.length <= 1000 && !key.includes("..");
}

/** What the cleaner's job screen receives (GET /api/cleaner/jobs/[id]/cleaning-focus). */
export type CleanerFocusView =
  | { status: "none" }
  | { status: "unavailable" }
  | {
      status: "active";
      focus: { id: string; title: string; instructions: string; startDate: string; endDate: string; proofRequired: boolean; heading: string };
      seen: boolean;
      proof: { photos: Array<{ key: string; url: string | null }>; notPossibleReason: string | null; updatedAt: string | null };
      /** Submitting waits for proof (required, and the focus applied when the job started). */
      gate: boolean;
    };

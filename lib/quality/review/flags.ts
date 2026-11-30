/**
 * Review flags for one cleaner submission (pilot "Review flags and Needs
 * review list", 2026-11-28). Pure: no database, no React.
 *
 * Automatic checks only flag. They never fail a job, change pay or status,
 * raise a QA issue, or show anything to the cleaner. A fact that is missing is
 * "unknown" with its reason, never "ok".
 *
 * - Time check: the job's time on site (the union of every clock segment of
 *   every cleaner: clock-in to clock-out minus pauses, with no double count
 *   when cleaners overlap) against the expected time. The expected time is the
 *   job's allocated hours (Job.estimatedHours, else the property's hours —
 *   lib/properties/clean-hours.ts), else the settings estimate from bedrooms
 *   and bathrooms; allocated hours are person-hours (pay splits them between
 *   cleaners), so the expected time on site is divided by the number of
 *   cleaners who clocked time. Neither → "expected time unknown", no flag.
 * - Photo burst (only where capture times exist): every photo captured inside
 *   a very short window.
 * - Check-in location: a clock start recorded off site, without a fix, or with
 *   an unreliable fix, with the reason the cleaner gave.
 * - Office override used: the submission was allowed without specific photos.
 * - Photo integrity (source-independent): the same or a near-identical photo
 *   twice in the job, the same file as an earlier clean at the property, a
 *   camera time far outside the job's clock times. Where photos come from
 *   (camera, gallery, another app) is never a flag.
 * - AI criteria: issues found by the AI photo review, where one ran.
 */
import { createHash } from "node:crypto";
import { CLOCK_GRACE_MINUTES, SAME_JOB_NEAR_BITS, hammingDistance } from "@/lib/media/photo-integrity-rules";
import { offSiteReasonLabel } from "@/lib/gps/off-site-reasons";
import { noFixErrorLabel } from "@/lib/gps/start-location";
import { resolvePropertyCleanHours, type PropertyCleanHoursInput } from "@/lib/properties/clean-hours";
import type { ReviewFlagSettings } from "./settings";
import { formatMinutes } from "./model";

export { formatMinutes };

export type ClockSegment = {
  userId: string;
  startedAt: Date;
  stoppedAt: Date | null;
  startVerdict: string | null;
  startReasonCode: string | null;
  startNote: string | null;
};

export type ExpectedSource = "JOB" | "PROPERTY" | "SETTINGS";

export type TimeCheck =
  | { state: "short" | "ok"; onSiteMinutes: number; expectedMinutes: number; cleaners: number; source: ExpectedSource; sharePercent: number }
  | { state: "unknown"; onSiteMinutes: number | null; expectedMinutes: number | null; cleaners: number; source: ExpectedSource | null; reason: string };

export type ReviewFlagKind = "time_short" | "photo_burst" | "location" | "override" | "duplicate_in_job" | "reused_from_earlier_job" | "outside_clock_window" | "ai_criteria" | "focus_not_possible";

export type ReviewFlag = { kind: ReviewFlagKind; label: string; detail: string };
export type ReviewUnknown = { kind: "time" | "photo_time" | "location" | "integrity" | "ai"; detail: string };

export const REVIEW_FLAG_LABEL: Record<ReviewFlagKind, string> = {
  time_short: "Much shorter than expected",
  photo_burst: "Photos taken in a few minutes",
  location: "Check-in location",
  override: "Office override used",
  duplicate_in_job: "Same photo twice",
  reused_from_earlier_job: "Photo from an earlier clean",
  outside_clock_window: "Photo time outside the clock times",
  ai_criteria: "AI criteria",
  focus_not_possible: "Focus proof: not possible",
};

/** Cleaning focus (pilot "Cleaning focus"): the cleaner said the focus was not possible at the property. */
export function focusNotPossibleFlag(proof: { title: string; notPossibleReason: string | null; photoCount: number } | null | undefined): ReviewFlag | null {
  const reason = proof?.notPossibleReason?.trim();
  if (!proof || !reason || proof.photoCount > 0) return null;
  return { kind: "focus_not_possible", label: REVIEW_FLAG_LABEL.focus_not_possible, detail: `"${proof.title}": ${reason.slice(0, 200)}` };
}

const MINUTE = 60_000;


/**
 * Minutes on site for the whole job: the union of every clock segment of
 * every cleaner (overlaps counted once; gaps between segments are pauses and
 * not counted). Null with a reason when it cannot be known.
 */
export function onSiteMinutes(segments: readonly ClockSegment[]): { minutes: number } | { minutes: null; reason: string } {
  if (segments.length === 0) return { minutes: null, reason: "No clock times recorded." };
  if (segments.some((segment) => !segment.stoppedAt)) return { minutes: null, reason: "A clock is still running." };
  const intervals = segments
    .map((segment) => [segment.startedAt.getTime(), segment.stoppedAt!.getTime()] as const)
    .filter(([start, end]) => Number.isFinite(start) && Number.isFinite(end) && end > start)
    .sort((a, b) => a[0] - b[0]);
  let total = 0;
  let currentStart: number | null = null;
  let currentEnd = 0;
  for (const [start, end] of intervals) {
    if (currentStart === null || start > currentEnd) {
      if (currentStart !== null) total += currentEnd - currentStart;
      currentStart = start;
      currentEnd = end;
    } else if (end > currentEnd) {
      currentEnd = end;
    }
  }
  if (currentStart !== null) total += currentEnd - currentStart;
  return { minutes: total / MINUTE };
}

function usable(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** The job's expected person-minutes and where they came from, or null when nobody has said. */
export function expectedPersonMinutes(
  job: { estimatedHours: number | null },
  property: PropertyCleanHoursInput & { bedrooms: number | null; bathrooms: number | null },
  settings: ReviewFlagSettings,
): { minutes: number; source: ExpectedSource } | null {
  const jobHours = usable(job.estimatedHours);
  if (jobHours !== null) return { minutes: jobHours * 60, source: "JOB" };
  const propertyHours = resolvePropertyCleanHours(property);
  if (propertyHours !== null) return { minutes: propertyHours * 60, source: "PROPERTY" };
  const base = settings.estimate.baseMinutes;
  if (base === null || base <= 0) return null;
  const bedrooms = Math.max(0, Number(property.bedrooms ?? 0) || 0);
  const bathrooms = Math.max(0, Number(property.bathrooms ?? 0) || 0);
  const minutes = base + bedrooms * (settings.estimate.perBedroomMinutes ?? 0) + bathrooms * (settings.estimate.perBathroomMinutes ?? 0);
  return minutes > 0 ? { minutes, source: "SETTINGS" } : null;
}

export function timeCheck(
  segments: readonly ClockSegment[],
  expected: { minutes: number; source: ExpectedSource } | null,
  settings: ReviewFlagSettings,
): TimeCheck {
  const cleaners = new Set(segments.map((segment) => segment.userId)).size;
  const onSite = onSiteMinutes(segments);
  if (!expected) {
    return { state: "unknown", onSiteMinutes: onSite.minutes, expectedMinutes: null, cleaners, source: null, reason: "Expected time unknown: no hours on the job or property, and no estimate in settings." };
  }
  const expectedOnSite = expected.minutes / Math.max(1, cleaners);
  if (onSite.minutes === null) {
    return { state: "unknown", onSiteMinutes: null, expectedMinutes: expectedOnSite, cleaners, source: expected.source, reason: onSite.reason };
  }
  const sharePercent = Math.round((onSite.minutes / expectedOnSite) * 100);
  const short = onSite.minutes < (settings.shortSharePercent / 100) * expectedOnSite;
  return { state: short ? "short" : "ok", onSiteMinutes: onSite.minutes, expectedMinutes: expectedOnSite, cleaners, source: expected.source, sharePercent };
}

const SOURCE_WORDS: Record<ExpectedSource, string> = {
  JOB: "the job's hours",
  PROPERTY: "the property's hours",
  SETTINGS: "the bedroom and bathroom estimate",
};

export function timeCheckDetail(check: TimeCheck): string {
  if (check.state === "unknown") return check.reason;
  const split = check.cleaners > 1 ? `, split between ${check.cleaners} cleaners` : "";
  return `On site ${formatMinutes(check.onSiteMinutes)}; expected ${formatMinutes(check.expectedMinutes)} (${SOURCE_WORDS[check.source]}${split}) — ${check.sharePercent}%.`;
}

export type ReviewPhoto = {
  id: string;
  fieldId: string;
  label: string | null;
  contentSha256: string | null;
  perceptualHash: string | null;
  capturedAt: Date | null;
  integrityCheckedAt: Date | null;
  integrityError: string | null;
};

/** Every photo captured inside a very short window (only where capture times exist). */
export function photoBurst(photos: readonly ReviewPhoto[], settings: ReviewFlagSettings): { flag: ReviewFlag | null; unknown: ReviewUnknown | null } {
  if (photos.length < settings.photoBurstMinPhotos) return { flag: null, unknown: null };
  const timed = photos.filter((photo) => photo.capturedAt && Number.isFinite(photo.capturedAt.getTime()));
  if (timed.length < photos.length) {
    return { flag: null, unknown: { kind: "photo_time", detail: `${photos.length - timed.length} of ${photos.length} photos have no capture time, so the photo window was not checked.` } };
  }
  const times = timed.map((photo) => photo.capturedAt!.getTime());
  const span = (Math.max(...times) - Math.min(...times)) / MINUTE;
  if (span >= settings.photoBurstMinutes) return { flag: null, unknown: null };
  return {
    flag: { kind: "photo_burst", label: REVIEW_FLAG_LABEL.photo_burst, detail: `All ${photos.length} photos were taken within ${Math.max(1, Math.ceil(span))} min (flagged under ${settings.photoBurstMinutes} min for ${settings.photoBurstMinPhotos}+ photos).` },
    unknown: null,
  };
}

function capitalise(text: string): string {
  return text ? text[0].toUpperCase() + text.slice(1) : text;
}

const LOCATION_WORDS: Record<string, string> = {
  OFF_SITE: "Started away from the property",
  NO_FIX: "Started without a location fix",
  UNRELIABLE: "Started with an unreliable location fix",
};

/** Clock starts with a location reason, per cleaner. Starts recorded before locations were kept are unknown. */
export function locationFlags(segments: readonly ClockSegment[], names: ReadonlyMap<string, string>): { flags: ReviewFlag[]; unknown: ReviewUnknown | null } {
  const flags: ReviewFlag[] = [];
  let notRecorded = 0;
  for (const segment of segments) {
    if (!segment.startVerdict) {
      notRecorded += 1;
      continue;
    }
    const words = LOCATION_WORDS[segment.startVerdict];
    if (!words) continue;
    const reason = segment.startVerdict === "NO_FIX" ? capitalise(noFixErrorLabel(segment.startReasonCode)) : offSiteReasonLabel(segment.startReasonCode);
    const note = segment.startNote?.trim();
    const who = names.get(segment.userId) ?? "A cleaner";
    flags.push({ kind: "location", label: REVIEW_FLAG_LABEL.location, detail: `${who}: ${words}.${reason ? ` Reason: ${reason}.` : ""}${note ? ` "${note.slice(0, 160)}"` : ""}` });
  }
  return { flags, unknown: notRecorded > 0 ? { kind: "location", detail: `Location not recorded for ${notRecorded} clock start${notRecorded === 1 ? "" : "s"}.` } : null };
}

/** The office allowed this submission without specific photos (`__evidenceOverrides`, server-written at submit). */
export function overrideFlag(data: unknown): ReviewFlag | null {
  const raw = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>).__evidenceOverrides : null;
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const fields = new Set<string>();
  const reasons: string[] = [];
  for (const entry of raw) {
    const record = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
    if (Array.isArray(record.fieldIds)) for (const id of record.fieldIds) if (typeof id === "string") fields.add(id);
    if (typeof record.reason === "string" && record.reason.trim()) reasons.push(record.reason.trim().slice(0, 160));
  }
  return { kind: "override", label: REVIEW_FLAG_LABEL.override, detail: `Submitted without ${fields.size || "some"} photo${fields.size === 1 ? "" : "s"} the office allowed.${reasons.length ? ` Reason: ${reasons[0]}` : ""}` };
}

/** Source-independent photo integrity. `reusedSha` = files also submitted for an earlier clean at this property. */
export function integrityFlags(
  photos: readonly ReviewPhoto[],
  reusedSha: ReadonlySet<string>,
  segments: readonly ClockSegment[],
): { flags: ReviewFlag[]; unknown: ReviewUnknown | null } {
  const flags: ReviewFlag[] = [];
  const label = (photo: ReviewPhoto) => photo.label ?? photo.fieldId.replace(/_/g, " ");
  const hashed = photos.filter((photo) => photo.contentSha256 && photo.perceptualHash && !photo.integrityError);
  for (let i = 0; i < hashed.length; i++) {
    for (let j = i + 1; j < hashed.length; j++) {
      const a = hashed[i];
      const b = hashed[j];
      if (a.contentSha256 === b.contentSha256 || hammingDistance(a.perceptualHash!, b.perceptualHash!) <= SAME_JOB_NEAR_BITS) {
        flags.push({ kind: "duplicate_in_job", label: REVIEW_FLAG_LABEL.duplicate_in_job, detail: `"${label(b)}" looks the same as "${label(a)}".` });
      }
    }
  }
  for (const photo of hashed) {
    if (reusedSha.has(photo.contentSha256!)) {
      flags.push({ kind: "reused_from_earlier_job", label: REVIEW_FLAG_LABEL.reused_from_earlier_job, detail: `"${label(photo)}" is the same file as a photo from an earlier clean here.` });
    }
  }
  const stopped = segments.filter((segment) => segment.stoppedAt);
  if (segments.length > 0 && stopped.length === segments.length) {
    const start = Math.min(...segments.map((segment) => segment.startedAt.getTime()));
    const end = Math.max(...stopped.map((segment) => segment.stoppedAt!.getTime()));
    const grace = CLOCK_GRACE_MINUTES * MINUTE;
    for (const photo of photos) {
      if (!photo.capturedAt || photo.integrityError) continue;
      const at = photo.capturedAt.getTime();
      if (at < start - grace || at > end + grace) {
        flags.push({ kind: "outside_clock_window", label: REVIEW_FLAG_LABEL.outside_clock_window, detail: `"${label(photo)}" was taken more than ${CLOCK_GRACE_MINUTES} min outside the job's clock times.` });
      }
    }
  }
  const notChecked = photos.filter((photo) => !photo.integrityCheckedAt).length;
  const failed = photos.filter((photo) => photo.integrityCheckedAt && photo.integrityError).length;
  const parts = [notChecked ? `${notChecked} not checked yet` : "", failed ? `${failed} could not be checked` : ""].filter(Boolean);
  return { flags, unknown: parts.length ? { kind: "integrity", detail: `Photo checks: ${parts.join(", ")}.` } : null };
}

export type AiReviewFacts = { status: string; result: unknown } | null;

/** Issues the AI photo review found, where it ran. No review is not a pass. */
export function aiCriteria(review: AiReviewFacts): { flag: ReviewFlag | null; unknown: ReviewUnknown | null } {
  if (!review) return { flag: null, unknown: null };
  if (review.status === "FAILED") return { flag: null, unknown: { kind: "ai", detail: "The AI photo review could not run." } };
  if (review.status !== "READY") return { flag: null, unknown: { kind: "ai", detail: "The AI photo review has not finished." } };
  const observations = review.result && typeof review.result === "object" ? (review.result as { observations?: unknown }).observations : null;
  if (!Array.isArray(observations)) return { flag: null, unknown: { kind: "ai", detail: "The AI photo review result could not be read." } };
  const issues = observations.filter((item) => item && typeof item === "object" && ((item as { assessment?: unknown }).assessment === "issue" || (item as { outcome?: unknown }).outcome === "issue"));
  if (issues.length === 0) return { flag: null, unknown: null };
  return { flag: { kind: "ai_criteria", label: REVIEW_FLAG_LABEL.ai_criteria, detail: `The AI photo review found an issue on ${issues.length} photo${issues.length === 1 ? "" : "s"}.` }, unknown: null };
}

/**
 * The random sample of unflagged submissions: stable per submission (a hash
 * of its id), so reloading never reshuffles it. 0 = no sample.
 */
export function inReviewSample(submissionId: string, oneIn: number): boolean {
  if (!Number.isInteger(oneIn) || oneIn <= 0) return false;
  if (oneIn === 1) return true;
  const digest = createHash("sha256").update(`needs-review-sample:v1:${submissionId}`).digest();
  return digest.readUInt32BE(0) % oneIn === 0;
}

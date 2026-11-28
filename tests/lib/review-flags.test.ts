import { describe, expect, it } from "vitest";
import {
  aiCriteria,
  expectedPersonMinutes,
  inReviewSample,
  integrityFlags,
  locationFlags,
  onSiteMinutes,
  overrideFlag,
  photoBurst,
  timeCheck,
  timeCheckDetail,
  type ClockSegment,
  type ReviewPhoto,
} from "@/lib/quality/review/flags";
import { DEFAULT_REVIEW_FLAG_SETTINGS, parseReviewFlagSettings, type ReviewFlagSettings } from "@/lib/quality/review/settings";
import { parseReviewFilters, ReviewQueryError } from "@/lib/quality/review/model";
import { PILOTS } from "@/lib/pilots/registry";
import { canUseOpsPath, allOpsLevels } from "@/lib/rbac/ops-catalog";

const at = (hh: number, mm = 0) => new Date(Date.UTC(2026, 10, 27, hh, mm));
const seg = (userId: string, from: Date, to: Date | null, extra: Partial<ClockSegment> = {}): ClockSegment => ({ userId, startedAt: from, stoppedAt: to, startVerdict: "ON_SITE", startReasonCode: null, startNote: null, ...extra });
const S = DEFAULT_REVIEW_FLAG_SETTINGS;
const property = { bedrooms: 2, bathrooms: 1, assignedCleaningHours: null, cleaningDurationMinutes: null, accessInfo: null };
const photo = (id: string, extra: Partial<ReviewPhoto> = {}): ReviewPhoto => ({ id, fieldId: `f_${id}`, label: `Photo ${id}`, contentSha256: `sha-${id}`, perceptualHash: "0000000000000000".replace(/0/g, () => id.slice(-1).replace(/[^0-9a-f]/, "f")), capturedAt: null, integrityCheckedAt: at(9), integrityError: null, ...extra });

describe("time on site", () => {
  it("pauses are not counted and overlapping cleaners are counted once", () => {
    // Cleaner A 10:00–11:00, paused, 11:30–12:00; cleaner B 10:30–11:15 overlaps A.
    const segments = [seg("a", at(10), at(11)), seg("a", at(11, 30), at(12)), seg("b", at(10, 30), at(11, 15))];
    expect(onSiteMinutes(segments)).toEqual({ minutes: 105 });
  });

  it("no clock times or a running clock is unknown, never zero", () => {
    expect(onSiteMinutes([])).toMatchObject({ minutes: null });
    expect(onSiteMinutes([seg("a", at(10), null)])).toMatchObject({ minutes: null, reason: "A clock is still running." });
  });
});

describe("expected time and the flag", () => {
  it("job hours first, then the property's, then the settings estimate; none → unknown and no flag", () => {
    expect(expectedPersonMinutes({ estimatedHours: 3 }, { ...property, assignedCleaningHours: 2 }, S)).toEqual({ minutes: 180, source: "JOB" });
    expect(expectedPersonMinutes({ estimatedHours: null }, { ...property, assignedCleaningHours: 2 }, S)).toEqual({ minutes: 120, source: "PROPERTY" });
    expect(expectedPersonMinutes({ estimatedHours: null }, property, S)).toBeNull();
    const withEstimate: ReviewFlagSettings = { ...S, estimate: { baseMinutes: 60, perBedroomMinutes: 30, perBathroomMinutes: 20 } };
    expect(expectedPersonMinutes({ estimatedHours: 0 }, property, withEstimate)).toEqual({ minutes: 140, source: "SETTINGS" });
    const check = timeCheck([seg("a", at(10), at(10, 10))], null, S);
    expect(check.state).toBe("unknown");
    expect(timeCheckDetail(check)).toContain("Expected time unknown");
  });

  it("flags under the share with both numbers; the expected time is split between the cleaners who clocked", () => {
    const short = timeCheck([seg("a", at(10), at(10, 50))], { minutes: 120, source: "JOB" }, S);
    expect(short).toMatchObject({ state: "short", onSiteMinutes: 50, expectedMinutes: 120, sharePercent: 42 });
    expect(timeCheckDetail(short)).toBe("On site 50 min; expected 2 h 00 min (the job's hours) — 42%.");
    // Two cleaners together for 70 minutes against 4 person-hours: 2 h each on site → 58%, not flagged.
    const pair = timeCheck([seg("a", at(10), at(11, 10)), seg("b", at(10), at(11, 10))], { minutes: 240, source: "JOB" }, S);
    expect(pair).toMatchObject({ state: "ok", onSiteMinutes: 70, expectedMinutes: 120, cleaners: 2 });
    expect(timeCheck([seg("a", at(10), at(11, 10))], { minutes: 120, source: "JOB" }, { ...S, shortSharePercent: 60 }).state).toBe("short");
  });
});

describe("photos", () => {
  it("burst only where every photo has a capture time and there are enough of them", () => {
    const quick = Array.from({ length: 10 }, (_, index) => photo(`p${index}`, { capturedAt: at(10, index % 4) }));
    expect(photoBurst(quick, S).flag?.kind).toBe("photo_burst");
    expect(photoBurst(quick.slice(0, 9), S)).toEqual({ flag: null, unknown: null });
    const oneMissing = quick.map((item, index) => (index === 0 ? { ...item, capturedAt: null } : item));
    expect(photoBurst(oneMissing, S)).toMatchObject({ flag: null, unknown: { kind: "photo_time" } });
    const spread = quick.map((item, index) => ({ ...item, capturedAt: at(10, index * 3) }));
    expect(photoBurst(spread, S).flag).toBeNull();
  });

  it("integrity is source-independent: duplicates, a file from an earlier clean, a time far outside the clock; unchecked photos are unknown", () => {
    const photos = [
      photo("1", { contentSha256: "same", perceptualHash: "aaaaaaaaaaaaaaaa", capturedAt: at(10, 5) }),
      photo("2", { contentSha256: "same", perceptualHash: "aaaaaaaaaaaaaaaa", capturedAt: at(10, 6) }),
      photo("3", { contentSha256: "old", perceptualHash: "1234123412341234", capturedAt: at(7) }),
      photo("4", { integrityCheckedAt: null, contentSha256: null, perceptualHash: null }),
    ];
    const result = integrityFlags(photos, new Set(["old"]), [seg("a", at(10), at(11))]);
    expect(result.flags.map((flag) => flag.kind).sort()).toEqual(["duplicate_in_job", "outside_clock_window", "reused_from_earlier_job"]);
    expect(result.unknown?.detail).toContain("1 not checked yet");
  });
});

describe("other signals", () => {
  it("location reasons are flagged with the reason; starts with no recorded location are unknown", () => {
    const result = locationFlags([seg("a", at(10), at(11), { startVerdict: "NO_FIX", startReasonCode: "PERMISSION_DENIED", startNote: "phone off" }), seg("b", at(10), at(11), { startVerdict: null })], new Map([["a", "Ana"]]));
    expect(result.flags).toHaveLength(1);
    expect(result.flags[0].detail).toBe('Ana: Started without a location fix. Reason: Location is turned off for the app on the phone. "phone off"');
    expect(result.unknown?.detail).toBe("Location not recorded for 1 clock start.");
  });

  it("office override used", () => {
    expect(overrideFlag({ __evidenceOverrides: [{ fieldIds: ["a", "b"], reason: "Camera broken" }] })?.detail).toContain("without 2 photos");
    expect(overrideFlag({})).toBeNull();
  });

  it("AI: issues flag; not finished or failed is unknown; no review is neither", () => {
    expect(aiCriteria(null)).toEqual({ flag: null, unknown: null });
    expect(aiCriteria({ status: "PENDING", result: null }).unknown?.kind).toBe("ai");
    expect(aiCriteria({ status: "FAILED", result: null }).unknown?.detail).toContain("could not run");
    expect(aiCriteria({ status: "READY", result: { observations: [{ assessment: "issue" }, { assessment: "pass" }] } }).flag?.detail).toContain("1 photo");
  });

  it("the sample is stable per submission and close to 1 in N", () => {
    const ids = Array.from({ length: 2000 }, (_, index) => `sub-${index}`);
    const first = ids.filter((id) => inReviewSample(id, 5));
    expect(ids.filter((id) => inReviewSample(id, 5))).toEqual(first);
    expect(first.length).toBeGreaterThan(330);
    expect(first.length).toBeLessThan(470);
    expect(inReviewSample("sub-1", 0)).toBe(false);
  });
});

describe("settings, filters, pilot and pack", () => {
  it("unset settings are the defaults; unreadable ones are said", () => {
    expect(parseReviewFlagSettings(null)).toMatchObject({ readable: true, settings: S });
    expect(parseReviewFlagSettings({ settings: { shortSharePercent: 5 } }).readable).toBe(false);
    expect(S.estimate.baseMinutes).toBeNull();
  });

  it("the API refuses unknown filter values; the browser drops them", () => {
    expect(() => parseReviewFilters(new URLSearchParams("reviewStatus=maybe"), true)).toThrow(ReviewQueryError);
    expect(parseReviewFilters(new URLSearchParams("reviewStatus=maybe"), false).status).toBe("open");
  });

  it("the pilot is built and the routes sit in the Quality and Quality settings packs", () => {
    expect(PILOTS.find((pilot) => pilot.key === "review-flags")?.built).toBe(true);
    const noQuality = { ...allOpsLevels("manage"), quality: "off" as const };
    expect(canUseOpsPath(noQuality, "/api/admin/quality/needs-review")).toBe(false);
    expect(canUseOpsPath({ ...allOpsLevels("manage"), quality: "read" as const }, "/api/admin/quality/needs-review")).toBe(true);
    expect(canUseOpsPath({ ...allOpsLevels("manage"), quality: "read" as const }, "/api/admin/quality/needs-review", "POST")).toBe(false);
    expect(canUseOpsPath({ ...allOpsLevels("manage"), "quality-settings": "off" as const }, "/api/admin/settings/review-flags")).toBe(false);
  });
});

// @vitest-environment node
/**
 * Auto clock-out at a multiple of the assigned hours (owner request
 * 2026-12-23): "I don't want auto clockouts after the assigned duration of a
 * clean; it should be after 4x or a somewhat unusual duration". The new rule
 * starts off (0), so nothing changes until the owner publishes it.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: {} }));

import { DEFAULT_SETTINGS, getTransactionAppSettings, type AppSettings } from "@/lib/settings";
import { buildClockReview, resolveClockRuleForLog } from "@/lib/time/clock-rules";
import { formatRuleValue, RULES, ruleSentence } from "@/lib/scheduling-rules/registry";
import { backupChecksum, BACKUP_FORMAT, readSchedulingRulesBackup } from "@/lib/scheduling-rules/backup";
import { checksumOf, format1ChecksumOf, originalValuesFromSettings } from "@/lib/scheduling-rules/store";
import { canonicalFormat1RuleValues, canonicalRuleValues, validateFormat1RuleValues } from "@/lib/scheduling-rules/values";

const startedAt = new Date("2026-10-02T23:00:00Z"); // 09:00 Sydney (standard time until 4 October)
const job = { scheduledDate: new Date("2026-10-03T00:00:00Z"), dueTime: "12:00", endTime: null, estimatedHours: 2 };

function settingsWith(autoClockOut: Partial<AppSettings["autoClockOut"]>): AppSettings {
  return { ...DEFAULT_SETTINGS, autoClockOut: { ...DEFAULT_SETTINGS.autoClockOut, ...autoClockOut } };
}

describe("clock cutoff with the multiple off (today's rules)", () => {
  it("still stops at the due time plus grace", () => {
    const rule = resolveClockRuleForLog({ job, startedAt, settings: DEFAULT_SETTINGS });
    expect(rule.source).toBe("DUE_TIME");
    expect(rule.allowedDurationMinutes).toBe(210); // 09:00 → 12:00 + 30 min
  });

  it("still stops at the estimate when that switch is on", () => {
    const rule = resolveClockRuleForLog({ job: { ...job, dueTime: null }, startedAt, settings: settingsWith({ stopAtEstimatedDuration: true }) });
    expect(rule.source).toBe("ESTIMATED_HOURS");
    expect(rule.allowedDurationMinutes).toBe(120);
  });
});

describe("clock cutoff at four times the assigned hours", () => {
  const four = settingsWith({ assignedHoursMultiple: 4 });

  it("stops a job with assigned hours only at four times them, not at its due time", () => {
    const rule = resolveClockRuleForLog({ job, startedAt, settings: four });
    expect(rule.source).toBe("ASSIGNED_MULTIPLE");
    expect(rule.allowedDurationMinutes).toBe(8 * 60);
  });

  it("is not cut short by the estimate switch or the maximum job length", () => {
    const long = { ...job, estimatedHours: 5 };
    const rule = resolveClockRuleForLog({ job: long, startedAt, settings: settingsWith({ assignedHoursMultiple: 4, stopAtEstimatedDuration: true, maxJobLengthHours: 8 }) });
    expect(rule.source).toBe("ASSIGNED_MULTIPLE");
    expect(rule.allowedDurationMinutes).toBe(20 * 60);
  });

  it("counts earlier clock segments", () => {
    const rule = resolveClockRuleForLog({ job, startedAt, settings: four, completedDurationMinutes: 90 });
    expect(rule.allowedDurationMinutes).toBe(8 * 60 - 90);
  });

  it("stops at once when earlier segments already passed the limit", () => {
    const rule = resolveClockRuleForLog({ job, startedAt, settings: four, completedDurationMinutes: 9 * 60 });
    expect(rule.cutoffAt?.getTime()).toBe(startedAt.getTime());
    expect(rule.allowedDurationMinutes).toBe(0);
  });

  it("leaves a job with no assigned hours on today's rules", () => {
    const noHours = resolveClockRuleForLog({ job: { ...job, estimatedHours: null }, startedAt, settings: four });
    expect(noHours.source).toBe("DUE_TIME");
    const noDue = resolveClockRuleForLog({ job: { ...job, estimatedHours: 0, dueTime: null }, startedAt, settings: four });
    expect(noDue.source).toBe("MAX_JOB_LENGTH");
  });

  it("the submit review keeps a clean that ran past its due time, and caps one past four times", () => {
    const sixHoursLater = new Date(startedAt.getTime() + 6 * 3600_000);
    const withinLimit = buildClockReview({ job, startedAt, completedDurationMinutes: 0, settings: four, now: sixHoursLater });
    expect(withinLimit.exceedsAllowedDuration).toBe(false);
    expect(withinLimit.cappedRunningDurationMinutes).toBe(360);
    const tenHoursLater = new Date(startedAt.getTime() + 10 * 3600_000);
    const pastLimit = buildClockReview({ job, startedAt, completedDurationMinutes: 0, settings: four, now: tenHoursLater });
    expect(pastLimit.exceedsAllowedDuration).toBe(true);
    expect(pastLimit.cappedRunningDurationMinutes).toBe(480);
  });
});

describe("submitting a job that was paused and resumed", () => {
  const four = settingsWith({ assignedHoursMultiple: 4 });

  it("counts earlier segments on submit, as the sweep does", () => {
    // 2 assigned hours × 4 = 480 minutes; 300 already worked before this segment.
    const later = new Date(startedAt.getTime() + 4 * 3600_000);
    const review = buildClockReview({ job, startedAt, completedDurationMinutes: 300, settings: four, now: later });
    const sweep = resolveClockRuleForLog({ job, startedAt, settings: four, completedDurationMinutes: 300 });
    expect(review.allowedDurationMinutes).toBe(180);
    expect(review.allowedDurationMinutes).toBe(sweep.allowedDurationMinutes);
    expect(review.cutoffAt?.getTime()).toBe(sweep.cutoffAt?.getTime());
    expect(review.exceedsAllowedDuration).toBe(true);
    expect(review.cappedRunningDurationMinutes).toBe(180);
    expect(review.cappedTotalDurationMinutes).toBe(480);
  });

  it("keeps the earlier submit behaviour when the rule is off", () => {
    const tenHoursLater = new Date(startedAt.getTime() + 10 * 3600_000);
    const off = settingsWith({ assignedHoursMultiple: 0 });
    const job8 = { ...job, dueTime: null };
    const review = buildClockReview({ job: job8, startedAt, completedDurationMinutes: 300, settings: off, now: tenHoursLater });
    // The 8-hour maximum is still measured from this segment alone on submit (unchanged).
    expect(review.source).toBe("MAX_JOB_LENGTH");
    expect(review.allowedDurationMinutes).toBe(8 * 60);
  });

  it("keeps the earlier submit behaviour for a job with no assigned hours", () => {
    const later = new Date(startedAt.getTime() + 10 * 3600_000);
    const review = buildClockReview({ job: { ...job, estimatedHours: null, dueTime: null }, startedAt, completedDurationMinutes: 300, settings: four, now: later });
    expect(review.source).toBe("MAX_JOB_LENGTH");
    expect(review.allowedDurationMinutes).toBe(8 * 60);
  });
});

describe("the stored setting", () => {
  const stored = (autoClockOut: unknown) =>
    getTransactionAppSettings({ appSetting: { findUnique: async () => ({ value: { autoClockOut } }) } } as never);

  it("starts off and is clamped to whole numbers from 0 to 10", async () => {
    expect(DEFAULT_SETTINGS.autoClockOut.assignedHoursMultiple).toBe(0);
    expect((await stored({ ...DEFAULT_SETTINGS.autoClockOut, assignedHoursMultiple: 4 })).autoClockOut.assignedHoursMultiple).toBe(4);
    expect((await stored({ ...DEFAULT_SETTINGS.autoClockOut, assignedHoursMultiple: 99 })).autoClockOut.assignedHoursMultiple).toBe(10);
    expect((await stored({ ...DEFAULT_SETTINGS.autoClockOut, assignedHoursMultiple: 3.6 })).autoClockOut.assignedHoursMultiple).toBe(4);
    // A settings row saved before the field existed reads as off.
    expect((await stored({ enabled: true, graceMinutes: 30 })).autoClockOut.assignedHoursMultiple).toBe(0);
  });
});

describe("the rule in Settings › Scheduling rules", () => {
  const rule = RULES.find((entry) => entry.id === "jobs.clock-assigned-multiple")!;

  it("reads Off at 0 and names the multiple otherwise", () => {
    expect(formatRuleValue("jobs.autoClockOutAssignedMultiple", 0)).toBe("Off");
    expect(formatRuleValue("jobs.autoClockOutAssignedMultiple", 4)).toBe("4× the assigned hours");
    const values = originalValuesFromSettings(DEFAULT_SETTINGS).values;
    expect(ruleSentence(rule, values)).toMatch(/^Off:/);
    expect(ruleSentence(rule, { ...values, "jobs.autoClockOutAssignedMultiple": 4 })).toMatch(/^A job with assigned hours stops only at 4× the assigned hours/);
  });
});

describe("a backup downloaded before 2026-12-23 (rules format 1)", () => {
  const values = originalValuesFromSettings(DEFAULT_SETTINGS).values;
  const entry = (formatValues: Record<string, unknown>, checksum: string) => ({
    version: 1, kind: "ORIGINAL", effectiveFrom: "2000-01-01", appliesToExisting: false, reason: "Original",
    restoredFromVersion: null, createdAt: "2026-11-14T00:00:00.000Z", checksum, values: formatValues,
  });
  function backup(schemaVersion: number, formatValues: Record<string, unknown>, checksum: string) {
    const body = {
      format: BACKUP_FORMAT, schemaVersion, exportedAt: "2026-12-01T00:00:00.000Z", liveVersion: 1,
      live: entry(formatValues, checksum), versions: [entry(formatValues, checksum)], extras: null,
    };
    return JSON.stringify({ ...body, checksum: backupChecksum(body as never) });
  }

  it("is read with the clock multiple off", () => {
    const read = readSchedulingRulesBackup(backup(1, canonicalFormat1RuleValues(values), format1ChecksumOf(values)));
    expect(read.ok).toBe(true);
    if (read.ok) expect(read.backup.values).toEqual({ ...values, "jobs.autoClockOutAssignedMultiple": 0 });
  });

  it("a format-2 backup carries the multiple", () => {
    const four = { ...values, "jobs.autoClockOutAssignedMultiple": 4 };
    const read = readSchedulingRulesBackup(backup(2, canonicalRuleValues(four), checksumOf(four)));
    expect(read.ok).toBe(true);
    if (read.ok) expect(read.backup.values["jobs.autoClockOutAssignedMultiple"]).toBe(4);
  });

  it("a format-1 file with a format-2 key is refused", () => {
    expect(validateFormat1RuleValues({ ...canonicalFormat1RuleValues(values), "jobs.autoClockOutAssignedMultiple": 4 }).ok).toBe(false);
    const read = readSchedulingRulesBackup(backup(1, { ...canonicalFormat1RuleValues(values), "jobs.autoClockOutAssignedMultiple": 4 }, format1ChecksumOf(values)));
    expect(read.ok).toBe(false);
  });

  it("an unknown format is refused", () => {
    const read = readSchedulingRulesBackup(backup(3, canonicalRuleValues(values), checksumOf(values)));
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.problems[0]).toMatch(/formats 1 and 2/);
  });
});

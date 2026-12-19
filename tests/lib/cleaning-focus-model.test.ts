// @vitest-environment node
/**
 * Cleaning focus rules (pilot "Cleaning focus", 2026-11-30): calendar days
 * unshifted, two weeks by default and one week in one tap, at most one focus
 * per job date and property, ended early → applies up to the day before,
 * unknown never counted as done, and the "Needs review" flag.
 */
import { describe, expect, it } from "vitest";
import {
  classifyJobOutcome,
  defaultEndKey,
  effectiveLastDay,
  findOverlap,
  focusCoversDate,
  focusCoversJobType,
  focusCoversProperty,
  focusForJob,
  focusHeading,
  focusInput,
  formatDateRange,
  isFocusPhotoKey,
  proofSatisfied,
  type FocusWindow,
} from "@/lib/cleaning-focus/model";
import { focusNotPossibleFlag } from "@/lib/quality/review/flags";
import { PILOTS, parsePilotState, pilotApplies } from "@/lib/pilots/registry";

const window = (patch: Partial<FocusWindow> = {}): FocusWindow => ({
  id: "f1",
  startDate: "2026-12-01",
  endDate: "2026-12-14",
  endedOn: null,
  allProperties: true,
  propertyIds: [],
  jobTypes: ["AIRBNB_TURNOVER"],
  ...patch,
});
const T = ["AIRBNB_TURNOVER"];

describe("dates", () => {
  it("defaults the end to 14 days in all, 7 in one tap, across month ends", () => {
    expect(defaultEndKey("2026-12-01")).toBe("2026-12-14");
    expect(defaultEndKey("2026-12-01", 7)).toBe("2026-12-07");
    expect(defaultEndKey("2026-12-25")).toBe("2027-01-07");
  });

  it("covers its days inclusively and stops the day it was ended", () => {
    expect(focusCoversDate(window(), "2026-12-01")).toBe(true);
    expect(focusCoversDate(window(), "2026-12-14")).toBe(true);
    expect(focusCoversDate(window(), "2026-12-15")).toBe(false);
    const ended = window({ endedOn: "2026-12-05" });
    expect(effectiveLastDay(ended)).toBe("2026-12-04");
    expect(focusCoversDate(ended, "2026-12-04")).toBe(true);
    expect(focusCoversDate(ended, "2026-12-05")).toBe(false);
    expect(effectiveLastDay(window({ endedOn: "2026-11-30" }))).toBeNull();
  });

  it("names the card by its length and formats days without shifting them", () => {
    expect(focusHeading("2026-12-01", "2026-12-07")).toBe("This week's focus");
    expect(focusHeading("2026-12-01", "2026-12-14")).toBe("This fortnight's focus");
    expect(focusHeading("2026-12-01", "2026-12-21")).toBe("Current cleaning focus");
    expect(formatDateRange("2026-12-01", "2026-12-14")).toBe("1 Dec – 14 Dec 2026");
    expect(formatDateRange("2026-12-25", "2027-01-07")).toBe("25 Dec 2026 – 7 Jan 2027");
  });
});

describe("one focus per job date and property", () => {
  it("refuses a second all-properties focus on a shared day, allows the next day", () => {
    const saved = [window()];
    expect(findOverlap({ startDate: "2026-12-14", endDate: "2026-12-20", endedOn: null, allProperties: true, propertyIds: [], jobTypes: T }, saved)?.id).toBe("f1");
    expect(findOverlap({ startDate: "2026-12-15", endDate: "2026-12-28", endedOn: null, allProperties: true, propertyIds: [], jobTypes: T }, saved)).toBeNull();
  });

  it("selected properties clash only when they share a property (or one side is all properties)", () => {
    const saved = [window({ allProperties: false, propertyIds: ["p1", "p2"] })];
    expect(findOverlap({ startDate: "2026-12-03", endDate: "2026-12-09", endedOn: null, allProperties: false, propertyIds: ["p3"], jobTypes: T }, saved)).toBeNull();
    expect(findOverlap({ startDate: "2026-12-03", endDate: "2026-12-09", endedOn: null, allProperties: false, propertyIds: ["p2"], jobTypes: T }, saved)?.id).toBe("f1");
    expect(findOverlap({ startDate: "2026-12-03", endDate: "2026-12-09", endedOn: null, allProperties: true, propertyIds: [], jobTypes: T }, saved)?.id).toBe("f1");
  });

  it("an edit does not clash with itself; an ended focus frees the days from the day it ended", () => {
    expect(findOverlap({ id: "f1", startDate: "2026-12-01", endDate: "2026-12-07", endedOn: null, allProperties: true, propertyIds: [], jobTypes: T }, [window()])).toBeNull();
    const ended = [window({ endedOn: "2026-12-05" })];
    expect(findOverlap({ startDate: "2026-12-05", endDate: "2026-12-18", endedOn: null, allProperties: true, propertyIds: [], jobTypes: T }, ended)).toBeNull();
    expect(findOverlap({ startDate: "2026-12-04", endDate: "2026-12-18", endedOn: null, allProperties: true, propertyIds: [], jobTypes: T }, ended)?.id).toBe("f1");
  });

  it("picks the focus for a job by day and property", () => {
    const focuses = [window({ id: "a", allProperties: false, propertyIds: ["p1"] }), window({ id: "b", startDate: "2026-12-15", endDate: "2026-12-28" })];
    expect(focusForJob(focuses, { dateKey: "2026-12-02", propertyId: "p1", jobType: "AIRBNB_TURNOVER" })?.id).toBe("a");
    expect(focusForJob(focuses, { dateKey: "2026-12-02", propertyId: "p9", jobType: "AIRBNB_TURNOVER" })).toBeNull();
    expect(focusForJob(focuses, { dateKey: "2026-12-20", propertyId: "p9", jobType: "AIRBNB_TURNOVER" })?.id).toBe("b");
    expect(focusCoversProperty({ allProperties: false, propertyIds: ["p1"] }, null)).toBe(false);
  });

  it("applies only to the job types it lists: a general clean or end of lease gets no turnover focus", () => {
    const focuses = [window({ id: "a" })];
    expect(focusForJob(focuses, { dateKey: "2026-12-02", propertyId: "p1", jobType: "GENERAL_CLEAN" })).toBeNull();
    expect(focusForJob(focuses, { dateKey: "2026-12-02", propertyId: "p1", jobType: "END_OF_LEASE" })).toBeNull();
    expect(focusForJob(focuses, { dateKey: "2026-12-02", propertyId: "p1", jobType: null })).toBeNull();
    expect(focusCoversJobType(window({ jobTypes: ["AIRBNB_TURNOVER", "COMMERCIAL_RECURRING"] }), "COMMERCIAL_RECURRING")).toBe(true);
  });

  it("lets two focuses share days when their job types differ, but not when one type is shared", () => {
    const saved = [window()];
    expect(findOverlap({ startDate: "2026-12-03", endDate: "2026-12-09", endedOn: null, allProperties: true, propertyIds: [], jobTypes: ["COMMERCIAL_RECURRING"] }, saved)).toBeNull();
    expect(findOverlap({ startDate: "2026-12-03", endDate: "2026-12-09", endedOn: null, allProperties: true, propertyIds: [], jobTypes: ["COMMERCIAL_RECURRING", "AIRBNB_TURNOVER"] }, saved)?.id).toBe("f1");
  });

  it("lets separate focuses run on the same days at different properties", () => {
    const saved = [window({ allProperties: false, propertyIds: ["p1"] })];
    expect(findOverlap({ startDate: "2026-12-01", endDate: "2026-12-14", endedOn: null, allProperties: false, propertyIds: ["p2"], jobTypes: T }, saved)).toBeNull();
  });
});

describe("input", () => {
  const valid = { title: "Inside wardrobes", instructions: "Vacuum the floor and shelves, wipe the rail.", startDate: "2026-12-01", endDate: "2026-12-14" };

  it("defaults to proof required, all properties for the API and Airbnb turnovers only", () => {
    expect(focusInput.parse(valid)).toMatchObject({ proofRequired: true, allProperties: true, propertyIds: [], jobTypes: ["AIRBNB_TURNOVER"] });
  });

  it("refuses an empty or unknown job type list", () => {
    expect(focusInput.safeParse({ ...valid, jobTypes: [] }).success).toBe(false);
    expect(focusInput.safeParse({ ...valid, jobTypes: ["HOUSE_SITTING"] }).success).toBe(false);
  });

  it("refuses an end before the start, more than 28 days, a non-date and no chosen property", () => {
    expect(focusInput.safeParse({ ...valid, endDate: "2026-11-30" }).success).toBe(false);
    expect(focusInput.safeParse({ ...valid, endDate: "2026-12-29" }).success).toBe(false);
    expect(focusInput.safeParse({ ...valid, startDate: "2026-02-30" }).success).toBe(false);
    expect(focusInput.safeParse({ ...valid, allProperties: false, propertyIds: [] }).success).toBe(false);
    expect(focusInput.safeParse({ ...valid, title: " " }).success).toBe(false);
  });
});

describe("proof", () => {
  it("a photo or a not-possible reason satisfies it; nothing or a blank reason does not", () => {
    expect(proofSatisfied({ photoKeys: ["k"], notPossibleReason: null })).toBe(true);
    expect(proofSatisfied({ photoKeys: [], notPossibleReason: "No wardrobes" })).toBe(true);
    expect(proofSatisfied({ photoKeys: [], notPossibleReason: "  " })).toBe(false);
    expect(proofSatisfied(null)).toBe(false);
  });

  it("an open job without proof is not finished yet, never missing or done", () => {
    expect(classifyJobOutcome("IN_PROGRESS", null)).toBe("NOT_FINISHED");
    expect(classifyJobOutcome("SUBMITTED", null)).toBe("MISSING");
    expect(classifyJobOutcome("COMPLETED", { photoKeys: ["k"], notPossibleReason: "x" })).toBe("PHOTOS");
    expect(classifyJobOutcome("COMPLETED", { photoKeys: [], notPossibleReason: "No wardrobes" })).toBe("NOT_POSSIBLE");
  });

  it("accepts only photos uploaded into this job's focus folder", () => {
    expect(isFocusPhotoKey("jobs/j1/cleaning-focus/u1/a.jpg", "j1")).toBe(true);
    expect(isFocusPhotoKey("jobs/j2/cleaning-focus/u1/a.jpg", "j1")).toBe(false);
    expect(isFocusPhotoKey("jobs/j1/cleaning-focus/../x/a.jpg", "j1")).toBe(false);
    expect(isFocusPhotoKey("uploads/u1/a.jpg", "j1")).toBe(false);
  });

  it("Needs review flags a not-possible reason, not photos", () => {
    expect(focusNotPossibleFlag({ title: "Inside wardrobes", notPossibleReason: "No wardrobes", photoCount: 0 })).toMatchObject({
      kind: "focus_not_possible",
      label: "Focus proof: not possible",
      detail: "\"Inside wardrobes\": No wardrobes",
    });
    expect(focusNotPossibleFlag({ title: "x", notPossibleReason: "y", photoCount: 1 })).toBeNull();
    expect(focusNotPossibleFlag(null)).toBeNull();
  });
});

describe("pilot", () => {
  it("is registered, built, and Off by default", () => {
    const pilot = PILOTS.find((entry) => entry.key === "cleaning-focus");
    expect(pilot).toMatchObject({ name: "Cleaning focus", built: true });
    expect(pilotApplies(parsePilotState(null), "cleaning-focus", { userId: "u", propertyId: "p" })).toBe(false);
  });
});

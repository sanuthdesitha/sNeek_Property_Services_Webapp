// @vitest-environment node
/**
 * Phase 2 of "Every service type, not only Airbnb" (2026-12-18): onboarding
 * shows the steps the ticked job types use, a repeat schedule becomes a
 * recurring job rule, and laundry runs anchor only to a turnover.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: {} }));

import {
  calendarStepTitle,
  clientLinkSectionsFor,
  sectionUse,
  serviceNeeds,
  visibleSections,
  type SectionAnswers,
} from "@/lib/onboarding/workspace/applicability";
import { emptyWorkspace, readSchedule, scheduleAnswered, scheduleIsRepeating } from "@/lib/onboarding/workspace/types";
import { calendarPatchSchema } from "@/lib/onboarding/workspace/schemas";
import { planRecurringOccurrences, type RecurringJobRule } from "@/lib/ops/recurring";

const NONE: SectionAnswers = { laundryOn: false, stockRowCount: 0, roomCount: 0, photoCount: 0, hasCalendarLink: false, hasSchedule: false };

describe("which steps the ticked job types use", () => {
  it("shows every step when nothing is ticked", () => {
    const all = visibleSections([], NONE);
    expect(all).toContain("laundry");
    expect(all).toContain("stock");
    expect(all).toContain("calendar");
  });

  it("an Airbnb turnover uses laundry, stock and the calendar", () => {
    expect(sectionUse("laundry", ["AIRBNB_TURNOVER"], NONE)).toBe("used");
    expect(sectionUse("stock", ["AIRBNB_TURNOVER"], NONE)).toBe("used");
    expect(sectionUse("calendar", ["AIRBNB_TURNOVER"], NONE)).toBe("used");
    expect(calendarStepTitle(["AIRBNB_TURNOVER"])).toBe("Calendar links");
  });

  it("a home clean offers laundry as an add-on and hides stock", () => {
    expect(sectionUse("laundry", ["GENERAL_CLEAN"], NONE)).toBe("addon");
    expect(sectionUse("stock", ["GENERAL_CLEAN"], NONE)).toBe("unused");
    expect(visibleSections(["GENERAL_CLEAN"], NONE)).not.toContain("stock");
    expect(calendarStepTitle(["GENERAL_CLEAN"])).toBe("Repeat schedule");
  });

  it("an add-on that is switched on counts as used", () => {
    expect(sectionUse("laundry", ["GENERAL_CLEAN"], { ...NONE, laundryOn: true })).toBe("used");
  });

  it("never hides a step that already holds answers", () => {
    expect(sectionUse("stock", ["GENERAL_CLEAN"], { ...NONE, stockRowCount: 2 })).toBe("used");
    expect(sectionUse("calendar", ["PRESSURE_WASH"], { ...NONE, hasCalendarLink: true })).toBe("used");
  });

  it("mixes Airbnb and home cleans into one calendar and schedule step", () => {
    const needs = serviceNeeds(["AIRBNB_TURNOVER", "DEEP_CLEAN"]);
    expect(needs.calendar && needs.schedule).toBe(true);
    expect(needs.scheduleJobTypes).toEqual(["DEEP_CLEAN"]);
    expect(calendarStepTitle(["AIRBNB_TURNOVER", "DEEP_CLEAN"])).toBe("Calendar and repeat schedule");
  });

  it("the client link offers linen and the calendar only where they apply", () => {
    expect(clientLinkSectionsFor(["GENERAL_CLEAN"], NONE)).toEqual(expect.not.arrayContaining(["linen", "calendar"]));
    expect(clientLinkSectionsFor(["GENERAL_CLEAN"], { ...NONE, laundryOn: true })).toContain("linen");
    expect(clientLinkSectionsFor(["AIRBNB_TURNOVER"], NONE)).toEqual(expect.arrayContaining(["linen", "calendar", "access"]));
    expect(clientLinkSectionsFor([], NONE)).toHaveLength(5);
  });
});

describe("the repeat schedule answer", () => {
  it("is unanswered until a cadence is chosen, and repeating only with days and a start", () => {
    expect(scheduleAnswered(emptyWorkspace().schedule)).toBe(false);
    expect(scheduleAnswered(readSchedule({ cadence: "NONE" }))).toBe(true);
    const half = readSchedule({ cadence: "WEEKLY", daysOfWeek: [1] });
    expect(scheduleIsRepeating(half)).toBe(false);
    expect(scheduleAnswered(half)).toBe(false);
    expect(scheduleIsRepeating(readSchedule({ cadence: "FORTNIGHTLY", daysOfWeek: [1, 4], startDate: "2027-01-04" }))).toBe(true);
  });

  it("drops unknown values when read back", () => {
    const schedule = readSchedule({ cadence: "DAILY", daysOfWeek: [1, 9, "x"], startDate: "soon" });
    expect(schedule.cadence).toBeNull();
    expect(schedule.daysOfWeek).toEqual([1]);
    expect(schedule.startDate).toBeNull();
  });

  it("the calendar patch accepts a schedule and refuses a bad day", () => {
    expect(calendarPatchSchema.safeParse({ schedule: { cadence: "WEEKLY", daysOfWeek: [2], startDate: "2027-01-05", startTime: "09:30", jobType: "GENERAL_CLEAN" } }).success).toBe(true);
    expect(calendarPatchSchema.safeParse({ schedule: { cadence: "WEEKLY", daysOfWeek: [8], startDate: null, startTime: null, jobType: null } }).success).toBe(false);
  });
});

describe("fortnightly recurring rules", () => {
  const base: RecurringJobRule = { id: "r1", name: "Home", isActive: true, propertyId: "p1", jobType: "GENERAL_CLEAN" as never, daysOfWeek: [1], startDate: "2027-01-04", assigneeIds: [] };
  const plan = (rule: RecurringJobRule) =>
    planRecurringOccurrences({ rules: [rule], activePropertyIds: new Set(["p1"]), existingJobs: [], start: new Date("2027-01-01T00:00:00Z"), end: new Date("2027-02-07T00:00:00Z") })
      .occurrences.map((occurrence) => occurrence.key);

  it("weekly rules are unchanged: every Monday from the start", () => {
    expect(plan(base)).toEqual(["2027-01-04", "2027-01-11", "2027-01-18", "2027-01-25", "2027-02-01"]);
  });

  it("a fortnightly rule skips every second week from its start", () => {
    expect(plan({ ...base, intervalWeeks: 2 })).toEqual(["2027-01-04", "2027-01-18", "2027-02-01"]);
  });
});

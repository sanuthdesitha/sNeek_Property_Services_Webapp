import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {} }));

import { onboardingFeatures, onboardingHiddenFieldIds, specialRequestTasks, uncoveredJobTypesWarning } from "@/lib/onboarding/approval/live-checklist";
import { readLiveChecklistOverride, surveyJobTypes } from "@/lib/onboarding/approval/live-checklist-service";

// Onboarding › Checklist feeds the live build (2026-12-19).

describe("onboarding live checklist helpers", () => {
  it("special requests become tasks for every job type; high and urgent need a photo", () => {
    const tasks = specialRequestTasks([
      { id: "r1", description: "Descale kettle", priority: "NORMAL", area: null },
      { id: "r2", description: "Check the pool gate", priority: "URGENT", area: "Outdoor" },
      { id: "r3", description: "   ", priority: "HIGH", area: null },
    ], new Date("2026-12-19T00:00:00.000Z"));
    expect(tasks.map((task) => task.id)).toEqual(["sr-r1", "sr-r2"]);
    expect(tasks[0]).toMatchObject({ label: "Descale kettle", requiresPhoto: false, jobTypes: [] });
    expect(tasks[1]).toMatchObject({ label: "Outdoor: Check the pool gate", requiresPhoto: true });
    expect(tasks[1].instructions).toContain("Priority: URGENT");
  });

  it("the reviewer's amenity choices win over appliances and pets", () => {
    const features = onboardingFeatures([{ applianceType: "DISHWASHER" }], true, { features: { dishwasher: false, pool: true, unknownThing: true } });
    expect(features).toMatchObject({ dishwasher: false, petFriendly: true, pool: true });
    expect(features).not.toHaveProperty("unknownThing");
  });

  it("reads hidden items, revision and review time from adminOverrides", () => {
    const overrides = { formMeta: { selectedJobTypes: ["DEEP_CLEAN"] }, liveChecklist: { hiddenFieldIds: { DEEP_CLEAN: ["a"], NOPE: ["b"] }, revision: 3, reviewedAt: "2026-12-19T01:00:00.000Z" } };
    expect(onboardingHiddenFieldIds(overrides)).toEqual({ DEEP_CLEAN: ["a"] });
    expect(readLiveChecklistOverride(overrides)).toEqual({ hiddenFieldIds: { DEEP_CLEAN: ["a"] }, revision: 3, reviewedAt: "2026-12-19T01:00:00.000Z" });
    expect(readLiveChecklistOverride(null)).toEqual({ hiddenFieldIds: {}, revision: 0, reviewedAt: null });
  });

  it("ticked job types come from the wizard first, then saved answers; unknown types are dropped", () => {
    expect(surveyJobTypes({ formMeta: { selectedJobTypes: ["AIRBNB_TURNOVER", "BOGUS", "AIRBNB_TURNOVER"] } }, ["DEEP_CLEAN"])).toEqual(["AIRBNB_TURNOVER"]);
    expect(surveyJobTypes({}, ["DEEP_CLEAN"])).toEqual(["DEEP_CLEAN"]);
  });

  it("names job types with no published standard checklist", () => {
    expect(uncoveredJobTypesWarning([])).toBeNull();
    expect(uncoveredJobTypesWarning(["CARPET_STEAM_CLEAN"])).toContain("carpet steam clean");
  });
});

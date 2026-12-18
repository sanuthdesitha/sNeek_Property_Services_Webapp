// @vitest-environment node
/**
 * The service registry (2026-12-18): every JobType has a complete entry, the
 * lists it replaced keep their members, and the owner's decisions hold.
 */
import { describe, expect, it } from "vitest";
import { JobType } from "@prisma/client";
import {
  CLIENT_BOOKABLE_JOB_TYPES,
  SERVICE_JOB_TYPES,
  allServiceProfiles,
  isClientBookable,
  jobTypesSizedBy,
  serviceProfile,
} from "@/lib/services/profile";
import { MARKETED_JOB_TYPE_VALUES } from "@/lib/marketing/job-types";
import { BOOKABLE_SERVICES } from "@/lib/booking/rebook";
import { NEW_JOB_TYPES } from "@/lib/jobs/new-job/draft";
import { ONBOARDING_JOB_TYPES } from "@/lib/onboarding/workspace/sections";

describe("service registry", () => {
  it("has exactly the JobType enum, in its order", () => {
    expect([...SERVICE_JOB_TYPES]).toEqual(Object.values(JobType));
    expect([...MARKETED_JOB_TYPE_VALUES].sort()).toEqual([...SERVICE_JOB_TYPES].sort());
  });

  it("gives every job type a complete profile", () => {
    for (const profile of allServiceProfiles()) {
      expect(profile.label.trim()).not.toBe("");
      expect(["SHORT_STAY", "HOME", "MOVE", "SPECIALIST", "OUTDOOR", "CONSTRUCTION", "COMMERCIAL", "SPECIAL"]).toContain(profile.group);
      expect(["ROOMS", "AREA", "UNITS"]).toContain(profile.quoteSizing);
      expect(["CALENDAR", "SCHEDULE", "ONE_OFF"]).toContain(profile.repeats);
      expect(["INCLUDED", "ADDON", "NONE"]).toContain(profile.laundry);
      expect(["INCLUDED", "ADDON", "NONE"]).toContain(profile.maintenance);
    }
  });

  it("answers null for a value that is not a job type, never a default", () => {
    expect(serviceProfile("HOUSE_SITTING")).toBeNull();
    expect(isClientBookable("HOUSE_SITTING")).toBe(false);
  });
});

describe("the lists it replaced keep their members", () => {
  it("quote sizing sets", () => {
    expect(new Set(jobTypesSizedBy("ROOMS"))).toEqual(new Set(["AIRBNB_TURNOVER", "GENERAL_CLEAN", "DEEP_CLEAN", "END_OF_LEASE", "SPECIAL_CLEAN", "MOVE_IN_CLEAN", "SPRING_CLEANING"]));
    expect(new Set(jobTypesSizedBy("AREA"))).toEqual(new Set(["PRESSURE_WASH", "TILE_GROUT_CLEANING", "LAWN_MOWING", "COMMERCIAL_RECURRING", "POST_CONSTRUCTION", "MOLD_TREATMENT", "GUTTER_CLEANING"]));
    expect(new Set(jobTypesSizedBy("UNITS"))).toEqual(new Set(["CARPET_STEAM_CLEAN", "UPHOLSTERY_CLEANING", "WINDOW_CLEAN"]));
  });

  it("client-bookable services", () => {
    expect(new Set(CLIENT_BOOKABLE_JOB_TYPES)).toEqual(new Set(["GENERAL_CLEAN", "DEEP_CLEAN", "END_OF_LEASE", "AIRBNB_TURNOVER", "SPRING_CLEANING"]));
    expect(new Set(BOOKABLE_SERVICES.map((service) => service.jobType))).toEqual(new Set(CLIENT_BOOKABLE_JOB_TYPES));
  });

  it("new job and onboarding offer every job type", () => {
    expect([...NEW_JOB_TYPES]).toEqual([...SERVICE_JOB_TYPES]);
    expect([...ONBOARDING_JOB_TYPES]).toEqual([...SERVICE_JOB_TYPES]);
  });
});

describe("owner decisions (2026-12-18)", () => {
  it("home cleans: laundry is an add-on and they repeat on a schedule, not a calendar link", () => {
    for (const profile of allServiceProfiles().filter((entry) => entry.group === "HOME")) {
      expect(profile.laundry).toBe("ADDON");
      expect(profile.repeats).toBe("SCHEDULE");
    }
  });

  it("only short stays include laundry or repeat from a calendar link", () => {
    expect(allServiceProfiles().filter((entry) => entry.laundry === "INCLUDED").map((entry) => entry.jobType)).toEqual(["AIRBNB_TURNOVER"]);
    expect(allServiceProfiles().filter((entry) => entry.repeats === "CALENDAR").map((entry) => entry.jobType)).toEqual(["AIRBNB_TURNOVER"]);
  });

  it("maintenance is included for short stays and an add-on for homes and commercial", () => {
    expect(serviceProfile("AIRBNB_TURNOVER")?.maintenance).toBe("INCLUDED");
    for (const profile of allServiceProfiles().filter((entry) => entry.group === "HOME" || entry.group === "COMMERCIAL")) {
      expect(profile.maintenance).toBe("ADDON");
    }
  });
});

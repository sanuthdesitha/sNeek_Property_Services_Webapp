// @vitest-environment node
/**
 * Activation turns a repeat schedule into one recurring job rule in the same
 * transaction, reports an unfinished one, and anchors laundry only to a
 * turnover (2026-12-18).
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: {} }));

import { applyWorkspaceToProperty } from "@/lib/onboarding/workspace/activate";
import { laundryAnchorIndex } from "@/lib/onboarding/approval/workflow";
import { emptyWorkspace, type OnboardingSchedule } from "@/lib/onboarding/workspace/types";

function fakeTx(storedRules: unknown[] = []) {
  const saved: unknown[] = [];
  const tx = {
    property: {
      findUniqueOrThrow: vi.fn().mockResolvedValue({ name: "12 Oak St", notes: null, accessGuide: [], setupGuide: [], accessCode: null, alarmCode: null, keyLocation: null }),
      update: vi.fn().mockResolvedValue({}),
    },
    propertyClientRate: { upsert: vi.fn() },
    appSetting: {
      findUnique: vi.fn().mockResolvedValue({ value: storedRules }),
      upsert: vi.fn(async (args: { update: { value: unknown } }) => {
        saved.push(args.update.value);
        return {};
      }),
    },
  };
  return { tx, saved };
}

function withSchedule(schedule: Partial<OnboardingSchedule>) {
  const workspace = emptyWorkspace();
  return { ...workspace, schedule: { ...workspace.schedule, ...schedule } };
}

describe("activation and the repeat schedule", () => {
  it("creates a fortnightly rule for the property", async () => {
    const { tx, saved } = fakeTx();
    const warnings = await applyWorkspaceToProperty(tx as never, "p1", withSchedule({ cadence: "FORTNIGHTLY", daysOfWeek: [2], startDate: "2027-01-05", startTime: "09:00" }), ["GENERAL_CLEAN"]);
    expect(warnings).toEqual([]);
    expect(saved[0]).toEqual([expect.objectContaining({ id: "onb-p1", propertyId: "p1", jobType: "GENERAL_CLEAN", daysOfWeek: [2], intervalWeeks: 2, startDate: "2027-01-05", startTime: "09:00", name: "12 Oak St · General clean" })]);
  });

  it("replaces its own rule on a second activation and keeps other rules", async () => {
    const other = { id: "other", name: "Other", isActive: true, propertyId: "p9", jobType: "LAWN_MOWING", daysOfWeek: [5], assigneeIds: [] };
    const mine = { id: "onb-p1", name: "Old", isActive: true, propertyId: "p1", jobType: "GENERAL_CLEAN", daysOfWeek: [1], assigneeIds: [] };
    const { tx, saved } = fakeTx([other, mine]);
    await applyWorkspaceToProperty(tx as never, "p1", withSchedule({ cadence: "WEEKLY", daysOfWeek: [3], startDate: "2027-01-06" }), ["GENERAL_CLEAN"]);
    const rules = saved[0] as Array<{ id: string; daysOfWeek: number[]; intervalWeeks?: number }>;
    expect(rules.map((rule) => rule.id)).toEqual(["other", "onb-p1"]);
    expect(rules[1].daysOfWeek).toEqual([3]);
    expect(rules[1].intervalWeeks).toBeUndefined();
  });

  it("reports an unfinished schedule instead of guessing", async () => {
    const { tx, saved } = fakeTx();
    const warnings = await applyWorkspaceToProperty(tx as never, "p1", withSchedule({ cadence: "WEEKLY", daysOfWeek: [] }), ["GENERAL_CLEAN"]);
    expect(saved).toEqual([]);
    expect(warnings.join(" ")).toMatch(/not finished/);
  });

  it("does nothing for no repeat or no answer", async () => {
    const { tx, saved } = fakeTx();
    expect(await applyWorkspaceToProperty(tx as never, "p1", withSchedule({ cadence: "NONE" }), ["GENERAL_CLEAN"])).toEqual([]);
    expect(await applyWorkspaceToProperty(tx as never, "p1", emptyWorkspace(), ["GENERAL_CLEAN"])).toEqual([]);
    expect(saved).toEqual([]);
  });

  it("warns when no ticked type repeats on a schedule", async () => {
    const { tx, saved } = fakeTx();
    const warnings = await applyWorkspaceToProperty(tx as never, "p1", withSchedule({ cadence: "WEEKLY", daysOfWeek: [1], startDate: "2027-01-04" }), ["AIRBNB_TURNOVER"]);
    expect(saved).toEqual([]);
    expect(warnings.join(" ")).toMatch(/no ticked job type repeats/);
  });
});

describe("laundry anchors to a turnover", () => {
  it("picks the first turnover, not the first job", () => {
    expect(laundryAnchorIndex(["DEEP_CLEAN", "AIRBNB_TURNOVER"])).toBe(1);
  });

  it("finds none for home cleans only", () => {
    expect(laundryAnchorIndex(["GENERAL_CLEAN", "DEEP_CLEAN"])).toBe(-1);
  });
});

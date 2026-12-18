// @vitest-environment node
/**
 * "Someone on site lets the cleaner in" (2026-12-18) reaches the cleaner's
 * access guide on activation, and adds nothing when it is off.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/onboarding/approval/workflow", () => ({ approveSurvey: vi.fn(), OnboardingValidationError: class extends Error {} }));

import { applyWorkspaceToProperty } from "@/lib/onboarding/workspace/activate";
import { emptyWorkspace } from "@/lib/onboarding/workspace/types";

function fakeTx() {
  const update = vi.fn().mockResolvedValue({});
  const tx = {
    property: {
      findUniqueOrThrow: vi.fn().mockResolvedValue({ notes: null, accessGuide: [], setupGuide: [], accessCode: null, alarmCode: null, keyLocation: null }),
      update,
    },
    propertyClientRate: { upsert: vi.fn() },
  };
  return { tx, update };
}

describe("activation and letting the cleaner in", () => {
  it("adds a Getting in entry to the access guide", async () => {
    const { tx, update } = fakeTx();
    await applyWorkspaceToProperty(tx as never, "p1", { ...emptyWorkspace(), letInOnSite: true }, ["GENERAL_CLEAN"]);
    const guide = update.mock.calls[0][0].data.accessGuide as Array<{ id: string; label: string; instructions: string }>;
    expect(guide).toEqual([expect.objectContaining({ id: "onb-let-in", label: "Getting in", instructions: expect.stringContaining("lets you in") })]);
  });

  it("adds nothing when it is off", async () => {
    const { tx, update } = fakeTx();
    await applyWorkspaceToProperty(tx as never, "p1", emptyWorkspace(), ["GENERAL_CLEAN"]);
    expect(update.mock.calls[0][0].data.accessGuide).toBeUndefined();
  });
});

import { describe, expect, it } from "vitest";
import { compareCopyWithLive, extrasAfterMove, movedTaskId, normalWording } from "@/lib/checklists/move-to-live";
import type { PropertyChecklistExtrasValue } from "@/lib/checklists/live-build";

// Moving a property's own form copy to standard + extras (step 5): the
// difference a person reviews and the extras the switch saves.

const standard = {
  sections: [
    { id: "kitchen", title: "Kitchen", fields: [
      { id: "kitchen.bench", type: "checkbox", label: "Wipe benches" },
      { id: "kitchen.sink", type: "checkbox", label: "Clean sink" },
      { id: "kitchen.note", type: "instruction", label: "Use the blue cloth" },
    ] },
  ],
};

const ownCopy = {
  sections: [
    { id: "k", title: "Kitchen (Bondi)", fields: [
      { id: "own.bench", type: "checkbox", label: "  WIPE benches. " },
      { id: "kitchen.sink", type: "checkbox", label: "Sink renamed but same id" },
      { id: "own.kettle", type: "checkbox", label: "Descale kettle", instructions: "Vinegar, then rinse twice" },
      { id: "own.view", type: "photo", label: "Balcony view" },
      { id: "own.grill", type: "checkbox", label: "BBQ grill", children: [{ id: "own.grill.photo", type: "photo" }] },
      { id: "own.heading", type: "heading", label: "Extras" },
    ] },
  ],
};

function extras(partial: Partial<PropertyChecklistExtrasValue> = {}): PropertyChecklistExtrasValue {
  return { revision: 3, tasks: [], hiddenFieldIds: {}, ...partial } as PropertyChecklistExtrasValue;
}

describe("compareCopyWithLive", () => {
  it("matches by id or wording and lists what only one side has", () => {
    const difference = compareCopyWithLive(ownCopy, standard, null, null, "GENERAL_CLEAN");
    expect(difference.matched).toBe(2);
    expect(difference.onlyInCopy.map((item) => item.key)).toEqual(["own.kettle", "own.view", "own.grill"]);
    expect(difference.onlyInCopy[0]).toMatchObject({ section: "Kitchen (Bondi)", instructions: "Vinegar, then rinse twice", requiresPhoto: false });
    expect(difference.onlyInCopy[1].requiresPhoto).toBe(true);
    expect(difference.onlyInCopy[2].requiresPhoto).toBe(true);
    expect(difference.onlyInLive).toEqual([]);
  });

  it("lists standard items the copy lacks, but not ones already not done here", () => {
    const sparse = { sections: [{ id: "k", title: "Kitchen", fields: [{ id: "x", type: "checkbox", label: "Wipe benches" }] }] };
    expect(compareCopyWithLive(sparse, standard, null, null, "GENERAL_CLEAN").onlyInLive.map((item) => item.id)).toEqual(["kitchen.sink"]);
    const hidden = extras({ hiddenFieldIds: { GENERAL_CLEAN: ["kitchen.sink"] } });
    expect(compareCopyWithLive(sparse, standard, hidden, null, "GENERAL_CLEAN").onlyInLive).toEqual([]);
  });

  it("treats a missing or malformed copy as empty rather than matching", () => {
    expect(compareCopyWithLive(null, standard, null, null, "GENERAL_CLEAN")).toMatchObject({ matched: 0, onlyInCopy: [] });
    expect(compareCopyWithLive({ sections: "nope" }, standard, null, null, "GENERAL_CLEAN").onlyInLive).toHaveLength(2);
  });
});

describe("normalWording and movedTaskId", () => {
  it("ignores case, spacing and punctuation", () => {
    expect(normalWording("  Wipe   BENCHES! ")).toBe("wipe benches");
  });

  it("gives a stable id per job type and item", () => {
    expect(movedTaskId("GENERAL_CLEAN", "own.kettle")).toBe(movedTaskId("GENERAL_CLEAN", "own.kettle"));
    expect(movedTaskId("GENERAL_CLEAN", "own.kettle")).not.toBe(movedTaskId("DEEP_CLEAN", "own.kettle"));
    expect(movedTaskId("GENERAL_CLEAN", "x".repeat(300)).length).toBeLessThanOrEqual(64);
  });
});

describe("extrasAfterMove", () => {
  const difference = compareCopyWithLive(
    { sections: [{ id: "k", title: "Kitchen", fields: [{ id: "own.kettle", type: "checkbox", label: "Descale kettle" }, { id: "own.oven", type: "checkbox", label: "Oven racks" }] }] },
    standard, null, null, "GENERAL_CLEAN",
  );

  it("keeps current tasks, adds the kept items for this job type and the not-done items", () => {
    const current = extras({
      tasks: [
        { id: "t1", label: "Water plants", instructions: null, requiresPhoto: false, jobTypes: [] },
        { id: "t0", label: "Old", instructions: null, requiresPhoto: false, jobTypes: [], removedAt: "2026-12-01T00:00:00.000Z" },
      ] as never,
      hiddenFieldIds: { DEEP_CLEAN: ["a"], GENERAL_CLEAN: ["kitchen.note"] },
    });
    const next = extrasAfterMove(current, difference, { keep: ["own.kettle", "not-offered"], notDoneHere: ["kitchen.sink", "forged.id"] }, "GENERAL_CLEAN");
    expect(next.tasks.map((task) => task.label)).toEqual(["Water plants", "Descale kettle"]);
    expect(next.tasks[1]).toMatchObject({ id: movedTaskId("GENERAL_CLEAN", "own.kettle"), jobTypes: ["GENERAL_CLEAN"] });
    expect(next.hiddenFieldIds).toEqual({ DEEP_CLEAN: ["a"], GENERAL_CLEAN: ["kitchen.note", "kitchen.sink"] });
  });

  it("never reuses a task id that was used before, even if removed", () => {
    const usedId = movedTaskId("GENERAL_CLEAN", "own.kettle");
    const current = extras({ tasks: [{ id: usedId, label: "Descale kettle", instructions: null, requiresPhoto: false, jobTypes: ["GENERAL_CLEAN"], removedAt: "2026-12-01T00:00:00.000Z" }] as never });
    expect(extrasAfterMove(current, difference, { keep: ["own.kettle"], notDoneHere: [] }, "GENERAL_CLEAN").tasks).toEqual([]);
  });

  it("with nothing chosen and no extras, saves nothing extra", () => {
    expect(extrasAfterMove(null, difference, { keep: [], notDoneHere: [] }, "GENERAL_CLEAN")).toEqual({ tasks: [], hiddenFieldIds: {} });
  });
});

import { describe, expect, it } from "vitest";
import {
  activeTasksFor,
  buildLiveChecklist,
  previewLiveChecklist,
  propertyTaskFieldId,
  sanitizeHiddenFieldIds,
  sanitizePropertyTasks,
  type PropertyChecklistExtrasValue,
} from "@/lib/checklists/live-build";
import { mergeTasks } from "@/lib/checklists/live-build-service";

// Live checklist build (2026-12-19): standard form + amenities + the
// property's own tasks, minus items hidden at the property.

const standard = {
  version: 3,
  sections: [
    { id: "kitchen", title: "Kitchen", fields: [
      { id: "kitchen.bench", type: "checkbox", label: "Wipe benches" },
      { id: "kitchen.oven", type: "checkbox", label: "Clean oven", children: [{ id: "kitchen.oven.photo", type: "photo", label: "Oven photo" }] },
    ] },
    { id: "extras", title: "Extras", fields: [{ id: "extras.only", type: "checkbox", label: "Only item" }] },
    { id: "balcony-own", title: "Balcony", fields: [{ id: "balcony.own", type: "checkbox", label: "Standard balcony" }] },
  ],
};

const facts = { hasBalcony: true, bedrooms: 2, bathrooms: 1, laundryEnabled: false, inventoryEnabled: false, sofaBedCount: 0, features: { coffeeMachine: true, pool: false } };

function extras(partial: Partial<PropertyChecklistExtrasValue>): PropertyChecklistExtrasValue {
  return { tasks: [], hiddenFieldIds: {}, revision: 1, ...partial };
}

const task = (id: string, jobTypes: string[] = [], removedAt: string | null = null) => ({ id, label: `Task ${id}`, instructions: null, requiresPhoto: false, jobTypes, createdAt: "2026-12-01T00:00:00.000Z", removedAt });

describe("buildLiveChecklist", () => {
  it("adds qualifying amenity sections after the standard ones and own tasks last", () => {
    const built = buildLiveChecklist(standard, extras({ tasks: [task("a")] }), facts, "GENERAL_CLEAN");
    const ids = built.sections.map((section: { id: string }) => section.id);
    expect(ids).toEqual(["kitchen", "extras", "balcony-own", "coffeeMachine", "property-tasks"]);
    expect(built.version).toBe(3);
  });

  it("skips an amenity whose title the standard form already has, and amenities the job type does not clean", () => {
    const built = buildLiveChecklist(standard, null, facts, "GENERAL_CLEAN");
    expect(built.sections.filter((section: { title: string }) => section.title === "Balcony")).toHaveLength(1);
    const carpet = buildLiveChecklist(standard, null, facts, "CARPET_STEAM_CLEAN");
    expect(carpet.sections.map((section: { id: string }) => section.id)).toEqual(["kitchen", "extras", "balcony-own"]);
  });

  it("removes hidden items and their children, and drops a section left empty", () => {
    const built = buildLiveChecklist(standard, extras({ hiddenFieldIds: { GENERAL_CLEAN: ["kitchen.oven", "extras.only"] } }), facts, "GENERAL_CLEAN");
    const kitchen = built.sections.find((section: { id: string }) => section.id === "kitchen");
    expect(kitchen.fields.map((field: { id: string }) => field.id)).toEqual(["kitchen.bench"]);
    expect(built.sections.some((section: { id: string }) => section.id === "extras")).toBe(false);
  });

  it("hides only for the job type it was set on", () => {
    const built = buildLiveChecklist(standard, extras({ hiddenFieldIds: { DEEP_CLEAN: ["kitchen.bench"] } }), facts, "GENERAL_CLEAN");
    expect(built.sections[0].fields.map((field: { id: string }) => field.id)).toContain("kitchen.bench");
  });

  it("own tasks follow their job types; removed tasks never appear; photo tasks need a proof photo", () => {
    const tasks = [task("all"), task("deep", ["DEEP_CLEAN"]), task("gone", [], "2026-12-02T00:00:00.000Z"), { ...task("pic"), requiresPhoto: true }];
    const built = buildLiveChecklist(standard, extras({ tasks }), null, "GENERAL_CLEAN");
    const own = built.sections.at(-1);
    expect(own.fields.map((field: { id: string }) => field.id)).toEqual([propertyTaskFieldId("all"), propertyTaskFieldId("pic")]);
    expect(own.fields[1].children[0]).toMatchObject({ type: "photo", required: true, conditional: { fieldId: "property-task.pic", value: true } });
    expect(activeTasksFor(tasks, "DEEP_CLEAN").map((t) => t.id)).toEqual(["all", "deep", "pic"]);
  });

  it("with no extras and no facts is the standard form unchanged", () => {
    expect(buildLiveChecklist(standard, null, null, "GENERAL_CLEAN")).toEqual(standard);
  });
});

describe("previewLiveChecklist", () => {
  it("marks hidden items instead of removing them, and property tasks cannot be hidden", () => {
    const preview = previewLiveChecklist(standard, extras({ tasks: [task("a")], hiddenFieldIds: { GENERAL_CLEAN: ["extras.only"] } }), facts, "GENERAL_CLEAN");
    const extrasSection = preview.find((section) => section.id === "extras")!;
    expect(extrasSection.items[0]).toMatchObject({ hidden: true, hideable: true, origin: "standard" });
    expect(preview.find((section) => section.id === "coffeeMachine")!.origin).toBe("amenity");
    expect(preview.at(-1)!.items[0]).toMatchObject({ origin: "property", hideable: false });
  });
});

describe("older forms that name sections with label", () => {
  const labelled = { sections: [{ id: "s1", label: "Balcony", fields: [{ id: "s1.a", type: "checkbox", label: "Sweep" }] }] };
  it("shows the label as the section name and still skips the matching amenity", () => {
    const preview = previewLiveChecklist(labelled, null, facts, "GENERAL_CLEAN");
    expect(preview[0].title).toBe("Balcony");
    expect(preview.filter((section) => section.title === "Balcony")).toHaveLength(1);
  });
});

describe("sanitizers", () => {
  it("drops tasks without id or label, duplicates, unknown job types and bad dates", () => {
    const clean = sanitizePropertyTasks([
      { id: "ok", label: " Water plants ", jobTypes: ["GENERAL_CLEAN", "NOT_A_TYPE"], createdAt: "nope" },
      { id: "ok", label: "Duplicate" },
      { id: "", label: "No id" },
      { id: "x", label: "" },
      "junk",
    ]);
    expect(clean).toHaveLength(1);
    expect(clean[0]).toMatchObject({ id: "ok", label: "Water plants", jobTypes: ["GENERAL_CLEAN"], createdAt: new Date(0).toISOString(), removedAt: null });
  });

  it("keeps hidden ids only for known job types", () => {
    expect(sanitizeHiddenFieldIds({ GENERAL_CLEAN: ["a", "a", 3, ""], BOGUS: ["b"], DEEP_CLEAN: [] })).toEqual({ GENERAL_CLEAN: ["a"] });
    expect(sanitizeHiddenFieldIds(null)).toEqual({});
  });
});

describe("mergeTasks", () => {
  const now = new Date("2026-12-19T10:00:00.000Z");
  it("tombstones tasks missing from the edit, keeps creation times, adds new ids", () => {
    const stored = [task("keep"), task("drop")];
    const merged = mergeTasks(stored, [{ id: "keep", label: "Renamed" }, { id: "new", label: "New task" }], now);
    expect(merged.find((t) => t.id === "keep")).toMatchObject({ label: "Renamed", createdAt: "2026-12-01T00:00:00.000Z", removedAt: null });
    expect(merged.find((t) => t.id === "drop")!.removedAt).toBe(now.toISOString());
    expect(merged.find((t) => t.id === "new")).toMatchObject({ createdAt: now.toISOString(), removedAt: null });
  });

  it("never brings a removed id back", () => {
    const merged = mergeTasks([task("old", [], "2026-12-05T00:00:00.000Z")], [{ id: "old", label: "Back again" }], now);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ label: "Task old", removedAt: "2026-12-05T00:00:00.000Z" });
  });
});

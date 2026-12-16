// @vitest-environment node
// "Airbnb Turnover · General v5" (docs/forms/airbnb-turnover-v5.json,
// 2026-12-16): the general Airbnb form the owner reviewed on the design canvas.
// Runs it through the app's own import parser, strict save check, library
// Checks and lint, then the cleaner-side rules ("Test as cleaner") on sample
// properties, and pins the owner's review decisions: optional before photos,
// towels in bedrooms, bath mat and hand towels in bathrooms, sofa-bed questions
// only where they apply, house manual / Wi-Fi card only where recorded, supply
// counts on every clean, optional smoke alarm, and a key-return video.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { importedName, parseImportFile } from "@/lib/forms/template-transfer";
import { validateFormSchemaForSave, isSupportedPropertyConditionKey } from "@/lib/forms/template-schema";
import { checkTemplateSchema } from "@/lib/forms/template-checks";
import { lintTemplateSchema } from "@/lib/forms/lint-template";
import { normalizeFormSchema } from "@/lib/forms/normalize-schema";
import { expandRepeatedSections } from "@/lib/forms/repeat-sections";
import { runFormTest } from "@/lib/forms/test-run";
import { isDeviceStatusField } from "@/lib/forms/device-status";
import { isBalconyLikeTemplateNode } from "@/lib/forms/visibility";
import { SELF_INSPECTION_SECTION_ID } from "@/lib/forms/self-inspection";
import { isUploadFieldType, isReadOnlyFieldType } from "@/lib/forms/field-types";
import { withLaundryAreaEvidence } from "@/lib/forms/laundry-area";
import type { FormField, FormSchema, FormSection } from "@/lib/forms/types";

const FILE = path.resolve(__dirname, "../../docs/forms/airbnb-turnover-v5.json");
const text = readFileSync(FILE, "utf8");
const file = JSON.parse(text) as { forms: Array<{ name: string; serviceType: string; schema: FormSchema }> };
const form = file.forms[0];
const schema = form.schema;

type Answers = Record<string, unknown>;
type FieldVisit = { field: FormField; section: FormSection; isChild: boolean; parent?: FormField };

function eachField(target: FormSchema): FieldVisit[] {
  return target.sections.flatMap((section) =>
    section.fields.flatMap((field) => [
      { field, section, isChild: false },
      ...(field.children ?? []).map((child) => ({ field: child, section, isChild: true, parent: field })),
    ]),
  );
}

const ALL = eachField(schema);
const ALL_IDS = new Set(ALL.map((entry) => entry.field.id));
const byId = (id: string) => ALL.find((entry) => entry.field.id === id)?.field;

/** Yes / No questions where "Yes" reports a problem; an honest clean answers No. */
const PROBLEM_QUESTIONS = new Set([
  "start-guest-present",
  "start-unused",
  "arrival-damage",
  "arrival-left-items",
  "arrival-extra-guests",
  "kitchen-food-left",
  "bed-stain",
  "bed-items-found",
  "bath-leaks",
  "balcony-butts-bottles",
  "utility-dirty-left",
  "supplies-low",
  "final-mismatch",
  "exit-maintenance",
  "exit-office-note",
]);

const baseId = (id: string) => id.replace(/__(?:bed|bath)\d+$/, "");

/** Answers an honest cleaner gives on a clean with no problems. */
function honestAnswers(view: FormSchema): { answers: Answers; uploadCounts: Record<string, number> } {
  const answers: Answers = {};
  const uploadCounts: Record<string, number> = {};
  for (const { field } of eachField(view)) {
    if (isUploadFieldType(field.type)) {
      uploadCounts[field.id] = Math.max(1, field.minPhotos ?? 1);
      continue;
    }
    switch (field.type) {
      case "yesno":
        answers[field.id] = !PROBLEM_QUESTIONS.has(baseId(field.id));
        break;
      case "select":
        answers[field.id] = field.options?.[0];
        break;
      case "multiselect":
        if (field.id === "arrival-signs") answers[field.id] = ["None of these"];
        if (field.id === "safety-missing-amenities") answers[field.id] = ["Nothing missing"];
        break;
      case "checkbox":
        answers[field.id] = true;
        break;
      case "counter":
        answers[field.id] = 2;
        break;
      case "stock_count":
        answers[field.id] = { itemId: field.stockItemId, count: 20 };
        break;
      case "signature":
        answers[field.id] = "data:image/png;base64,iVBORw0KGgo=";
        break;
      default:
        break;
    }
  }
  return { answers, uploadCounts };
}

/** The example on the design canvas: 2 bedrooms, 1 bathroom, balcony, dishwasher. */
const TWO_BED = {
  bedrooms: 2,
  bathrooms: 1,
  hasBalcony: true,
  inventoryEnabled: true,
  laundryEnabled: true,
  sofaBedCount: 0,
  features: { dishwasher: true },
};

function view(property: Record<string, unknown>): FormSchema {
  return expandRepeatedSections(normalizeFormSchema(schema), property) as FormSchema;
}

function testRun(property: Record<string, unknown>, answers: Answers, uploadCounts: Record<string, number>) {
  return runFormTest({ schema, answers, uploadCounts, property, requiredChecklistTicksBlockSubmit: false });
}

function blockingIds(property: Record<string, unknown>, answers: Answers, uploadCounts: Record<string, number>): string[] {
  return testRun(property, answers, uploadCounts).problems.filter((problem) => problem.level === "blocking").map((problem) => problem.fieldId);
}

/** Field ids a cleaner is asked at this property with these answers (blocking when left empty). */
function askedIds(property: Record<string, unknown>, answers: Answers = {}): Set<string> {
  return new Set(blockingIds(property, answers, {}));
}

/** Every-clean photos and videos when nothing is wrong (rotating close-ups apart). */
function everyCleanMedia(property: Record<string, unknown>, overrides: Answers = {}): { photos: number; videos: string[] } {
  const current = view(property);
  const honest = honestAnswers(current);
  const answers = { ...honest.answers, ...overrides };
  const uploadCounts = honest.uploadCounts;
  const rotating = new Set(eachField(current).filter(({ field }) => field.frequency === "ROTATIONAL").map(({ field }) => field.id));
  const videoIds = new Set(eachField(current).filter(({ field }) => field.type === "video").map(({ field }) => field.id));
  const needed = testRun(property, answers, {})
    .problems.filter((problem) => problem.rule === "upload" || problem.rule === "minimum")
    .map((problem) => problem.fieldId)
    .filter((id) => !rotating.has(id));
  return {
    photos: needed.filter((id) => !videoIds.has(id)).reduce((sum, id) => sum + (uploadCounts[id] ?? 0), 0),
    videos: needed.filter((id) => videoIds.has(id)),
  };
}

describe("Airbnb Turnover · General v5 — the app's own import and validators", () => {
  it("is one AIRBNB_TURNOVER form the Forms library import accepts as a draft", () => {
    expect(file.forms).toHaveLength(1);
    expect(form.serviceType).toBe("AIRBNB_TURNOVER");
    expect(form.name).toBe("Airbnb Turnover · General v5");
    expect(importedName(form.name, ["Airbnb Turnover v4 — Hotel standard (rev 2)"])).toBe(form.name);
    const parsed = parseImportFile(text, ["AIRBNB_TURNOVER"]);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.forms[0].refused).toBeNull();
    expect(parsed.forms[0].renamedIds).toBe(0);
    expect(parsed.forms[0].checks.errors).toBe(0);
  });

  it("passes the strict save check, the library Checks and lint with no errors", () => {
    expect(validateFormSchemaForSave(schema)).toEqual({ ok: true, issues: [] });
    expect(checkTemplateSchema(schema).issues.filter((issue) => issue.severity === "error")).toEqual([]);
    expect(lintTemplateSchema(schema).filter((issue) => issue.severity === "error")).toEqual([]);
  });

  it("owns its standard sections, and the laundry-area questions are not added a second time", () => {
    expect(schema.standardSections).toBe(false);
    expect(normalizeFormSchema(schema).sections.map((section: FormSection) => section.id)).toEqual(schema.sections.map((section) => section.id));
    const job = { jobType: "AIRBNB_TURNOVER", isRework: false, internalNotes: JSON.stringify({ version: 1, laundryAreaEvidenceVersion: 1 }) };
    const withLaundry = withLaundryAreaEvidence(normalizeFormSchema(schema), job);
    expect(withLaundry.sections.length).toBe(schema.sections.length);
  });
});

describe("Airbnb Turnover · General v5 — authoring rules", () => {
  it("has unique keys, before and after per-room expansion", () => {
    expect(ALL_IDS.size).toBe(ALL.length);
    expect(new Set(schema.sections.map((section) => section.id)).size).toBe(schema.sections.length);
    const big = eachField(view({ ...TWO_BED, bedrooms: 4, bathrooms: 3 }));
    expect(new Set(big.map((entry) => entry.field.id)).size).toBe(big.length);
  });

  it("points every condition at an existing key or a supported property fact", () => {
    const conditions = [
      ...schema.sections.map((section) => ({ owner: section.id, condition: section.conditional })),
      ...ALL.map(({ field }) => ({ owner: field.id, condition: field.conditional })),
    ].filter((entry) => entry.condition);
    for (const { owner, condition } of conditions) {
      if (condition && "propertyField" in condition) {
        expect(isSupportedPropertyConditionKey(condition.propertyField), owner).toBe(true);
      } else if (condition && "fieldId" in condition) {
        expect(ALL_IDS.has(condition.fieldId), `${owner} → ${condition.fieldId}`).toBe(true);
        expect(condition.fieldId, owner).not.toBe(owner);
        // The only "laundry" key watched is the laundry-area status, exactly as the app adds it itself.
        if (/laundry/i.test(condition.fieldId)) expect(condition.fieldId, owner).toBe("laundry-area-evidence-status");
      }
    }
  });

  it("gives every required upload a minimum and every required photo a stamp tag", () => {
    for (const { field } of ALL) {
      if (!isUploadFieldType(field.type) || !field.required) continue;
      if (field.type === "photo") {
        expect(field.minPhotos ?? 0, field.id).toBeGreaterThanOrEqual(1);
        expect(field.stampTag, field.id).toBeTruthy();
      } else {
        expect(field.type, field.id).toBe("video");
      }
    }
  });

  it("gives every section at least one required proof that is always shown inside it", () => {
    for (const section of schema.sections) {
      const proof = section.fields.filter((field) => field.required && !field.conditional && !isReadOnlyFieldType(field.type) && !field.frequency);
      expect(proof.length, section.id).toBeGreaterThan(0);
    }
  });

  it("keeps per-room answer rules inside their room", () => {
    const roomKeys = new Set(schema.sections.filter((section) => section.repeatBy).flatMap((section) => eachField({ sections: [section] }).map(({ field }) => field.id)));
    for (const section of schema.sections) {
      for (const { field } of eachField({ sections: [section] })) {
        const rule = field.conditional;
        if (rule && "fieldId" in rule && roomKeys.has(rule.fieldId)) expect(section.repeatBy, field.id).toBeTruthy();
      }
    }
  });

  it("avoids the read-time traps: balcony wording, device detection, the self-inspection id", () => {
    for (const { field, section, parent } of ALL) {
      if (isBalconyLikeTemplateNode(field)) {
        // A follow-up note sits under its question, which carries the balcony rule.
        const gated = section.conditional ?? (parent ? parent.conditional : field.conditional);
        expect(gated && "propertyField" in gated && gated.propertyField, field.id).toBe("hasBalcony");
      }
      expect(isDeviceStatusField(field), field.id).toBe(false);
    }
    expect(schema.sections.map((section) => section.id)).not.toContain(SELF_INSPECTION_SECTION_ID);
  });

  it("writes AI acceptance criteria on every high-severity photo", () => {
    for (const { field } of ALL) {
      if (field.type === "photo" && field.severity === "high") expect(field.aiCriteria, field.id).toBeTruthy();
      if (field.aiCriteria) expect(field.aiCriteria.length, field.id).toBeLessThanOrEqual(1000);
    }
  });

  it("makes every problem answer open a required note, not a warning-only detail box", () => {
    for (const { field } of ALL) {
      expect(field.detailsWhenNo, field.id).toBeUndefined();
    }
    const problemNotes = ALL.filter(({ field }) => field.type === "longtext" && field.required && field.conditional);
    expect(problemNotes.length).toBeGreaterThanOrEqual(25);
  });
});

describe("Airbnb Turnover · General v5 — as a cleaner meets it", () => {
  it("lets an honest clean of the canvas example submit, and blocks an empty form", () => {
    const current = view(TWO_BED);
    const { answers, uploadCounts } = honestAnswers(current);
    expect(blockingIds(TWO_BED, answers, uploadCounts)).toEqual([]);
    expect(blockingIds(TWO_BED, {}, {})).toEqual(expect.arrayContaining([
      "arrival-walkthrough-video", "exit-walkthrough-video", "bed-protector__bed1", "bed-protector__bed2",
      "bed-towel-sets__bed1", "bath-toilet", "bath-final", "kitchen-dishwasher", "stock-toilet-paper",
      "stock-bin-liners", "stock-paper-towel", "stock-dishwasher-tabs", "lockup-key-returned", "exit-signature",
    ]));
  });

  it("needs 45 photos and 3 videos on the canvas example, plus one where a locked laundry bin is kept", () => {
    expect(everyCleanMedia(TWO_BED, { "utility-linen-bin": "No laundry bin here" }).photos).toBe(45);
    const media = everyCleanMedia(TWO_BED);
    expect(media.photos).toBe(46);
    expect(media.videos.sort()).toEqual(["arrival-walkthrough-video", "exit-walkthrough-video", "lockup-lockbox-video"]);
  });

  it("blocks a problem answer until its note is written", () => {
    const current = view(TWO_BED);
    const { answers, uploadCounts } = honestAnswers(current);
    const cases: Array<[string, unknown, string]> = [
      ["start-access-ok", false, "start-access-ok-detail"],
      ["bed-linen-fresh__bed1", false, "bed-linen-fresh-detail__bed1"],
      ["lockup-windows", false, "lockup-windows-detail"],
      ["arrival-extra-guests", true, "arrival-extra-guests-detail"],
      ["exit-declaration", false, "exit-declaration-detail"],
    ];
    for (const [question, answer, note] of cases) {
      const blocking = blockingIds(TWO_BED, { ...answers, [question]: answer }, uploadCounts);
      expect(blocking, question).toContain(note);
      expect(blockingIds(TWO_BED, { ...answers, [question]: answer, [note]: "Explained." }, uploadCounts), question).toEqual([]);
    }
  });

  it("follows the owner's review: optional before photos and smoke alarm, towels per bedroom, no spare linen count", () => {
    expect(byId("arrival-before-photos")?.required).toBeFalsy();
    expect(byId("safety-smoke-alarm")?.required).toBeFalsy();
    const asked = askedIds(TWO_BED);
    expect(asked.has("arrival-before-photos")).toBe(false);
    expect(asked.has("safety-smoke-alarm")).toBe(false);
    const bedroom = schema.sections.find((section) => section.repeatBy === "bedrooms");
    const bathroom = schema.sections.find((section) => section.repeatBy === "bathrooms");
    expect(bedroom?.fields.map((field) => field.id)).toContain("bed-towel-sets");
    expect(bathroom?.fields.map((field) => field.id)).toContain("bath-mat-hand-towels");
    expect(bathroom?.fields.some((field) => /towel set/i.test(field.label))).toBe(false);
    expect(ALL.some(({ field }) => /spare linen sets/i.test(field.label))).toBe(false);
    // One cupboard photo for linen and cleaning products.
    expect(ALL.filter(({ field }) => field.type === "photo" && /cupboard/i.test(field.label)).map(({ field }) => field.id).sort()).toEqual(["kitchen-cupboards-cutlery", "utility-cupboard"]);
  });

  it("returns the key with a video when the lockbox is used", () => {
    const video = byId("lockup-lockbox-video");
    expect(video?.type).toBe("video");
    expect(video?.required).toBe(true);
    const current = view(TWO_BED);
    const { answers, uploadCounts } = honestAnswers(current);
    const { "lockup-lockbox-video": _video, ...withoutVideo } = uploadCounts;
    expect(blockingIds(TWO_BED, answers, withoutVideo)).toEqual(["lockup-lockbox-video"]);
    expect(blockingIds(TWO_BED, { ...answers, "lockup-key-returned": "Handed to the host or manager" }, withoutVideo)).toEqual([]);
  });

  it("asks sofa-bed, house manual and Wi-Fi card questions only where the property records them", () => {
    const bare = { ...TWO_BED, features: {} };
    const asked = askedIds(bare);
    for (const id of ["living-sofa-bed-made", "living-sofa-bed-spares", "living-house-manual", "living-wifi-card", "kitchen-dishwasher", "stock-dishwasher-tabs"]) {
      expect(asked.has(id), id).toBe(false);
    }
    // A sofa bed brings its spare pillows question; making it up needs the client's switch too.
    const sofa = askedIds({ ...bare, sofaBedCount: 1 });
    expect(sofa.has("living-sofa-bed-spares")).toBe(true);
    expect(sofa.has("living-sofa-bed-made")).toBe(false);
    const madeUp = askedIds({ ...bare, sofaBedCount: 1, features: { sofaBedMadeUp: true } });
    expect(madeUp.has("living-sofa-bed-made")).toBe(true);
    const extras = askedIds({ ...bare, features: { houseManual: true, wifiCard: true } });
    expect(extras.has("living-house-manual")).toBe(true);
    expect(extras.has("living-wifi-card")).toBe(true);
  });

  it("counts the four everyday supplies on every clean, and the rest where stock is tracked", () => {
    const untracked = askedIds({ ...TWO_BED, inventoryEnabled: false });
    for (const id of ["stock-toilet-paper", "stock-bin-liners", "stock-paper-towel", "stock-dishwasher-tabs", "supplies-low"]) expect(untracked.has(id), id).toBe(true);
    for (const id of ["stock-hand-soap", "stock-shampoo", "stock-coffee"]) expect(untracked.has(id), id).toBe(false);
    const tracked = askedIds(TWO_BED);
    for (const id of ["stock-hand-soap", "stock-shampoo", "stock-conditioner", "stock-body-wash", "stock-coffee", "stock-tea", "stock-dish-liquid"]) expect(tracked.has(id), id).toBe(true);
    expect(tracked.has("supplies-low")).toBe(false);
    for (const { field } of ALL.filter(({ field }) => field.type === "stock_count")) {
      expect(field.stockItemId, field.id).toMatch(/^DEF-[A-Z-]+$/);
      expect(field.effects?.[0]).toMatchObject({ kind: "urgent-stock-below" });
    }
  });

  it("shows outdoor parts only where the property has them", () => {
    const none = askedIds({ ...TWO_BED, hasBalcony: false, features: {} });
    for (const id of ["balcony-area", "garden-area", "bbq-state", "pool-area", "spa-area", "lockup-balcony-door", "lockup-aircon"]) expect(none.has(id), id).toBe(false);
    const all = askedIds({ ...TWO_BED, features: { garden: true, bbq: true, pool: true, spa: true, airConditioner: true } });
    for (const id of ["balcony-area", "garden-area", "bbq-state", "pool-area", "pool-gate-latch", "spa-area", "lockup-balcony-door", "lockup-aircon"]) expect(all.has(id), id).toBe(true);
  });
});

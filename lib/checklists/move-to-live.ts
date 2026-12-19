/**
 * Moving a property from its own form copy (older setup) to the live build
 * (standard form + amenity sections + the property's own tasks). Pure: the
 * difference a person reviews before switching, and the extras the switch
 * saves. The server (move-to-live-service.ts) re-reads everything and checks
 * nothing changed in between.
 *
 * Matching an own-copy item to the live checklist: the same field id, or the
 * same wording (case, spacing and punctuation ignored). Only answerable items
 * are compared; headings and instructions are not.
 */
import { previewLiveChecklist, type PropertyChecklistExtrasValue, type PropertyTask } from "./live-build";
import type { PropertyForRules } from "./features";

type SchemaField = { id?: unknown; type?: unknown; label?: unknown; instructions?: unknown; helpText?: unknown; children?: unknown };
type SchemaSection = { id?: unknown; title?: unknown; label?: unknown; fields?: unknown };

const DISPLAY_TYPES = new Set(["instruction", "heading", "divider", "info"]);
const MEDIA_TYPES = new Set(["photo", "video", "upload", "file"]);

/** An item only the property's own copy has: offered as a property task. */
export type CopyOnlyItem = {
  /** The own-copy field id (what the person ticks to keep). */
  key: string;
  label: string;
  section: string;
  instructions: string | null;
  requiresPhoto: boolean;
};

/** A standard or amenity item the own copy does not have: kept unless "Not done here". */
export type LiveOnlyItem = { id: string; label: string; section: string; origin: "standard" | "amenity" };

export type MoveDifference = {
  /** Items in both (by id or wording). */
  matched: number;
  onlyInCopy: CopyOnlyItem[];
  onlyInLive: LiveOnlyItem[];
};

export function normalWording(value: unknown): string {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function sectionTitle(section: SchemaSection): string {
  return text(section.title, 120) || text(section.label, 120) || "Section";
}

function hasPhotoChild(field: SchemaField): boolean {
  return Array.isArray(field.children) && (field.children as SchemaField[]).some((child) => child && MEDIA_TYPES.has(String(child.type ?? "")));
}

/** The own copy's answerable top-level items, in form order. */
function copyItems(schema: unknown): CopyOnlyItem[] {
  const sections = Array.isArray((schema as { sections?: unknown })?.sections) ? ((schema as { sections: SchemaSection[] }).sections) : [];
  const items: CopyOnlyItem[] = [];
  for (const section of sections) {
    if (!section || !Array.isArray(section.fields)) continue;
    for (const field of section.fields as SchemaField[]) {
      if (!field || typeof field.id !== "string" || DISPLAY_TYPES.has(String(field.type ?? ""))) continue;
      const label = text(field.label, 160) || field.id;
      items.push({
        key: field.id,
        label,
        section: sectionTitle(section),
        instructions: text(field.instructions, 2000) || text(field.helpText, 2000) || null,
        requiresPhoto: MEDIA_TYPES.has(String(field.type ?? "")) || hasPhotoChild(field),
      });
    }
  }
  return items;
}

/**
 * What changes for cleaners at this property if the job type moves from the
 * own copy to the live build with the current extras.
 */
export function compareCopyWithLive(
  ownCopySchema: unknown,
  standardSchema: Record<string, unknown> | null,
  extras: PropertyChecklistExtrasValue | null,
  facts: PropertyForRules | null,
  jobType: string,
): MoveDifference {
  const copy = copyItems(ownCopySchema);
  const live = previewLiveChecklist(standardSchema, extras, facts, jobType)
    .flatMap((section) => section.items
      .filter((item) => !item.hidden && !DISPLAY_TYPES.has(item.type))
      .map((item) => ({ ...item, section: section.title })));
  const liveIds = new Set(live.map((item) => item.id));
  const liveWords = new Set(live.map((item) => normalWording(item.label)));
  const copyIds = new Set(copy.map((item) => item.key));
  const copyWords = new Set(copy.map((item) => normalWording(item.label)));

  const onlyInCopy = copy.filter((item) => !liveIds.has(item.key) && !liveWords.has(normalWording(item.label)));
  const onlyInLive: LiveOnlyItem[] = live
    .filter((item) => item.origin !== "property" && !copyIds.has(item.id) && !copyWords.has(normalWording(item.label)))
    .map((item) => ({ id: item.id, label: item.label, section: item.section, origin: item.origin === "amenity" ? "amenity" : "standard" }));
  return { matched: copy.length - onlyInCopy.length, onlyInCopy, onlyInLive };
}

/** A stable task id for a kept own-copy item, so a repeated move never duplicates it. */
export function movedTaskId(jobType: string, key: string): string {
  const slug = `${jobType}-${key}`.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 52);
  let hash = 0;
  for (const char of `${jobType}:${key}`) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return `mv-${slug}-${hash.toString(36)}`.slice(0, 64);
}

export type MoveChoices = {
  /** Own-copy item keys to keep as this property's tasks (only for this job type). */
  keep: readonly string[];
  /** Standard or amenity item ids not done at this property. */
  notDoneHere: readonly string[];
};

export type ExtrasAfterMove = {
  tasks: { id: string; label: string; instructions: string | null; requiresPhoto: boolean; jobTypes: string[] }[];
  hiddenFieldIds: Record<string, string[]>;
};

/**
 * The extras to save: the property's current active tasks, plus the kept
 * own-copy items as tasks for this job type, plus the items not done here.
 * Choices naming items outside the difference are ignored.
 */
export function extrasAfterMove(
  current: PropertyChecklistExtrasValue | null,
  difference: MoveDifference,
  choices: MoveChoices,
  jobType: string,
): ExtrasAfterMove {
  const activeTasks = (current?.tasks ?? []).filter((task: PropertyTask) => !task.removedAt);
  const taken = new Set((current?.tasks ?? []).map((task) => task.id));
  const keep = new Set(choices.keep);
  const added = difference.onlyInCopy
    .filter((item) => keep.has(item.key))
    .map((item) => ({ id: movedTaskId(jobType, item.key), label: item.label, instructions: item.instructions, requiresPhoto: item.requiresPhoto, jobTypes: [jobType] }))
    // A task id that was used before (even removed) is never reused.
    .filter((task) => !taken.has(task.id));
  const allowedHidden = new Set(difference.onlyInLive.map((item) => item.id));
  const hidden = new Set([...(current?.hiddenFieldIds[jobType] ?? []), ...choices.notDoneHere.filter((id) => allowedHidden.has(id))]);
  const hiddenFieldIds = { ...(current?.hiddenFieldIds ?? {}) };
  if (hidden.size > 0) hiddenFieldIds[jobType] = Array.from(hidden);
  return {
    tasks: [
      ...activeTasks.map((task) => ({ id: task.id, label: task.label, instructions: task.instructions, requiresPhoto: task.requiresPhoto, jobTypes: task.jobTypes })),
      ...added,
    ],
    hiddenFieldIds,
  };
}

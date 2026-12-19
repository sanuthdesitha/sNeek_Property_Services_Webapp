/**
 * Live checklist build (2026-12-19). A property's checklist for a job type is
 * built when the job is read, from three parts:
 *
 *   1. the published standard form for the job type (Forms),
 *   2. the amenity sections the property qualifies for (`FEATURE_MODULES`:
 *      coffee machine, balcony, pool…, only for the home-cleaning types each
 *      module lists, and skipped when the standard form already has a section
 *      with the same id or title),
 *   3. the property's own tasks ("At this property"),
 *
 * minus the standard and amenity items hidden at this property. Per-room
 * repeats, rotation, laundry and the standard wrap-up sections are added
 * afterwards by the normal form pipeline, unchanged.
 *
 * Pure: no database. `resolveEffectiveJobForm` loads the extras and property
 * facts; the property page and onboarding call it for previews.
 */
import { FEATURE_MODULES } from "@/lib/checklists/catalog";
import { ruleApplies, type PropertyForRules } from "@/lib/checklists/features";
import { SERVICE_JOB_TYPES } from "@/lib/services/profile";

export const PROPERTY_TASK_SECTION_ID = "property-tasks";
export const PROPERTY_TASK_FIELD_PREFIX = "property-task.";
export const MAX_PROPERTY_TASKS = 60;

export type PropertyTask = {
  id: string;
  label: string;
  instructions: string | null;
  requiresPhoto: boolean;
  /** Empty = every job type. */
  jobTypes: string[];
  createdAt: string;
  /** Tombstone: kept so the id is never reused and history can still name it. */
  removedAt: string | null;
};

export type PropertyChecklistExtrasValue = {
  tasks: PropertyTask[];
  hiddenFieldIds: Record<string, string[]>;
  revision: number;
};

export type ChecklistItemOrigin = "standard" | "amenity" | "property";

export type PreviewItem = { id: string; label: string; type: string; origin: ChecklistItemOrigin; hidden: boolean; hideable: boolean };
export type PreviewSection = { id: string; title: string; origin: ChecklistItemOrigin; items: PreviewItem[] };

type SchemaField = { id?: unknown; type?: unknown; label?: unknown; children?: unknown; [key: string]: unknown };
type SchemaSection = { id?: unknown; title?: unknown; label?: unknown; fields?: unknown; [key: string]: unknown };
type Schema = { sections?: unknown; [key: string]: unknown };

const JOB_TYPE_SET = new Set<string>(SERVICE_JOB_TYPES);

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function isoOrNull(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  return Number.isFinite(new Date(value).getTime()) ? value : null;
}

/** Stored JSON → typed tasks. Rows without an id or label are dropped. */
export function sanitizePropertyTasks(raw: unknown): PropertyTask[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const tasks: PropertyTask[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const value = entry as Record<string, unknown>;
    const id = text(value.id, 64).replace(/[^A-Za-z0-9_-]/g, "");
    const label = text(value.label, 160);
    if (!id || !label || seen.has(id)) continue;
    seen.add(id);
    const jobTypes = Array.isArray(value.jobTypes) ? Array.from(new Set(value.jobTypes.filter((type): type is string => typeof type === "string" && JOB_TYPE_SET.has(type)))) : [];
    tasks.push({
      id,
      label,
      instructions: text(value.instructions, 2000) || null,
      requiresPhoto: value.requiresPhoto === true,
      jobTypes,
      createdAt: isoOrNull(value.createdAt) ?? new Date(0).toISOString(),
      removedAt: isoOrNull(value.removedAt),
    });
  }
  return tasks;
}

/** Stored JSON → `{ jobType: fieldIds }` for known job types only. */
export function sanitizeHiddenFieldIds(raw: unknown): Record<string, string[]> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string[]> = {};
  for (const [jobType, ids] of Object.entries(raw as Record<string, unknown>)) {
    if (!JOB_TYPE_SET.has(jobType) || !Array.isArray(ids)) continue;
    const clean = Array.from(new Set(ids.filter((id): id is string => typeof id === "string" && id.length > 0 && id.length <= 200)));
    if (clean.length > 0) out[jobType] = clean.slice(0, 500);
  }
  return out;
}

export function readExtras(row: { tasks: unknown; hiddenFieldIds: unknown; revision: number } | null | undefined): PropertyChecklistExtrasValue | null {
  if (!row) return null;
  return { tasks: sanitizePropertyTasks(row.tasks), hiddenFieldIds: sanitizeHiddenFieldIds(row.hiddenFieldIds), revision: row.revision };
}

export function activeTasksFor(tasks: readonly PropertyTask[], jobType: string): PropertyTask[] {
  return tasks.filter((task) => !task.removedAt && (task.jobTypes.length === 0 || task.jobTypes.includes(jobType)));
}

export function propertyTaskFieldId(taskId: string): string {
  return `${PROPERTY_TASK_FIELD_PREFIX}${taskId}`;
}

function propertyTaskField(task: PropertyTask) {
  const id = propertyTaskFieldId(task.id);
  return {
    id,
    type: "checkbox",
    label: task.label,
    required: true,
    ...(task.instructions ? { instructions: task.instructions } : {}),
    ...(task.requiresPhoto
      ? { children: [{ id: `${id}__proof`, type: "photo", label: `Proof photo — ${task.label}`, required: true, minPhotos: 1, stampTag: "after", conditional: { fieldId: id, operator: "equals", value: true } }] }
      : {}),
  };
}

function normalTitle(value: unknown): string {
  return String(value ?? "").trim().toLowerCase();
}

/** Forms name sections with `title` or (older forms) `label`. */
function sectionName(section: SchemaSection): string {
  const name = typeof section.title === "string" && section.title.trim() ? section.title : typeof section.label === "string" ? section.label : "";
  return name.trim();
}

/** Amenity sections for this property and job type, not already in the standard form. */
export function amenitySections(jobType: string, facts: PropertyForRules | null, existing: readonly SchemaSection[]): SchemaSection[] {
  if (!facts) return [];
  const ids = new Set(existing.map((section) => String(section.id ?? "")));
  const titles = new Set(existing.map((section) => normalTitle(sectionName(section))));
  return FEATURE_MODULES.filter((module) => (module.jobTypes.length === 0 || module.jobTypes.includes(jobType as never)) && ruleApplies(module.appliesWhen, facts))
    .filter((module) => !ids.has(module.key) && !titles.has(normalTitle(module.title)))
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((module) => ({
      id: module.key,
      title: module.title,
      origin: "amenity",
      fields: module.items.map((item) => ({ id: item.key, type: "checkbox", label: item.label, required: false, instructions: item.instructions })),
    }));
}

function sectionsOf(schema: Schema | null | undefined): SchemaSection[] {
  return Array.isArray(schema?.sections) ? (schema!.sections as SchemaSection[]) : [];
}

/** Display-only and system fields stay: hiding applies to answerable items. */
function isHideable(field: SchemaField): boolean {
  const type = String(field.type ?? "");
  return typeof field.id === "string" && !["instruction", "heading", "divider", "info"].includes(type);
}

function withoutHidden(fields: unknown, hidden: ReadonlySet<string>): SchemaField[] {
  if (!Array.isArray(fields)) return [];
  return (fields as SchemaField[])
    .filter((field) => !(field && typeof field.id === "string" && hidden.has(field.id)))
    .map((field) => (Array.isArray(field.children) ? { ...field, children: withoutHidden(field.children, hidden) } : field));
}

/**
 * The checklist a job of `jobType` gets at this property: standard sections,
 * then amenity sections, then "At this property", with hidden items removed.
 * A section left with no fields is dropped.
 */
export function buildLiveChecklist<T extends Schema>(standard: T, extras: PropertyChecklistExtrasValue | null, facts: PropertyForRules | null, jobType: string): T {
  const standardSections = sectionsOf(standard);
  const hidden = new Set(extras?.hiddenFieldIds[jobType] ?? []);
  const tasks = activeTasksFor(extras?.tasks ?? [], jobType);
  const amenity = amenitySections(jobType, facts, standardSections);
  const own: SchemaSection[] = tasks.length > 0
    ? [{ id: PROPERTY_TASK_SECTION_ID, title: "At this property", description: "Tasks set for this property.", fields: tasks.map(propertyTaskField) }]
    : [];
  const sections = [...standardSections, ...amenity.map(({ origin: _origin, ...section }) => section)]
    .map((section) => ({ ...section, fields: withoutHidden(section.fields, hidden) }))
    .filter((section) => section.fields.length > 0);
  return { ...standard, sections: [...sections, ...own] };
}

function previewItems(fields: unknown, origin: ChecklistItemOrigin, hidden: ReadonlySet<string>): PreviewItem[] {
  if (!Array.isArray(fields)) return [];
  return (fields as SchemaField[])
    .filter((field) => field && typeof field.id === "string")
    .map((field) => ({
      id: field.id as string,
      label: String(field.label ?? field.id),
      type: String(field.type ?? "checkbox"),
      origin,
      hidden: hidden.has(field.id as string),
      hideable: origin !== "property" && isHideable(field),
    }));
}

/** The same build for a person to read: every item, hidden ones marked. */
export function previewLiveChecklist(standard: Schema | null, extras: PropertyChecklistExtrasValue | null, facts: PropertyForRules | null, jobType: string): PreviewSection[] {
  const hidden = new Set(extras?.hiddenFieldIds[jobType] ?? []);
  const standardSections = sectionsOf(standard);
  const tasks = activeTasksFor(extras?.tasks ?? [], jobType);
  const out: PreviewSection[] = [
    ...standardSections.map((section) => ({ id: String(section.id ?? ""), title: sectionName(section) || "Section", origin: "standard" as const, items: previewItems(section.fields, "standard", hidden) })),
    ...amenitySections(jobType, facts, standardSections).map((section) => ({ id: String(section.id), title: String(section.title), origin: "amenity" as const, items: previewItems(section.fields, "amenity", hidden) })),
  ];
  if (tasks.length > 0) {
    out.push({ id: PROPERTY_TASK_SECTION_ID, title: "At this property", origin: "property", items: tasks.map((task) => ({ id: propertyTaskFieldId(task.id), label: task.label, type: "checkbox", origin: "property" as const, hidden: false, hideable: false })) });
  }
  return out.filter((section) => section.items.length > 0);
}

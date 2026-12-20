import "server-only";
/**
 * Server side of the live checklist build: the property page's view (which
 * form a job type gets here and what is in it) and the save of the property's
 * own tasks and hidden items. Saves are guarded by `revision` so two people
 * editing at once cannot overwrite each other.
 */
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { getAppSettings } from "@/lib/settings";
import { resolveJobFormTemplate } from "@/lib/forms/resolve-job-template";
import { SERVICE_JOB_TYPES, serviceLabel } from "@/lib/services/profile";
import {
  MAX_PROPERTY_TASKS,
  previewLiveChecklist,
  readExtras,
  sanitizeHiddenFieldIds,
  sanitizePropertyTasks,
  type PreviewSection,
  type PropertyChecklistExtrasValue,
  type PropertyTask,
} from "./live-build";

export const PROPERTY_FACT_SELECT = {
  hasBalcony: true,
  bedrooms: true,
  bathrooms: true,
  laundryEnabled: true,
  inventoryEnabled: true,
  sofaBedCount: true,
  features: true,
} as const;

/**
 * own-copy: the property has its own form copy for this type (older setup);
 * live: built from the standard form with this property's extras;
 * standard: the standard form as it is (no extras saved yet);
 * none: nothing published for this type, so jobs have no checklist.
 */
export type PropertyChecklistSource = "own-copy" | "live" | "standard" | "none";

export type PropertyChecklistView = {
  propertyId: string;
  extras: PropertyChecklistExtrasValue | null;
  jobTypes: { jobType: string; label: string; jobsAtProperty: number }[];
  selected: {
    jobType: string;
    label: string;
    source: PropertyChecklistSource;
    template: { id: string; name: string; version: number } | null;
    sections: PreviewSection[];
  };
};

export class ChecklistExtrasConflict extends Error {
  constructor() {
    super("This property's checklist was changed by someone else. Reload to see the latest, then make your change again.");
  }
}

function sourceFor(resolutionSource: string, hasExtras: boolean): PropertyChecklistSource {
  if (resolutionSource === "property_override") return "own-copy";
  if (resolutionSource === "global_latest") return hasExtras ? "live" : "standard";
  return "none";
}

export async function loadPropertyChecklistView(propertyId: string, requestedJobType: string | null): Promise<PropertyChecklistView | null> {
  const property = await db.property.findUnique({
    where: { id: propertyId },
    select: { id: true, ...PROPERTY_FACT_SELECT, checklistExtras: { select: { tasks: true, hiddenFieldIds: true, revision: true } } },
  });
  if (!property) return null;
  const extras = readExtras(property.checklistExtras);
  const counts = await db.job.groupBy({ by: ["jobType"], where: { propertyId }, _count: { _all: true } });
  const countOf = new Map(counts.map((row) => [String(row.jobType), row._count._all]));
  const jobTypes = SERVICE_JOB_TYPES.map((jobType) => ({ jobType, label: serviceLabel(jobType), jobsAtProperty: countOf.get(jobType) ?? 0 }));
  const mostUsed = [...jobTypes].sort((a, b) => b.jobsAtProperty - a.jobsAtProperty)[0];
  const jobType = requestedJobType && (SERVICE_JOB_TYPES as readonly string[]).includes(requestedJobType)
    ? requestedJobType
    : mostUsed && mostUsed.jobsAtProperty > 0 ? mostUsed.jobType : "AIRBNB_TURNOVER";

  const [templates, settings] = await Promise.all([
    db.formTemplate.findMany({
      where: { serviceType: jobType as never, isActive: true },
      select: { id: true, name: true, version: true, serviceType: true, isActive: true, isJobScoped: true, publishedAt: true, updatedAt: true, createdAt: true, schema: true },
    }),
    getAppSettings(),
  ]);
  const resolution = resolveJobFormTemplate({ jobType, propertyId, jobTemplateId: null, overrides: settings.propertyFormTemplateOverrides, templates });
  const source = sourceFor(resolution.source, extras !== null);
  const template = resolution.template;
  const schema = (template?.schema ?? null) as Record<string, unknown> | null;
  const sections = !template
    ? []
    : source === "own-copy"
      ? previewLiveChecklist(schema, null, null, jobType)
      : previewLiveChecklist(schema, extras, property, jobType);
  return {
    propertyId,
    extras,
    jobTypes,
    selected: {
      jobType,
      label: serviceLabel(jobType),
      source,
      template: template ? { id: template.id, name: template.name, version: template.version } : null,
      sections,
    },
  };
}

export type ExtrasSaveInput = {
  /** The revision the editor loaded; null when the property had no extras yet. */
  revision: number | null;
  tasks: { id: string; label: string; instructions?: string | null; requiresPhoto?: boolean; jobTypes?: string[] }[];
  hiddenFieldIds: Record<string, string[]>;
  /**
   * Checklist suggestions the office used for this draft (step 5). They become
   * ACCEPTED in the same transaction as the save; only this property's pending
   * ones count, others are ignored.
   */
  acceptedSuggestionIds?: string[];
};

/**
 * Merge the editor's active task list into the stored one: kept tasks keep
 * their creation time, tasks missing from the list get a removal tombstone,
 * new ids are added. Pure, so the tombstone rule is unit-tested.
 */
export function mergeTasks(stored: readonly PropertyTask[], incoming: ExtrasSaveInput["tasks"], now: Date): PropertyTask[] {
  const nowIso = now.toISOString();
  const cleanIncoming = sanitizePropertyTasks(incoming.map((task) => ({ ...task, createdAt: nowIso, removedAt: null })));
  const incomingById = new Map(cleanIncoming.map((task) => [task.id, task]));
  const merged: PropertyTask[] = stored.map((task) => {
    const next = incomingById.get(task.id);
    if (!next) return task.removedAt ? task : { ...task, removedAt: nowIso };
    // A removed id stays removed: it is never brought back under the same id.
    if (task.removedAt) return task;
    return { ...next, createdAt: task.createdAt, removedAt: null };
  });
  const storedIds = new Set(stored.map((task) => task.id));
  for (const task of cleanIncoming) if (!storedIds.has(task.id)) merged.push(task);
  return merged;
}

export async function savePropertyChecklistExtras(
  propertyId: string,
  input: ExtrasSaveInput,
  actorUserId: string,
  options: { actorRole?: string | null } = {},
): Promise<PropertyChecklistExtrasValue> {
  if (input.tasks.length > MAX_PROPERTY_TASKS) throw new Error(`A property can have up to ${MAX_PROPERTY_TASKS} tasks.`);
  const hidden = sanitizeHiddenFieldIds(input.hiddenFieldIds);
  return db.$transaction(async (tx) => {
    const property = await tx.property.findUnique({ where: { id: propertyId }, select: { id: true } });
    if (!property) throw new Error("Property not found.");
    const current = await tx.propertyChecklistExtras.findUnique({ where: { propertyId } });
    const now = new Date();
    let saved;
    if (!current) {
      if (input.revision !== null) throw new ChecklistExtrasConflict();
      const tasks = mergeTasks([], input.tasks, now);
      try {
        saved = await tx.propertyChecklistExtras.create({
          data: { propertyId, tasks: tasks as unknown as Prisma.InputJsonValue, hiddenFieldIds: hidden, revision: 1, updatedById: actorUserId },
        });
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") throw new ChecklistExtrasConflict();
        throw err;
      }
    } else {
      if (input.revision !== current.revision) throw new ChecklistExtrasConflict();
      const tasks = mergeTasks(sanitizePropertyTasks(current.tasks), input.tasks, now);
      const updated = await tx.propertyChecklistExtras.updateMany({
        where: { propertyId, revision: current.revision },
        data: { tasks: tasks as unknown as Prisma.InputJsonValue, hiddenFieldIds: hidden, revision: current.revision + 1, updatedById: actorUserId },
      });
      if (updated.count !== 1) throw new ChecklistExtrasConflict();
      saved = await tx.propertyChecklistExtras.findUniqueOrThrow({ where: { propertyId } });
    }
    await tx.auditLog.create({
      data: {
        userId: actorUserId,
        action: "PROPERTY_CHECKLIST_EXTRAS_SAVED",
        entity: "Property",
        entityId: propertyId,
        before: current ? ({ tasks: current.tasks, hiddenFieldIds: current.hiddenFieldIds, revision: current.revision } as Prisma.InputJsonValue) : Prisma.JsonNull,
        after: { tasks: saved.tasks, hiddenFieldIds: saved.hiddenFieldIds, revision: saved.revision } as Prisma.InputJsonValue,
      },
    });
    const acceptedIds = Array.from(new Set(input.acceptedSuggestionIds ?? []));
    if (acceptedIds.length > 0) {
      await tx.checklistSuggestion.updateMany({
        where: { id: { in: acceptedIds }, propertyId, status: "PENDING" },
        data: { status: "ACCEPTED", decidedById: actorUserId, decidedByRole: options.actorRole ?? null, decidedAt: now },
      });
    }
    return readExtras(saved)!;
  });
}

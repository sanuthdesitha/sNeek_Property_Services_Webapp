import "server-only";
/**
 * Server side of "Switch to standard + extras" (step 5, 2026-12-19): the
 * difference view for one job type at a property that uses its own form copy,
 * the switch itself, and its undo.
 *
 * The switch saves the chosen extras (revision-guarded, audited by the extras
 * save), archives the own copy when no other property uses it, then removes
 * the property's override for that job type under the settings lock. The
 * archive comes first: an active copy no property points at would become the
 * newest "standard" form for every property (pickGlobalDefaultTemplate), and
 * an archived copy leaves the property on the live build even if the
 * override removal then fails. The copy is never deleted: Undo points the job
 * type back at it and only then makes it active again. Refused while a job of
 * that type at the property is under way, so a cleaner's saved answers are
 * never read against a different form mid-clean.
 */
import { JobStatus, type JobType } from "@prisma/client";
import { db } from "@/lib/db";
import { getAppSettings, saveAppSettings } from "@/lib/settings";
import { getJobReference } from "@/lib/jobs/job-number";
import { resolveJobFormTemplate, pickGlobalDefaultTemplate, collectPropertyScopedTemplateIds } from "@/lib/forms/resolve-job-template";
import { SERVICE_JOB_TYPES, serviceLabel } from "@/lib/services/profile";
import { readExtras, MAX_PROPERTY_TASKS } from "./live-build";
import { PROPERTY_FACT_SELECT, savePropertyChecklistExtras } from "./live-build-service";
import { compareCopyWithLive, extrasAfterMove, type MoveChoices, type MoveDifference } from "./move-to-live";

/** Work has started: the cleaner's answers belong to the form they opened. */
const STARTED_STATUSES: JobStatus[] = [JobStatus.EN_ROUTE, JobStatus.IN_PROGRESS, JobStatus.PAUSED, JobStatus.WAITING_CONTINUATION_APPROVAL];

export class MoveToLiveError extends Error {
  constructor(message: string, readonly status: number, readonly code: "NOT_FOUND" | "NOT_OWN_COPY" | "NO_STANDARD" | "STALE" | "JOB_STARTED" | "INVALID") {
    super(message);
  }
}

type TemplateRef = { id: string; name: string; version: number };

export type MoveToLiveView = {
  propertyId: string;
  jobType: string;
  label: string;
  ownCopy: TemplateRef;
  standard: TemplateRef;
  /** The extras revision the choices were made against (null: none saved yet). */
  revision: number | null;
  difference: MoveDifference;
  /** Jobs of this type at the property already under way (the switch waits for them). */
  startedJobs: string[];
};

function isServiceJobType(value: string | null | undefined): value is string {
  return Boolean(value) && (SERVICE_JOB_TYPES as readonly string[]).includes(value!);
}

export async function loadMoveToLiveView(propertyId: string, jobType: string | null): Promise<MoveToLiveView> {
  if (!isServiceJobType(jobType)) throw new MoveToLiveError("Choose a job type.", 400, "INVALID");
  const property = await db.property.findUnique({
    where: { id: propertyId },
    select: { id: true, ...PROPERTY_FACT_SELECT, checklistExtras: { select: { tasks: true, hiddenFieldIds: true, revision: true } } },
  });
  if (!property) throw new MoveToLiveError("Property not found.", 404, "NOT_FOUND");
  const [settings, templates, started] = await Promise.all([
    getAppSettings(),
    db.formTemplate.findMany({
      where: { serviceType: jobType as JobType, isActive: true },
      select: { id: true, name: true, version: true, serviceType: true, isActive: true, isJobScoped: true, publishedAt: true, updatedAt: true, createdAt: true, schema: true },
    }),
    db.job.findMany({
      where: { propertyId, jobType: jobType as JobType, status: { in: STARTED_STATUSES } },
      select: { id: true, jobNumber: true },
      orderBy: { scheduledDate: "asc" },
      take: 10,
    }),
  ]);
  const overrides = settings.propertyFormTemplateOverrides;
  const resolution = resolveJobFormTemplate({ jobType, propertyId, jobTemplateId: null, overrides, templates });
  if (resolution.source !== "property_override" || !resolution.template) {
    throw new MoveToLiveError(`${serviceLabel(jobType)} at this property already uses the standard checklist.`, 409, "NOT_OWN_COPY");
  }
  const standard = pickGlobalDefaultTemplate(templates, jobType, collectPropertyScopedTemplateIds(overrides));
  if (!standard) throw new MoveToLiveError(`No standard ${serviceLabel(jobType)} checklist is published, so there is nothing to switch to.`, 409, "NO_STANDARD");
  const extras = readExtras(property.checklistExtras);
  const ownCopy = resolution.template;
  return {
    propertyId,
    jobType,
    label: serviceLabel(jobType),
    ownCopy: { id: ownCopy.id, name: ownCopy.name, version: ownCopy.version },
    standard: { id: standard.id, name: standard.name, version: standard.version },
    revision: extras?.revision ?? null,
    difference: compareCopyWithLive(ownCopy.schema, standard.schema as Record<string, unknown>, extras, property, jobType),
    startedJobs: started.map((job) => getJobReference(job)),
  };
}

export type MoveToLiveInput = MoveChoices & {
  jobType: string;
  /** The own copy the person reviewed. */
  ownTemplateId: string;
  /** The extras revision the person reviewed. */
  revision: number | null;
};

export type MoveToLiveResult = { jobType: string; ownTemplateId: string; keptTasks: number; notDoneHere: number; ownCopyArchived: boolean };

export async function moveToLive(propertyId: string, input: MoveToLiveInput, actorUserId: string): Promise<MoveToLiveResult> {
  const view = await loadMoveToLiveView(propertyId, input.jobType);
  if (view.ownCopy.id !== input.ownTemplateId || view.revision !== input.revision) {
    throw new MoveToLiveError("This property's checklist changed since you compared it. Compare again, then switch.", 409, "STALE");
  }
  if (view.startedJobs.length > 0) {
    throw new MoveToLiveError(`Wait until ${view.startedJobs.join(", ")} ${view.startedJobs.length === 1 ? "is" : "are"} submitted: work has started on the own copy.`, 409, "JOB_STARTED");
  }
  const current = await db.propertyChecklistExtras.findUnique({ where: { propertyId }, select: { tasks: true, hiddenFieldIds: true, revision: true } });
  const next = extrasAfterMove(readExtras(current), view.difference, input, input.jobType);
  if (next.tasks.length > MAX_PROPERTY_TASKS) {
    throw new MoveToLiveError(`A property can have up to ${MAX_PROPERTY_TASKS} tasks. Keep fewer items.`, 400, "INVALID");
  }
  await savePropertyChecklistExtras(propertyId, { revision: input.revision, tasks: next.tasks, hiddenFieldIds: next.hiddenFieldIds }, actorUserId);

  const keptTasks = next.tasks.length - (readExtras(current)?.tasks.filter((task) => !task.removedAt).length ?? 0);
  const notDoneHere = input.notDoneHere.filter((id) => view.difference.onlyInLive.some((item) => item.id === id)).length;
  const settings = await getAppSettings();
  const sharedWith = Object.entries(settings.propertyFormTemplateOverrides ?? {})
    .filter(([otherId, perProperty]) => otherId !== propertyId && Object.values(perProperty ?? {}).includes(input.ownTemplateId))
    .map(([otherId]) => otherId);
  const ownElsewhere = Object.entries(settings.propertyFormTemplateOverrides?.[propertyId] ?? {})
    .some(([otherType, templateId]) => otherType !== input.jobType && templateId === input.ownTemplateId);
  const archived = sharedWith.length === 0 && !ownElsewhere;
  if (archived) {
    await db.formTemplate.updateMany({ where: { id: input.ownTemplateId, isActive: true }, data: { isActive: false, archivedAt: new Date() } });
  }
  await saveAppSettings((settings) => {
    const all = { ...(settings.propertyFormTemplateOverrides ?? {}) };
    const forProperty = { ...(all[propertyId] ?? {}) };
    delete forProperty[input.jobType as JobType];
    if (Object.keys(forProperty).length > 0) all[propertyId] = forProperty;
    else delete all[propertyId];
    return { propertyFormTemplateOverrides: all };
  }, {
    guard: (settings) => {
      if (settings.propertyFormTemplateOverrides?.[propertyId]?.[input.jobType as JobType] !== input.ownTemplateId) {
        throw new MoveToLiveError("The property's own copy was changed meanwhile. Your tasks were saved; compare again before switching.", 409, "STALE");
      }
    },
  });
  await db.auditLog.create({
    data: {
      userId: actorUserId,
      action: "PROPERTY_CHECKLIST_MOVED_TO_LIVE",
      entity: "Property",
      entityId: propertyId,
      before: { jobType: input.jobType, ownTemplateId: input.ownTemplateId },
      after: { jobType: input.jobType, standardTemplateId: view.standard.id, keptTasks, notDoneHere, ownCopyArchived: archived },
    },
  });
  return { jobType: input.jobType, ownTemplateId: input.ownTemplateId, keptTasks, notDoneHere, ownCopyArchived: archived };
}

/**
 * Undo: point the job type back at the property's own copy, then make the
 * copy active again if the switch archived it (in that order, so the copy is
 * never active without a property pointing at it). Refused when the copy is
 * not a form of that type, or the job type already has another own copy.
 */
export async function undoMoveToLive(propertyId: string, jobType: string, ownTemplateId: string, actorUserId: string): Promise<void> {
  if (!isServiceJobType(jobType)) throw new MoveToLiveError("Choose a job type.", 400, "INVALID");
  const [property, template] = await Promise.all([
    db.property.findUnique({ where: { id: propertyId }, select: { id: true } }),
    db.formTemplate.findFirst({ where: { id: ownTemplateId, serviceType: jobType as JobType, isJobScoped: false }, select: { id: true, isActive: true, archivedAt: true } }),
  ]);
  if (!property) throw new MoveToLiveError("Property not found.", 404, "NOT_FOUND");
  if (!template) throw new MoveToLiveError("That own copy is not a form for this job type, so it cannot be restored.", 409, "STALE");
  if (!template.isActive) {
    // Only a copy THIS property's switch archived comes back; anything else archived stays archived.
    const move = await db.auditLog.findFirst({
      where: { action: "PROPERTY_CHECKLIST_MOVED_TO_LIVE", entity: "Property", entityId: propertyId, before: { path: ["ownTemplateId"], equals: ownTemplateId } },
      orderBy: { createdAt: "desc" },
      select: { after: true },
    });
    const archivedByMove = (move?.after as { ownCopyArchived?: unknown } | null)?.ownCopyArchived === true;
    if (!archivedByMove || !template.archivedAt) {
      throw new MoveToLiveError("That own copy was archived in Forms, not by this switch, so it cannot be restored here.", 409, "STALE");
    }
  }
  await saveAppSettings((settings) => {
    const all = { ...(settings.propertyFormTemplateOverrides ?? {}) };
    all[propertyId] = { ...(all[propertyId] ?? {}), [jobType]: ownTemplateId };
    return { propertyFormTemplateOverrides: all };
  }, {
    guard: (settings) => {
      const existing = settings.propertyFormTemplateOverrides?.[propertyId]?.[jobType as JobType];
      if (existing && existing !== ownTemplateId) throw new MoveToLiveError("This job type already uses another own copy.", 409, "STALE");
    },
  });
  if (!template.isActive) {
    await db.formTemplate.update({ where: { id: ownTemplateId }, data: { isActive: true, archivedAt: null } });
  }
  await db.auditLog.create({
    data: {
      userId: actorUserId,
      action: "PROPERTY_CHECKLIST_MOVE_UNDONE",
      entity: "Property",
      entityId: propertyId,
      after: { jobType, ownTemplateId, reactivated: !template.isActive },
    },
  });
}

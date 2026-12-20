import "server-only";
/**
 * Checklist learning suggestions, server side (step 5, 2026-12-20).
 *
 * - refreshChecklistSuggestions: records new rule-based proposals (repeated
 *   N/A, QA failures) for one job type at a property on the standard checklist
 *   (built live or plain). The unique (propertyId, evidenceKey) index means the
 *   same facts are never recorded twice, whatever their status.
 * - listChecklistSuggestions / dismissChecklistSuggestion: the office's view
 *   and its "Dismiss" (conditional on PENDING, audited).
 * - Accepting happens inside the checklist save (savePropertyChecklistExtras
 *   with acceptedSuggestionIds, live-build-service.ts), so a suggestion is only
 *   ACCEPTED when the change the office made from it is saved.
 * - suggestChecklistChange: a cleaner's own suggestion from a job they are
 *   assigned to, idempotent on (requestedById, requestKey), with an inbox note
 *   to the office.
 */
import { JobType, Prisma, Role, type ChecklistSuggestion } from "@prisma/client";
import { z } from "zod";
import { db } from "@/lib/db";
import { getAppSettings } from "@/lib/settings";
import { getJobReference } from "@/lib/jobs/job-number";
import { serviceLabel, SERVICE_JOB_TYPES } from "@/lib/services/profile";
import { enqueueNotificationIntent } from "@/lib/notifications/intent-store";
import { loadNotificationWording } from "@/lib/notifications/wording/render";
import { officeRecipients } from "@/lib/properties/amenities-server";
import { loadPropertyChecklistView, type PropertyChecklistView } from "./live-build-service";
import {
  findRepeatedNa,
  findRepeatedQaFailures,
  naKeyPrefix,
  naWhy,
  qaKeyPrefix,
  qaTaskProposal,
  qaWhy,
  NA_WINDOW,
  QA_WINDOW_DAYS,
  type HideCandidate,
} from "./suggestions";

export const CHECKLIST_SUGGESTION_WORDING_TYPE = "property.checklist_suggestion";
export const CHECKLIST_SUGGESTED_EVENT = "checklist_suggestion.suggested";

export class ChecklistSuggestionError extends Error {
  constructor(readonly status: number, message: string, readonly code: string) {
    super(message);
  }
}

export type ChecklistSuggestionView = {
  id: string;
  kind: ChecklistSuggestion["kind"];
  action: "HIDE" | "ADD_TASK";
  jobType: string;
  fieldId: string | null;
  label: string;
  instructions: string | null;
  requiresPhoto: boolean;
  why: string;
  createdAt: string;
};

function toView(row: ChecklistSuggestion): ChecklistSuggestionView {
  return {
    id: row.id,
    kind: row.kind,
    action: row.action === "HIDE" ? "HIDE" : "ADD_TASK",
    jobType: row.jobType,
    fieldId: row.fieldId,
    label: row.label,
    instructions: row.instructions,
    requiresPhoto: row.requiresPhoto,
    why: row.why,
    createdAt: row.createdAt.toISOString(),
  };
}

function isServiceJobType(value: string | null | undefined): value is JobType {
  return Boolean(value) && (SERVICE_JOB_TYPES as readonly string[]).includes(value!);
}

/** Standard and amenity items the property still asks for: what "Not done here" can apply to. */
export function hideCandidates(view: PropertyChecklistView): HideCandidate[] {
  return view.selected.sections.flatMap((section) =>
    section.items
      .filter((item) => item.origin !== "property" && item.hideable && !item.hidden)
      .map((item) => ({ id: item.id, label: item.label, section: section.title })),
  );
}

/** The newest decision per key prefix (accepted or dismissed). */
async function decisionsByPrefix(propertyId: string, prefix: string): Promise<Map<string, Date>> {
  const decided = await db.checklistSuggestion.findMany({
    where: { propertyId, evidenceKey: { startsWith: prefix }, status: { not: "PENDING" }, decidedAt: { not: null } },
    select: { evidenceKey: true, decidedAt: true },
  });
  const latest = new Map<string, Date>();
  for (const row of decided) {
    const itemPrefix = row.evidenceKey.slice(0, row.evidenceKey.lastIndexOf(":") + 1);
    const at = row.decidedAt!;
    if (!latest.has(itemPrefix) || latest.get(itemPrefix)! < at) latest.set(itemPrefix, at);
  }
  return latest;
}

async function pendingPrefixes(propertyId: string, jobType: string): Promise<Set<string>> {
  const pending = await db.checklistSuggestion.findMany({ where: { propertyId, jobType: jobType as JobType, status: "PENDING" }, select: { evidenceKey: true } });
  return new Set(pending.map((row) => row.evidenceKey.slice(0, row.evidenceKey.lastIndexOf(":") + 1)));
}

/**
 * Records new proposals for one job type. Properties still on their own form
 * copy get none: its items are not the standard ones the extras apply to.
 */
export async function refreshChecklistSuggestions(propertyId: string, jobType: string, now = new Date()): Promise<number> {
  if (!isServiceJobType(jobType)) return 0;
  const view = await loadPropertyChecklistView(propertyId, jobType);
  if (!view || (view.selected.source !== "live" && view.selected.source !== "standard")) return 0;
  const label = serviceLabel(jobType);
  const open = await pendingPrefixes(propertyId, jobType);
  const rows: Prisma.ChecklistSuggestionCreateManyInput[] = [];

  // Repeated N/A: the latest submission per job, newest first.
  const submissions = await db.formSubmission.findMany({
    where: { job: { propertyId, jobType } },
    orderBy: { createdAt: "desc" },
    take: NA_WINDOW * 6,
    select: { id: true, jobId: true, createdAt: true, data: true, job: { select: { id: true, jobNumber: true } } },
  });
  const seenJobs = new Set<string>();
  const perJob = submissions.filter((row) => (seenJobs.has(row.jobId) ? false : (seenJobs.add(row.jobId), true)));
  const naDecided = await decisionsByPrefix(propertyId, `na:${jobType}:`);
  const naFindings = findRepeatedNa(
    perJob.map((row) => ({ id: row.id, jobRef: getJobReference(row.job), createdAt: row.createdAt, data: row.data })),
    hideCandidates(view),
    (fieldId) => naDecided.get(naKeyPrefix(jobType, fieldId)) ?? null,
  );
  for (const finding of naFindings) {
    const prefix = naKeyPrefix(jobType, finding.fieldId);
    if (open.has(prefix)) continue;
    rows.push({
      propertyId, jobType, kind: "REPEATED_NA", action: "HIDE",
      evidenceKey: `${prefix}${finding.newestSubmissionId}`,
      fieldId: finding.fieldId, label: finding.label, why: naWhy(finding, label),
      evidence: { naCount: finding.naCount, considered: finding.considered, jobs: finding.jobRefs, section: finding.section },
    });
  }

  // QA failures by issue category.
  const since = new Date(now.getTime() - QA_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const [issues, settings] = await Promise.all([
    db.qaIssue.findMany({
      where: { propertyId, createdAt: { gte: since }, job: { jobType } },
      select: { id: true, category: true, description: true, createdAt: true, job: { select: { id: true, jobNumber: true } } },
    }),
    getAppSettings(),
  ]);
  const categoryLabels = new Map((settings.accountability?.issueCategories ?? []).map((row) => [row.key, row.label]));
  const qaDecided = await decisionsByPrefix(propertyId, `qa:${jobType}:`);
  const qaFindings = findRepeatedQaFailures(
    issues.map((row) => ({ id: row.id, category: row.category, description: row.description, createdAt: row.createdAt, jobRef: getJobReference(row.job) })),
    now,
    (category) => categoryLabels.get(category) ?? category.replace(/_/g, " "),
    (category) => qaDecided.get(qaKeyPrefix(jobType, category)) ?? null,
  );
  for (const finding of qaFindings) {
    const prefix = qaKeyPrefix(jobType, finding.category);
    if (open.has(prefix)) continue;
    const task = qaTaskProposal(finding);
    rows.push({
      propertyId, jobType, kind: "QA_FAILURES", action: "ADD_TASK",
      evidenceKey: `${prefix}${finding.newestIssueId}`,
      label: task.label, instructions: task.instructions, requiresPhoto: true, why: qaWhy(finding, label),
      evidence: { count: finding.count, category: finding.category, jobs: finding.jobRefs },
    });
  }

  if (rows.length === 0) return 0;
  const created = await db.checklistSuggestion.createMany({ data: rows, skipDuplicates: true });
  return created.count;
}

export async function listChecklistSuggestions(propertyId: string, jobType: string): Promise<ChecklistSuggestionView[]> {
  if (!isServiceJobType(jobType)) return [];
  const rows = await db.checklistSuggestion.findMany({
    where: { propertyId, jobType, status: "PENDING" },
    orderBy: [{ createdAt: "asc" }],
    take: 50,
  });
  return rows.map(toView);
}

export async function dismissChecklistSuggestion(propertyId: string, suggestionId: string, actor: { id: string; role: Role }): Promise<void> {
  const now = new Date();
  const updated = await db.checklistSuggestion.updateMany({
    where: { id: suggestionId, propertyId, status: "PENDING" },
    data: { status: "DISMISSED", decidedById: actor.id, decidedByRole: actor.role, decidedAt: now },
  });
  if (updated.count !== 1) {
    const row = await db.checklistSuggestion.findFirst({ where: { id: suggestionId, propertyId }, select: { status: true } });
    if (!row) throw new ChecklistSuggestionError(404, "Suggestion not found.", "NOT_FOUND");
    throw new ChecklistSuggestionError(409, "Someone already decided this suggestion.", "ALREADY_DECIDED");
  }
  await db.auditLog.create({
    data: { userId: actor.id, action: "CHECKLIST_SUGGESTION_DISMISSED", entity: "ChecklistSuggestion", entityId: suggestionId, after: { propertyId, role: actor.role } },
  });
}

// ── Cleaner suggestions ─────────────────────────────────────────────────────

const TEXT_MAX = 160;
const NOTE_MAX = 500;

export const suggestChecklistInput = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("ADD_TASK"),
    text: z.string().trim().min(3, "Say what should be added.").max(TEXT_MAX),
    note: z.string().trim().max(NOTE_MAX).optional(),
    requestKey: z.string().trim().min(8).max(80).regex(/^[A-Za-z0-9_-]+$/),
  }),
  z.object({
    action: z.literal("HIDE"),
    fieldId: z.string().trim().min(1).max(200),
    note: z.string().trim().max(NOTE_MAX).optional(),
    requestKey: z.string().trim().min(8).max(80).regex(/^[A-Za-z0-9_-]+$/),
  }),
]);
export type SuggestChecklistInput = z.infer<typeof suggestChecklistInput>;

export type CleanerChecklistSuggestView = {
  /** Items the cleaner can say are not needed here (empty on an own form copy). */
  items: HideCandidate[];
  sent: { id: string; action: "HIDE" | "ADD_TASK"; label: string; status: ChecklistSuggestion["status"]; createdAt: string }[];
};

async function jobFacts(jobId: string) {
  const job = await db.job.findUnique({ where: { id: jobId }, select: { id: true, jobNumber: true, jobType: true, propertyId: true, property: { select: { name: true } } } });
  if (!job) throw new ChecklistSuggestionError(404, "Job not found.", "NOT_FOUND");
  return job;
}

async function cleanerItems(propertyId: string, jobType: string): Promise<HideCandidate[]> {
  const view = await loadPropertyChecklistView(propertyId, jobType);
  if (!view || (view.selected.source !== "live" && view.selected.source !== "standard")) return [];
  return hideCandidates(view);
}

export async function loadCleanerChecklistSuggestView(jobId: string, userId: string): Promise<CleanerChecklistSuggestView> {
  const job = await jobFacts(jobId);
  const [items, sent] = await Promise.all([
    cleanerItems(job.propertyId, job.jobType),
    db.checklistSuggestion.findMany({
      where: { jobId, requestedById: userId, kind: "CLEANER" },
      orderBy: { createdAt: "desc" },
      take: 20,
      select: { id: true, action: true, label: true, status: true, createdAt: true },
    }),
  ]);
  return {
    items,
    sent: sent.map((row) => ({ id: row.id, action: row.action === "HIDE" ? "HIDE" : "ADD_TASK", label: row.label, status: row.status, createdAt: row.createdAt.toISOString() })),
  };
}

type SuggestOutcome = { outcome: "CREATED" | "ALREADY_OPEN" | "REPLAYED"; suggestion: ChecklistSuggestion; intentIds: string[] };

/** A cleaner's suggestion. A replay of the same request key returns the same row. */
export async function suggestChecklistChange(jobId: string, actor: { id: string; name?: string | null }, input: SuggestChecklistInput): Promise<SuggestOutcome> {
  try {
    return await sendCleanerSuggestion(jobId, actor, input);
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return sendCleanerSuggestion(jobId, actor, input);
    throw err;
  }
}

async function sendCleanerSuggestion(jobId: string, actor: { id: string; name?: string | null }, input: SuggestChecklistInput): Promise<SuggestOutcome> {
  const replay = await db.checklistSuggestion.findUnique({ where: { requestedById_requestKey: { requestedById: actor.id, requestKey: input.requestKey } } });
  if (replay) {
    const same = replay.jobId === jobId && replay.action === input.action && (input.action === "HIDE" ? replay.fieldId === input.fieldId : replay.label === input.text);
    if (!same) throw new ChecklistSuggestionError(409, "This request was already used for something else. Try again.", "KEY_REUSED");
    return { outcome: "REPLAYED", suggestion: replay, intentIds: [] };
  }
  const job = await jobFacts(jobId);
  let label: string;
  let fieldId: string | null = null;
  if (input.action === "HIDE") {
    const item = (await cleanerItems(job.propertyId, job.jobType)).find((candidate) => candidate.id === input.fieldId);
    if (!item) throw new ChecklistSuggestionError(409, "That item is no longer on this property's checklist.", "NOT_ON_CHECKLIST");
    label = item.label;
    fieldId = item.id;
    const open = await db.checklistSuggestion.findFirst({ where: { propertyId: job.propertyId, jobType: job.jobType, action: "HIDE", fieldId, status: "PENDING" } });
    if (open) return { outcome: "ALREADY_OPEN", suggestion: open, intentIds: [] };
  } else {
    label = input.text;
  }
  const jobRef = getJobReference(job);
  const note = input.note?.trim() || null;
  const why = `${actor.name || "A cleaner"} suggested this on ${jobRef}.${note ? ` Note: “${note}”.` : ""}`;

  return db.$transaction(async (tx) => {
    const suggestion = await tx.checklistSuggestion.create({
      data: {
        propertyId: job.propertyId,
        jobType: job.jobType,
        kind: "CLEANER",
        action: input.action,
        evidenceKey: `cleaner:${actor.id}:${input.requestKey}`,
        fieldId,
        label,
        requiresPhoto: false,
        why,
        evidence: { jobRef, note },
        jobId,
        requestedById: actor.id,
        requestKey: input.requestKey,
      },
    });
    await tx.auditLog.create({
      data: {
        userId: actor.id,
        jobId,
        action: "CHECKLIST_SUGGESTION_SENT",
        entity: "ChecklistSuggestion",
        entityId: suggestion.id,
        after: { action: input.action, fieldId, label, note } as Prisma.InputJsonValue,
      },
    });
    const wording = await loadNotificationWording(CHECKLIST_SUGGESTION_WORDING_TYPE);
    const text = wording.render("suggested", "INBOX", {
      cleanerName: actor.name || "A cleaner",
      propertyName: job.property.name || "the property",
      suggestion: input.action === "HIDE" ? `“${label}” is not needed there` : `add “${label}”`,
      jobNumber: jobRef,
      cleanerNoteSentence: note ? wording.line("cleaner-note", "INBOX", { note }, true) : "",
    });
    const intentIds: string[] = [];
    for (const recipient of await officeRecipients(tx, jobId)) {
      const intent = await enqueueNotificationIntent(tx, {
        version: 1,
        eventId: `${suggestion.id}:suggested`,
        eventKey: CHECKLIST_SUGGESTED_EVENT,
        entity: { type: "checklist_suggestion", id: suggestion.id },
        actorId: actor.id,
        recipient: { userId: recipient.userId, role: recipient.role, scope: { kind: "ENTITY", type: "JOB_OFFICE", id: jobId } },
        severity: "INFO",
        category: "approvals",
        transport: "INBOX",
        url: `/v2/admin/properties/${encodeURIComponent(job.propertyId)}?tab=forms`,
        subject: text.title,
        body: text.body,
        jobId,
      });
      intentIds.push(intent.id);
    }
    return { outcome: "CREATED" as const, suggestion, intentIds };
  });
}

import "server-only";
/**
 * The property's What's here: read, save, and cleaners' suggestions
 * (2026-12-16). The catalog and the pure rules are in ./amenities.ts.
 *
 * - A save writes only the keys it answers, merged over what is stored, and
 *   marks them confirmed. An approved checklist made with other answers is
 *   marked STALE so the office reviews it (its live forms keep working).
 * - A cleaner's suggestion is a record only. Accepting it is the office's
 *   save of that one answer; declining changes nothing.
 */
import { Prisma, PropertyAmenitySuggestionStatus, Role } from "@prisma/client";
import { z } from "zod";
import { db } from "@/lib/db";
import { getAppSettings } from "@/lib/settings";
import { parseAppliesWhen } from "@/lib/checklists/features";
import { deriveJobFormPropertyFacts, jobFormPropertySelect } from "@/lib/forms/job-form-property";
import { resolveJobFormTemplate } from "@/lib/forms/resolve-job-template";
import { isBalconyLikeTemplateNode, templateValuesEqual } from "@/lib/forms/visibility";
import { enqueueNotificationIntent } from "@/lib/notifications/intent-store";
import { loadNotificationWording } from "@/lib/notifications/wording/render";
import { authorizeEntityRecipient } from "@/lib/notifications/recipient-scopes";
import { jobTypeLabel } from "@/lib/qa/templates";
import {
  AMENITIES,
  amenityDef,
  amenityForFormFact,
  applyAmenityAnswers,
  isAmenityKey,
  readAmenityAnswers,
  type AmenityAnswer,
} from "./amenities";

type Tx = Prisma.TransactionClient;

export const AMENITY_WORDING_TYPE = "property.amenity_suggestion";
export const AMENITY_SUGGESTED_EVENT = "property_amenity_suggestion.suggested";
export const AMENITY_NOTE_MAX = 500;

export class AmenityError extends Error {
  constructor(public status: number, message: string, public code: string) {
    super(message);
  }
}

/* ── What each answer switches on ──────────────────────────────────────── */

export type AmenityUse = { kind: "form" | "checklist"; label: string; detail?: string };

export type FormSectionPreview = {
  title: string;
  /** shown, hidden, or hidden because its amenity is not answered. */
  state: "shown" | "hidden" | "unanswered";
  reason: string;
};

export type FormPreview = {
  jobType: string;
  jobTypeLabel: string;
  formName: string;
  /** "property" = chosen for this property only; "all" = the newest form for every property. */
  appliesTo: "property" | "all";
  sections: FormSectionPreview[];
  /** Sections with no show/hide rule: every clean has them. */
  alwaysShown: number;
};

type SchemaNode = { id?: unknown; label?: unknown; title?: unknown; conditional?: any; repeatBy?: unknown; sections?: unknown; fields?: unknown; children?: unknown };

function nodeName(node: SchemaNode): string {
  const text = typeof node.title === "string" && node.title.trim() ? node.title : typeof node.label === "string" ? node.label : String(node.id ?? "");
  return text.trim();
}

function childNodes(node: SchemaNode): SchemaNode[] {
  const out: SchemaNode[] = [];
  for (const key of ["fields", "children"] as const) {
    const list = node[key];
    if (Array.isArray(list)) out.push(...(list.filter((item) => item && typeof item === "object") as SchemaNode[]));
  }
  return out;
}

function sectionsOf(schema: unknown): SchemaNode[] {
  const sections = (schema as { sections?: unknown } | null)?.sections;
  return Array.isArray(sections) ? (sections.filter((item) => item && typeof item === "object") as SchemaNode[]) : [];
}

/** The amenity a node's show/hide rule depends on, if any (an explicit rule, or the balcony wording rule). */
function amenityOfNode(node: SchemaNode): string | null {
  const field = node.conditional && typeof node.conditional === "object" ? node.conditional.propertyField : undefined;
  if (typeof field === "string") return amenityForFormFact(field)?.key ?? null;
  if (isBalconyLikeTemplateNode(node as any)) return "balcony";
  return null;
}

function addUse(uses: Map<string, AmenityUse[]>, key: string, use: AmenityUse) {
  const list = uses.get(key) ?? [];
  if (!list.some((existing) => existing.kind === use.kind && existing.label === use.label)) list.push(use);
  uses.set(key, list);
}

function collectFormUses(uses: Map<string, AmenityUse[]>, formName: string, schema: unknown) {
  function visit(node: SchemaNode, sectionTitle: string, isSection: boolean) {
    const key = amenityOfNode(node);
    if (key) {
      const label = isSection ? `Form: ${nodeName(node)} section` : `Form: ${sectionTitle} › ${nodeName(node)}`;
      addUse(uses, key, { kind: "form", label, detail: formName });
    }
    for (const child of childNodes(node)) visit(child, sectionTitle, false);
  }
  for (const section of sectionsOf(schema)) visit(section, nodeName(section), true);
}

type PropertyFacts = Record<string, unknown>;

function previewForm(schema: unknown, facts: PropertyFacts, answers: Map<string, AmenityAnswer>) {
  const sections: FormSectionPreview[] = [];
  let alwaysShown = 0;
  for (const section of sectionsOf(schema)) {
    const title = nodeName(section);
    const conditional = section.conditional && typeof section.conditional === "object" ? section.conditional : null;
    const amenityKey = amenityOfNode(section);
    const repeatBy = section.repeatBy === "bedrooms" || section.repeatBy === "bathrooms" ? section.repeatBy : null;
    if (!conditional && !amenityKey) {
      if (repeatBy) {
        const count = facts[repeatBy];
        sections.push({ title: `${title} × ${typeof count === "number" ? count : "?"}`, state: "shown", reason: `${typeof count === "number" ? count : "Unknown"} ${repeatBy}` });
      } else alwaysShown += 1;
      continue;
    }
    if (conditional && typeof conditional.propertyField !== "string") {
      // Shown by an earlier answer in the form, not by the property.
      alwaysShown += 1;
      continue;
    }
    const def = amenityKey ? amenityDef(amenityKey) : undefined;
    const fact = conditional?.propertyField ?? "hasBalcony";
    const expected = conditional ? ("value" in conditional ? conditional.value : conditional.equals ?? true) : true;
    const met = templateValuesEqual(facts[fact], expected);
    const answer = def ? answers.get(def.key) : undefined;
    if (def && answer && answer.answer === null && !met) {
      sections.push({ title, state: "unanswered", reason: `${def.label}: not answered` });
      continue;
    }
    const reason = def
      ? `${def.label}: ${answer?.answer === null ? `${answer.stored ? "Yes" : "No"} (not confirmed)` : answer?.answer ? "Yes" : "No"}`
      : `${fact}: ${String(facts[fact] ?? "unknown")}`;
    sections.push({ title, state: met ? "shown" : "hidden", reason });
  }
  return { sections, alwaysShown };
}

/* ── Reading the page ──────────────────────────────────────────────────── */

export type AmenitySuggestionRow = {
  id: string;
  amenityKey: string;
  amenityLabel: string;
  suggestedValue: boolean;
  note: string | null;
  status: PropertyAmenitySuggestionStatus;
  createdAt: string;
  requestedByName: string;
  jobId: string | null;
  jobNumber: string | null;
  decidedAt: string | null;
  decidedByName: string | null;
};

export type AmenityOverview = {
  answers: AmenityAnswer[];
  uses: Record<string, AmenityUse[]>;
  confirmedAt: string | null;
  confirmedByName: string | null;
  sofaBedCount: number | null;
  forms: FormPreview[];
  suggestions: AmenitySuggestionRow[];
  checklistStatus: string | null;
};

const suggestionSelect = {
  id: true, amenityKey: true, suggestedValue: true, note: true, status: true, createdAt: true,
  requestedById: true, jobId: true, decidedAt: true, decidedById: true,
  job: { select: { jobNumber: true } },
} satisfies Prisma.PropertyAmenitySuggestionSelect;

type SuggestionRecord = Prisma.PropertyAmenitySuggestionGetPayload<{ select: typeof suggestionSelect }>;

async function nameMap(ids: Array<string | null | undefined>) {
  const unique = Array.from(new Set(ids.filter((id): id is string => Boolean(id))));
  if (unique.length === 0) return new Map<string, string>();
  const users = await db.user.findMany({ where: { id: { in: unique } }, select: { id: true, name: true, email: true } });
  return new Map(users.map((user) => [user.id, user.name || user.email || "Someone"]));
}

function toSuggestionRow(row: SuggestionRecord, names: Map<string, string>): AmenitySuggestionRow {
  return {
    id: row.id,
    amenityKey: row.amenityKey,
    amenityLabel: amenityDef(row.amenityKey)?.label ?? row.amenityKey,
    suggestedValue: row.suggestedValue,
    note: row.note,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    requestedByName: names.get(row.requestedById) ?? "A cleaner",
    jobId: row.jobId,
    jobNumber: row.job?.jobNumber ?? null,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    decidedByName: row.decidedById ? names.get(row.decidedById) ?? "Someone" : null,
  };
}

export async function loadAmenityOverview(propertyId: string): Promise<AmenityOverview | null> {
  const property = await db.property.findUnique({
    where: { id: propertyId },
    select: {
      ...jobFormPropertySelect,
      id: true,
      amenitiesConfirmed: true,
      amenitiesConfirmedAt: true,
      amenitiesConfirmedById: true,
      checklistProfile: { select: { status: true } },
    },
  });
  if (!property) return null;
  const answers = readAmenityAnswers(property);
  const answerMap = new Map(answers.map((row) => [row.key, row]));
  const facts: PropertyFacts = { ...property, ...deriveJobFormPropertyFacts(property) };

  const uses = new Map<string, AmenityUse[]>();
  const [settings, templates, modules] = await Promise.all([
    getAppSettings(),
    db.formTemplate.findMany({
      where: { isActive: true },
      select: { id: true, name: true, serviceType: true, isActive: true, version: true, publishedAt: true, updatedAt: true, createdAt: true, isJobScoped: true, schema: true },
    }),
    db.checklistModule.findMany({
      where: { isActive: true },
      select: { title: true, appliesWhen: true, items: { where: { isActive: true }, select: { label: true, appliesWhen: true } } },
    }),
  ]);

  const forms: FormPreview[] = [];
  const serviceTypes = Array.from(new Set(templates.map((template) => template.serviceType))).sort();
  for (const jobType of serviceTypes) {
    const resolution = resolveJobFormTemplate({ jobType, propertyId, overrides: settings.propertyFormTemplateOverrides, templates });
    const template = resolution.template;
    if (!template) continue;
    collectFormUses(uses, template.name, template.schema);
    const preview = previewForm(template.schema, facts, answerMap);
    forms.push({
      jobType,
      jobTypeLabel: jobTypeLabel(jobType as any),
      formName: template.name,
      appliesTo: resolution.source === "property_override" ? "property" : "all",
      ...preview,
    });
  }

  const checklistCounts = new Map<string, number>();
  function countRule(raw: unknown, weight: number) {
    const rule = parseAppliesWhen(raw);
    const key = rule?.feature ?? (rule?.propertyField === "hasBalcony" ? "balcony" : null);
    if (key && isAmenityKey(key)) checklistCounts.set(key, (checklistCounts.get(key) ?? 0) + weight);
  }
  for (const module of modules) {
    if (module.appliesWhen) countRule(module.appliesWhen, Math.max(1, module.items.length));
    for (const item of module.items) if (item.appliesWhen) countRule(item.appliesWhen, 1);
  }
  for (const [key, count] of Array.from(checklistCounts)) {
    addUse(uses, key, { kind: "checklist", label: `Checklist: ${count} task${count === 1 ? "" : "s"}` });
  }

  const suggestionRows = await db.propertyAmenitySuggestion.findMany({
    where: { propertyId, OR: [{ status: "PENDING" }, { decidedAt: { gte: new Date(Date.now() - 30 * 86_400_000) } }] },
    orderBy: { createdAt: "desc" },
    take: 50,
    select: suggestionSelect,
  });
  const names = await nameMap([property.amenitiesConfirmedById, ...suggestionRows.flatMap((row) => [row.requestedById, row.decidedById])]);

  return {
    answers,
    uses: Object.fromEntries(AMENITIES.map((def) => [def.key, uses.get(def.key) ?? []])),
    confirmedAt: property.amenitiesConfirmedAt?.toISOString() ?? null,
    confirmedByName: property.amenitiesConfirmedById ? names.get(property.amenitiesConfirmedById) ?? "Someone" : null,
    sofaBedCount: typeof property.sofaBedCount === "number" ? property.sofaBedCount : null,
    forms,
    suggestions: suggestionRows.map((row) => toSuggestionRow(row, names)),
    checklistStatus: property.checklistProfile?.status ?? null,
  };
}

/* ── Saving answers ────────────────────────────────────────────────────── */

export const saveAmenityAnswersInput = z.object({
  answers: z.record(z.string(), z.boolean()).refine((value) => Object.keys(value).length > 0, "Answer at least one line."),
});

export type AmenityActor = { id: string; role: Role | string };

async function writeAnswers(tx: Tx, propertyId: string, answers: Record<string, boolean>, actor: AmenityActor, action: string) {
  for (const key of Object.keys(answers)) {
    if (!isAmenityKey(key)) throw new AmenityError(400, `Unknown line "${key}".`, "UNKNOWN_AMENITY");
  }
  // Lock the row so two saves merge one after the other instead of overwriting.
  await tx.$queryRaw`SELECT "id" FROM "Property" WHERE "id" = ${propertyId} FOR UPDATE`;
  const property = await tx.property.findUnique({
    where: { id: propertyId },
    select: { features: true, hasBalcony: true, amenitiesConfirmed: true },
  });
  if (!property) throw new AmenityError(404, "Property not found.", "NOT_FOUND");
  const next = applyAmenityAnswers(property, answers);
  await tx.property.update({
    where: { id: propertyId },
    data: {
      features: next.features as Prisma.InputJsonValue,
      ...(next.hasBalcony === undefined ? {} : { hasBalcony: next.hasBalcony }),
      amenitiesConfirmed: next.confirmed,
      amenitiesConfirmedAt: new Date(),
      amenitiesConfirmedById: actor.id,
    },
  });
  if (next.changed.length > 0) {
    // The approved checklist form was generated from the old answers: ask for a review.
    await tx.propertyChecklistProfile.updateMany({ where: { propertyId, status: "APPROVED" }, data: { status: "STALE" } });
  }
  await tx.auditLog.create({
    data: {
      userId: actor.id,
      action,
      entity: "Property",
      entityId: propertyId,
      before: Object.fromEntries(next.changed.map((key) => [key, readAmenityAnswers(property).find((row) => row.key === key)?.stored ?? null])) as Prisma.InputJsonValue,
      after: { answers, changed: next.changed } as Prisma.InputJsonValue,
    },
  });
  return next;
}

export async function saveAmenityAnswers(propertyId: string, answers: Record<string, boolean>, actor: AmenityActor) {
  return db.$transaction((tx) => writeAnswers(tx, propertyId, answers, actor, "PROPERTY_AMENITIES_SAVE"));
}

/* ── Cleaners' suggestions ─────────────────────────────────────────────── */

export const suggestAmenityInput = z.object({
  amenityKey: z.string().refine(isAmenityKey, "Choose what is wrong."),
  value: z.boolean(),
  note: z.string().trim().max(AMENITY_NOTE_MAX).optional().nullable(),
  requestKey: z.string().trim().min(8).max(100).regex(/^[A-Za-z0-9_-]+$/),
});
export type SuggestAmenityInput = z.infer<typeof suggestAmenityInput>;

export async function officeRecipients(tx: Tx, jobId: string) {
  const candidates = await tx.user.findMany({
    where: { isActive: true, role: { in: [Role.ADMIN, Role.OPS_MANAGER] } },
    select: { id: true, role: true },
    orderBy: { id: "asc" },
  });
  const allowed: Array<{ userId: string; role: Role }> = [];
  for (const candidate of candidates) {
    const authorization = await authorizeEntityRecipient(tx, { userId: candidate.id, role: candidate.role, scope: { kind: "ENTITY", type: "JOB_OFFICE", id: jobId } });
    if (authorization.ok) allowed.push({ userId: candidate.id, role: candidate.role });
  }
  return allowed;
}

/** What the cleaner sees: each line with the office's answer, and what they already sent on this job. */
export async function loadCleanerAmenityView(jobId: string, userId: string) {
  const job = await db.job.findUnique({
    where: { id: jobId },
    select: { propertyId: true, property: { select: { features: true, hasBalcony: true, amenitiesConfirmed: true } } },
  });
  if (!job) throw new AmenityError(404, "Job not found.", "NOT_FOUND");
  const answers = readAmenityAnswers(job.property);
  const sent = await db.propertyAmenitySuggestion.findMany({
    where: { jobId, requestedById: userId },
    orderBy: { createdAt: "desc" },
    select: { id: true, amenityKey: true, suggestedValue: true, status: true, createdAt: true },
  });
  return {
    lines: answers.map((row) => ({ key: row.key, label: amenityDef(row.key)?.label ?? row.key, group: amenityDef(row.key)?.group ?? "INSIDE", office: row.answer })),
    sent: sent.map((row) => ({ ...row, createdAt: row.createdAt.toISOString(), amenityLabel: amenityDef(row.amenityKey)?.label ?? row.amenityKey })),
  };
}

/**
 * Sends a cleaner's suggestion. Two taps racing with the same request key
 * meet the unique (requestedById, requestKey) index: the loser reads the
 * winner's row and returns it as a replay, never a second row or a failure.
 */
export async function suggestAmenity(jobId: string, actor: { id: string; name?: string | null }, input: SuggestAmenityInput) {
  try {
    return await sendSuggestion(jobId, actor, input);
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return sendSuggestion(jobId, actor, input);
    throw err;
  }
}

async function sendSuggestion(jobId: string, actor: { id: string; name?: string | null }, input: SuggestAmenityInput) {
  return db.$transaction(async (tx) => {
    const replay = await tx.propertyAmenitySuggestion.findUnique({ where: { requestedById_requestKey: { requestedById: actor.id, requestKey: input.requestKey } } });
    if (replay) {
      if (replay.jobId !== jobId || replay.amenityKey !== input.amenityKey || replay.suggestedValue !== input.value) {
        throw new AmenityError(409, "This request was already used for something else. Try again.", "KEY_REUSED");
      }
      return { outcome: "REPLAYED" as const, suggestion: replay, intentIds: [] as string[] };
    }
    const job = await tx.job.findUnique({
      where: { id: jobId },
      select: { jobNumber: true, propertyId: true, property: { select: { name: true, features: true, hasBalcony: true, amenitiesConfirmed: true } } },
    });
    if (!job) throw new AmenityError(404, "Job not found.", "NOT_FOUND");
    const current = readAmenityAnswers(job.property).find((row) => row.key === input.amenityKey);
    if (current?.answer === input.value) {
      throw new AmenityError(409, `The office already has this as ${input.value ? "Yes" : "No"}.`, "ALREADY_SO");
    }
    const open = await tx.propertyAmenitySuggestion.findFirst({
      where: { propertyId: job.propertyId, amenityKey: input.amenityKey, suggestedValue: input.value, status: "PENDING" },
    });
    if (open) return { outcome: "ALREADY_OPEN" as const, suggestion: open, intentIds: [] as string[] };

    const suggestion = await tx.propertyAmenitySuggestion.create({
      data: {
        propertyId: job.propertyId,
        jobId,
        amenityKey: input.amenityKey,
        suggestedValue: input.value,
        note: input.note?.trim() || null,
        requestedById: actor.id,
        requestKey: input.requestKey,
      },
    });
    await tx.auditLog.create({
      data: {
        userId: actor.id,
        jobId,
        action: "PROPERTY_AMENITY_SUGGESTED",
        entity: "PropertyAmenitySuggestion",
        entityId: suggestion.id,
        after: { amenityKey: suggestion.amenityKey, value: suggestion.suggestedValue, note: suggestion.note } as Prisma.InputJsonValue,
      },
    });
    const label = amenityDef(input.amenityKey)?.label ?? input.amenityKey;
    const wording = await loadNotificationWording(AMENITY_WORDING_TYPE);
    const text = wording.render("suggested", "INBOX", {
      cleanerName: actor.name || "A cleaner",
      propertyName: job.property.name || "the property",
      suggestedAnswer: input.value ? "Yes" : "No",
      amenityLabel: label,
      jobNumber: job.jobNumber ?? jobId,
      cleanerNoteSentence: suggestion.note ? wording.line("cleaner-note", "INBOX", { note: suggestion.note }, true) : "",
    });
    const intentIds: string[] = [];
    for (const recipient of await officeRecipients(tx, jobId)) {
      const intent = await enqueueNotificationIntent(tx, {
        version: 1,
        eventId: `${suggestion.id}:suggested`,
        eventKey: AMENITY_SUGGESTED_EVENT,
        entity: { type: "property_amenity_suggestion", id: suggestion.id },
        actorId: actor.id,
        recipient: { userId: recipient.userId, role: recipient.role, scope: { kind: "ENTITY", type: "JOB_OFFICE", id: jobId } },
        severity: "INFO",
        category: "approvals",
        transport: "INBOX",
        url: `/v2/admin/properties/${encodeURIComponent(job.propertyId)}?tab=here`,
        subject: text.title,
        body: text.body,
        jobId,
      });
      intentIds.push(intent.id);
    }
    return { outcome: "CREATED" as const, suggestion, intentIds };
  });
}

export const decideSuggestionInput = z.object({ decision: z.enum(["ACCEPT", "DECLINE"]) });

export async function decideAmenitySuggestion(propertyId: string, suggestionId: string, decision: "ACCEPT" | "DECLINE", actor: AmenityActor) {
  return db.$transaction(async (tx) => {
    const suggestion = await tx.propertyAmenitySuggestion.findUnique({ where: { id: suggestionId } });
    if (!suggestion || suggestion.propertyId !== propertyId) throw new AmenityError(404, "Suggestion not found.", "NOT_FOUND");
    if (suggestion.status !== "PENDING") throw new AmenityError(409, "Someone already decided this suggestion. Reload to see it.", "ALREADY_DECIDED");
    const status = decision === "ACCEPT" ? PropertyAmenitySuggestionStatus.ACCEPTED : PropertyAmenitySuggestionStatus.DECLINED;
    const decided = { status, decidedById: actor.id, decidedByRole: String(actor.role), decidedAt: new Date() };
    const claimed = await tx.propertyAmenitySuggestion.updateMany({ where: { id: suggestionId, status: "PENDING" }, data: decided });
    if (claimed.count !== 1) throw new AmenityError(409, "Someone already decided this suggestion. Reload to see it.", "ALREADY_DECIDED");
    if (decision === "ACCEPT") {
      await writeAnswers(tx, propertyId, { [suggestion.amenityKey]: suggestion.suggestedValue }, actor, "PROPERTY_AMENITY_SUGGESTION_ACCEPTED");
      // Other cleaners who said the same are answered by the same decision.
      await tx.propertyAmenitySuggestion.updateMany({
        where: { propertyId, amenityKey: suggestion.amenityKey, suggestedValue: suggestion.suggestedValue, status: "PENDING" },
        data: decided,
      });
    } else {
      await tx.auditLog.create({
        data: {
          userId: actor.id,
          action: "PROPERTY_AMENITY_SUGGESTION_DECLINED",
          entity: "PropertyAmenitySuggestion",
          entityId: suggestionId,
          after: { amenityKey: suggestion.amenityKey, value: suggestion.suggestedValue } as Prisma.InputJsonValue,
        },
      });
    }
    return { status };
  });
}

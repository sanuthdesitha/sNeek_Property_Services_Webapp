import "server-only";
/**
 * Onboarding › Checklist step, live build (2026-12-19). Before activation the
 * property does not exist, so the preview runs against the survey: the
 * published standard form for a ticked job type, the amenity sections the
 * survey qualifies for, and the special requests as "At this property" tasks.
 * The reviewer's choices (items not done here, amenity corrections) are kept in
 * `adminOverrides.liveChecklist` / `adminOverrides.checklist.features` and
 * written to the property by the approval transaction.
 */
import { JobType, Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { FEATURE_DEFS, sanitizeFeatures, type PropertyFeatures } from "@/lib/checklists/features";
import { previewLiveChecklist, sanitizeHiddenFieldIds, type PreviewSection } from "@/lib/checklists/live-build";
import { resolveJobFormTemplate } from "@/lib/forms/resolve-job-template";
import { readFormMeta } from "@/lib/onboarding/form-meta";
import { serviceLabel } from "@/lib/services/profile";
import { onboardingFeatures, onboardingHiddenFieldIds, specialRequestTasks } from "./live-checklist";

export type SurveyLiveChecklistView = {
  surveyId: string;
  editable: boolean;
  revision: number;
  reviewedAt: string | null;
  features: PropertyFeatures;
  featureDefs: { key: string; label: string; group: string }[];
  hiddenFieldIds: Record<string, string[]>;
  jobTypes: { jobType: string; label: string }[];
  selected: {
    jobType: string;
    label: string;
    template: { id: string; name: string; version: number } | null;
    sections: PreviewSection[];
  } | null;
};

export class SurveyChecklistError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

type LiveChecklistOverride = { hiddenFieldIds: Record<string, string[]>; revision: number; reviewedAt: string | null };

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

export function readLiveChecklistOverride(adminOverrides: unknown): LiveChecklistOverride {
  const live = record(record(adminOverrides)?.liveChecklist);
  const revision = typeof live?.revision === "number" && Number.isInteger(live.revision) && live.revision >= 0 ? live.revision : 0;
  const reviewedAt = typeof live?.reviewedAt === "string" ? live.reviewedAt : null;
  return { hiddenFieldIds: onboardingHiddenFieldIds(record(adminOverrides) ?? {}), revision, reviewedAt };
}

/** Ticked job types in order (Cleaning types step), falling back to the saved answers. */
export function surveyJobTypes(adminOverrides: unknown, answerJobTypes: readonly string[]): string[] {
  const meta = readFormMeta(adminOverrides);
  const metaTypes = Array.isArray(meta.selectedJobTypes) ? (meta.selectedJobTypes as unknown[]) : [];
  const source = metaTypes.length > 0 ? metaTypes : answerJobTypes;
  const known = new Set<string>(Object.values(JobType));
  return Array.from(new Set(source.filter((value): value is string => typeof value === "string" && known.has(value))));
}

async function loadSurvey(surveyId: string) {
  return db.propertyOnboardingSurvey.findUnique({
    where: { id: surveyId },
    select: {
      id: true,
      status: true,
      adminOverrides: true,
      bedrooms: true,
      bathrooms: true,
      hasBalcony: true,
      appliances: { select: { applianceType: true, requiresClean: true } },
      laundryDetail: { select: { hasLaundry: true } },
      specialRequests: { select: { id: true, description: true, priority: true, area: true } },
      jobTypeAnswers: { select: { jobType: true } },
    },
  });
}

function editable(status: string): boolean {
  return status !== "APPROVED" && status !== "REJECTED";
}

/**
 * The preview for one job type. `draftFeatures` (the reviewer's unsaved
 * amenity choices) replaces the saved ones when given.
 */
export async function loadSurveyLiveChecklist(surveyId: string, requestedJobType: string | null, draftFeatures: PropertyFeatures | null): Promise<SurveyLiveChecklistView | null> {
  const survey = await loadSurvey(surveyId);
  if (!survey) return null;
  const overrides = record(survey.adminOverrides) ?? {};
  const scenarios = (readFormMeta(survey.adminOverrides).scenarios ?? {}) as Record<string, unknown>;
  const savedFeatures = onboardingFeatures(survey.appliances, scenarios.hasPets === true, record(overrides.checklist));
  const features = draftFeatures ?? savedFeatures;
  const live = readLiveChecklistOverride(survey.adminOverrides);
  const types = surveyJobTypes(survey.adminOverrides, survey.jobTypeAnswers.map((answer) => String(answer.jobType)));
  const jobType = requestedJobType && types.includes(requestedJobType) ? requestedJobType : types[0] ?? null;

  let selected: SurveyLiveChecklistView["selected"] = null;
  if (jobType) {
    const templates = await db.formTemplate.findMany({
      where: { serviceType: jobType as never, isActive: true },
      select: { id: true, name: true, version: true, serviceType: true, isActive: true, isJobScoped: true, publishedAt: true, updatedAt: true, createdAt: true, schema: true },
    });
    // No property yet, so no property override can apply: the standard form only.
    const resolution = resolveJobFormTemplate({ jobType, propertyId: survey.id, jobTemplateId: null, overrides: null, templates });
    const template = resolution.template;
    const facts = {
      hasBalcony: survey.hasBalcony ?? false,
      bedrooms: survey.bedrooms ?? 1,
      bathrooms: survey.bathrooms ?? 1,
      laundryEnabled: survey.laundryDetail?.hasLaundry ?? false,
      inventoryEnabled: false,
      sofaBedCount: 0,
      features,
    };
    const extras = { tasks: specialRequestTasks(survey.specialRequests, new Date(0)), hiddenFieldIds: live.hiddenFieldIds, revision: live.revision };
    selected = {
      jobType,
      label: serviceLabel(jobType),
      template: template ? { id: template.id, name: template.name, version: template.version } : null,
      sections: template ? previewLiveChecklist((template.schema ?? null) as Record<string, unknown> | null, extras, facts, jobType) : [],
    };
  }

  return {
    surveyId: survey.id,
    editable: editable(survey.status),
    revision: live.revision,
    reviewedAt: live.reviewedAt,
    features,
    featureDefs: FEATURE_DEFS.map((def) => ({ key: def.key, label: def.label, group: def.group })),
    hiddenFieldIds: live.hiddenFieldIds,
    jobTypes: types.map((value) => ({ jobType: value, label: serviceLabel(value) })),
    selected,
  };
}

export type SurveyChecklistSaveInput = {
  /** The revision the reviewer loaded. */
  revision: number;
  hiddenFieldIds: Record<string, string[]>;
  features: Record<string, boolean>;
};

/**
 * Save the reviewer's choices. Locks the survey row (as the workspace save
 * does) and keeps every other key of `adminOverrides`, including `formMeta`.
 */
export async function saveSurveyLiveChecklist(surveyId: string, input: SurveyChecklistSaveInput, actorUserId: string, now = new Date()): Promise<{ revision: number; reviewedAt: string }> {
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "PropertyOnboardingSurvey" WHERE "id" = ${surveyId} FOR UPDATE`;
    const survey = await tx.propertyOnboardingSurvey.findUnique({ where: { id: surveyId }, select: { id: true, status: true, adminOverrides: true } });
    if (!survey) throw new SurveyChecklistError(404, "This onboarding no longer exists.");
    if (!editable(survey.status)) {
      throw new SurveyChecklistError(409, survey.status === "APPROVED" ? "This onboarding is activated; change the checklist on the property instead." : "This onboarding was rejected and can no longer be changed.");
    }
    const current = readLiveChecklistOverride(survey.adminOverrides);
    if (input.revision !== current.revision) {
      throw new SurveyChecklistError(409, "Someone else saved this checklist. Reload to see their choices, then make your change again.");
    }
    const overrides = record(survey.adminOverrides) ?? {};
    const checklist = record(overrides.checklist) ?? {};
    const revision = current.revision + 1;
    const reviewedAt = now.toISOString();
    const next = {
      ...overrides,
      checklist: { ...checklist, features: sanitizeFeatures(input.features) },
      liveChecklist: { hiddenFieldIds: sanitizeHiddenFieldIds(input.hiddenFieldIds), revision, reviewedAt, reviewedById: actorUserId },
    };
    await tx.propertyOnboardingSurvey.update({ where: { id: surveyId }, data: { adminOverrides: next as unknown as Prisma.InputJsonValue } });
    return { revision, reviewedAt };
  });
}

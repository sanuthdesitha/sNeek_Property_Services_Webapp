/**
 * Checklist cover (2026-12-19): for each of the 17 job types, which job form a
 * new job of that type actually gets today, whether a draft is waiting, how
 * many properties use their own copy, and the size of the standard scope it can
 * be generated from. Pure: the API route loads the rows, this decides.
 *
 * "Live" uses the same rule the job runtime uses for a property without its own
 * copy (`pickGlobalDefaultTemplate`), so the cover never claims a type is
 * covered when jobs would in fact open with no checklist.
 */
import {
  collectPropertyScopedTemplateIds,
  compareTemplateRecency,
  pickGlobalDefaultTemplate,
  propertiesOverridingServiceType,
  type ResolvableFormTemplate,
  type TemplateOverridesMap,
} from "@/lib/forms/resolve-job-template";
import { SERVICE_JOB_TYPES, serviceLabel } from "@/lib/services/profile";
import type { ChecklistMap } from "@/lib/checklists/types";

export type CoverTemplate = ResolvableFormTemplate & {
  name: string;
  kind: string;
  archivedAt?: Date | string | null;
};

export type CoverTemplateRef = { id: string; name: string; version: number };

export type ChecklistCoverStatus = "live" | "draft" | "none";

export type ChecklistCoverRow = {
  jobType: string;
  label: string;
  status: ChecklistCoverStatus;
  /** The form new jobs of this type get (no property copy). */
  live: CoverTemplateRef | null;
  /** The newest unpublished draft of this type, if any. */
  draft: CoverTemplateRef | null;
  /** Properties that use their own copy for this type. */
  propertyCopies: number;
  /** Covered items in the standard scope; null when there is none to generate from. */
  standardItems: number | null;
  /** Jobs of this type in the counting window; null when not counted. */
  recentJobs: number | null;
  /**
   * The live form was built as another service's form (for example a Move-in
   * form filed under General clean). Shown as a note, never changed here.
   */
  filedFromKind: string | null;
};

/** The service a dedicated form kind was written for. CUSTOM fits any type. */
const KIND_SERVICE: Record<string, string> = {
  AIRBNB_TURNOVER: "AIRBNB_TURNOVER",
  END_OF_LEASE: "END_OF_LEASE",
  DEEP_CLEAN: "DEEP_CLEAN",
  REGULAR_MAINTENANCE: "GENERAL_CLEAN",
  POST_CONSTRUCTION: "POST_CONSTRUCTION",
  WINDOW: "WINDOW_CLEAN",
  CARPET: "CARPET_STEAM_CLEAN",
  COMMERCIAL: "COMMERCIAL_RECURRING",
  MOVE_IN: "MOVE_IN_CLEAN",
  OVEN: "SPECIAL_CLEAN",
};

const KIND_LABEL: Record<string, string> = {
  MOVE_IN: "Move-in",
  WINDOW: "Window",
  CARPET: "Carpet",
  COMMERCIAL: "Commercial",
  END_OF_LEASE: "End of lease",
  DEEP_CLEAN: "Deep clean",
  AIRBNB_TURNOVER: "Airbnb turnover",
  POST_CONSTRUCTION: "Post-construction",
  OVEN: "Oven",
};

export function standardItemCount(checklists: ChecklistMap, jobType: string): number | null {
  const checklist = checklists[jobType];
  if (!checklist) return null;
  const count = checklist.sections.reduce((total, section) => total + section.items.filter((item) => item.covered).length, 0);
  return count > 0 ? count : null;
}

function ref(template: CoverTemplate): CoverTemplateRef {
  return { id: template.id, name: template.name, version: template.version };
}

function misfiledKind(template: CoverTemplate | null, jobType: string): string | null {
  if (!template) return null;
  const home = KIND_SERVICE[template.kind];
  if (!home || home === jobType) return null;
  // A Regular maintenance or Oven form is a fair general fit; only flag the
  // kinds that describe a clearly different service.
  if (template.kind === "REGULAR_MAINTENANCE" || template.kind === "OVEN") return null;
  return KIND_LABEL[template.kind] ?? template.kind;
}

export function buildChecklistCover(input: {
  templates: readonly CoverTemplate[];
  overrides: TemplateOverridesMap | null | undefined;
  checklists: ChecklistMap;
  recentJobs: Record<string, number> | null;
}): ChecklistCoverRow[] {
  const current = input.templates.filter((template) => !template.archivedAt);
  const propertyScoped = collectPropertyScopedTemplateIds(input.overrides);

  return SERVICE_JOB_TYPES.map((jobType) => {
    const live = pickGlobalDefaultTemplate(current, jobType, propertyScoped);
    const drafts = current
      .filter((template) => !template.isActive && template.serviceType === jobType && !template.isJobScoped && !propertyScoped.has(template.id))
      .sort(compareTemplateRecency);
    const draft = drafts[0] ?? null;
    const status: ChecklistCoverStatus = live ? "live" : draft ? "draft" : "none";
    return {
      jobType,
      label: serviceLabel(jobType),
      status,
      live: live ? ref(live) : null,
      draft: draft ? ref(draft) : null,
      propertyCopies: propertiesOverridingServiceType(input.overrides, jobType).length,
      standardItems: standardItemCount(input.checklists, jobType),
      recentJobs: input.recentJobs ? input.recentJobs[jobType] ?? 0 : null,
      filedFromKind: misfiledKind(live, jobType),
    };
  });
}

export function coverSummary(rows: readonly ChecklistCoverRow[]): { live: number; total: number } {
  return { live: rows.filter((row) => row.status === "live").length, total: rows.length };
}

/**
 * Onboarding activation and the live checklist (2026-12-19). A new property no
 * longer gets its own form copies: its checklist is built live from the
 * published standard form for each job type, plus its amenities (from
 * `Property.features`) and its own tasks (`PropertyChecklistExtras`). This
 * module turns the survey into those two values; the approval transaction
 * writes them together with the property.
 */
import { featuresFromAppliances, sanitizeFeatures, type PropertyFeatures } from "@/lib/checklists/features";
import { sanitizeHiddenFieldIds, sanitizePropertyTasks, MAX_PROPERTY_TASKS, type PropertyTask } from "@/lib/checklists/live-build";

export type OnboardingSpecialRequest = { id?: string | null; description: string | null; area?: string | null; priority?: string | null };

/** Amenity features: appliances, pets, then the reviewer's explicit choices (which win). */
export function onboardingFeatures(
  appliances: Parameters<typeof featuresFromAppliances>[0],
  hasPets: boolean,
  checklistOverride: Record<string, unknown> | null,
): PropertyFeatures {
  return {
    ...featuresFromAppliances(appliances),
    ...(hasPets ? { petFriendly: true } : {}),
    ...sanitizeFeatures(checklistOverride?.features),
  };
}

/**
 * Special requests become the property's own tasks, for every job type.
 * HIGH and URGENT requests need a proof photo. Ids are stable per request.
 */
export function specialRequestTasks(requests: readonly OnboardingSpecialRequest[], now: Date): PropertyTask[] {
  const createdAt = now.toISOString();
  const raw = requests
    .filter((request) => typeof request.description === "string" && request.description.trim())
    .map((request, index) => {
      const description = request.description!.trim();
      const label = (request.area ? `${request.area}: ${description}` : description).slice(0, 160);
      const instructions = [
        request.priority && request.priority !== "NORMAL" ? `Priority: ${request.priority}` : null,
        request.area ? `Area: ${request.area}` : null,
        description.length > 160 || request.area ? description : null,
      ].filter(Boolean).join(" • ");
      return {
        id: `sr-${request.id || index}`,
        label,
        instructions: instructions || null,
        requiresPhoto: request.priority === "HIGH" || request.priority === "URGENT",
        jobTypes: [],
        createdAt,
        removedAt: null,
      };
    });
  return sanitizePropertyTasks(raw).slice(0, MAX_PROPERTY_TASKS);
}

/** Items the reviewer marked "Not done here" in the onboarding preview. */
export function onboardingHiddenFieldIds(overrides: Record<string, unknown>): Record<string, string[]> {
  const live = overrides.liveChecklist;
  if (!live || typeof live !== "object" || Array.isArray(live)) return {};
  return sanitizeHiddenFieldIds((live as Record<string, unknown>).hiddenFieldIds);
}

/** "No standard checklist is published for: …" or null when every type has one. */
export function uncoveredJobTypesWarning(uncovered: readonly string[]): string | null {
  if (uncovered.length === 0) return null;
  return `No standard checklist is published for: ${uncovered.map((jobType) => jobType.replace(/_/g, " ").toLowerCase()).join(", ")}. Jobs of these types open with no checklist until one is published in Forms.`;
}

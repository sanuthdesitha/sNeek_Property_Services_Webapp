/**
 * Guest-only exceptions (2026-12-18): "Excessive guest mess", "Guest
 * belongings left behind" and "Dirty sofa-bed linen" belong to short-stay
 * turnovers. On any other job type they are taken out of the "Report an
 * exception" list when the job's form is read; their evidence fields stay in
 * the schema and simply never open. Submitted forms keep the schema they were
 * submitted with, so history is unchanged.
 */
import { EXCEPTION_DEFS, REPORTED_EXCEPTIONS_FIELD_ID } from "@/lib/checklists/catalog";
import { isShortStay } from "@/lib/services/profile";

export const SHORT_STAY_EXCEPTION_KEYS = ["guest_mess", "guest_belongings", "dirty_sofa_linen"] as const;

const GUEST_LABELS = new Set(EXCEPTION_DEFS.filter((def) => (SHORT_STAY_EXCEPTION_KEYS as readonly string[]).includes(def.key)).map((def) => def.label));

type SchemaField = { id?: unknown; options?: unknown; [key: string]: unknown };
type SchemaSection = { fields?: unknown; [key: string]: unknown };

/** The schema with the guest-only exception options removed, unless the job is a short-stay turnover. */
export function withJobTypeExceptions<T>(schema: T, jobType: string | null | undefined): T {
  if (isShortStay(jobType)) return schema;
  const root = schema as { sections?: unknown } | null;
  if (!root || !Array.isArray(root.sections)) return schema;
  let changed = false;
  const sections = (root.sections as SchemaSection[]).map((section) => {
    if (!section || !Array.isArray(section.fields)) return section;
    const fields = (section.fields as SchemaField[]).map((field) => {
      if (!field || field.id !== REPORTED_EXCEPTIONS_FIELD_ID || !Array.isArray(field.options)) return field;
      const options = (field.options as unknown[]).filter((option) => !GUEST_LABELS.has(optionLabel(option)));
      if (options.length === field.options.length) return field;
      changed = true;
      return { ...field, options };
    });
    return { ...section, fields };
  });
  return changed ? ({ ...(root as object), sections } as T) : schema;
}

function optionLabel(option: unknown): string {
  if (typeof option === "string") return option;
  if (option && typeof option === "object") {
    const value = (option as { label?: unknown; value?: unknown }).label ?? (option as { value?: unknown }).value;
    return typeof value === "string" ? value : "";
  }
  return "";
}

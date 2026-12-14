import { publicUrl } from "@/lib/s3";

/**
 * A hiring application's résumé must be a file our own public upload route
 * stored (security review 2026-12-14): `public/hiring/<uuid>.<allowed ext>`.
 * The address is rebuilt from that key, so an application cannot carry a
 * link to another site for the office to open.
 */
const RESUME_KEY_PATTERN = /^public\/hiring\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|doc|docx|jpg|jpeg|png)$/;

export type CheckedResume = { resumeKey: string | null; resumeUrl: string | null };

export function checkedResume(rawKey: unknown): CheckedResume {
  const key = typeof rawKey === "string" ? rawKey.trim() : "";
  if (!RESUME_KEY_PATTERN.test(key)) return { resumeKey: null, resumeUrl: null };
  return { resumeKey: key, resumeUrl: publicUrl(key) };
}

/**
 * The form also puts the upload address in its answers (the file field). Any
 * answer equal to the address the browser sent is replaced by the checked
 * one, or emptied when there is none.
 */
export function answersWithCheckedResume(answers: Record<string, unknown>, sentUrl: unknown, resume: CheckedResume): Record<string, unknown> {
  const sent = typeof sentUrl === "string" ? sentUrl.trim() : "";
  const result: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(answers)) {
    const isResumeAnswer = field === "resumeUrl" || (sent.length > 0 && typeof value === "string" && value.trim() === sent);
    result[field] = isResumeAnswer ? resume.resumeUrl ?? "" : value;
  }
  return result;
}

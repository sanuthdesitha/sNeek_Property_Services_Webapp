/**
 * QA 48-hour clock reminders (pilot "QA fix reminders", 2026-11-28), the pure
 * decision. Plain module: no database, no React.
 *
 * A fix is owed while the issue's rectification status is open
 * (OPEN_RECTIFICATION_STATUSES) and its age counts from when the issue was
 * raised (lib/quality/fix-age.ts, the same rule as the Quality hub's
 * "over 48 h"). Two notices per issue, each at most once:
 *
 * - REMINDER_36H: a fix has been owed for 36 hours and is not overdue yet.
 *   Once the issue is past 48 hours this reminder is no longer useful and is
 *   not sent late (the overdue alert covers it).
 * - OVERDUE_48H: a fix has been owed for more than 48 hours.
 *
 * A notice whose moment came before the pilot was switched on (or its scope
 * last changed) is not sent, so switching the pilot on never floods inboxes
 * with alerts about old issues the Quality hub already shows as overdue.
 */
import { FIX_OVERDUE_HOURS, FIX_OVERDUE_MS } from "./fix-age";
import { isOpenRectification } from "./types";

export const FIX_REMINDER_HOURS = 36;
export const FIX_REMINDER_MS = FIX_REMINDER_HOURS * 3_600_000;

export const FIX_NOTICE_KINDS = ["REMINDER_36H", "OVERDUE_48H"] as const;
export type FixNoticeKind = (typeof FIX_NOTICE_KINDS)[number];

/** What the pipeline took for one notice (QaFixNotice.state). Queued is not delivered. */
export type FixNoticeState = "CLAIMED" | "IN_INBOX" | "QUEUED" | "NOT_QUEUED";

export type FixNoticeIssue = {
  rectificationStatus: string;
  createdAt: Date;
};

/** When a notice of this kind becomes due for an issue raised at `createdAt`. */
export function fixNoticeDueAt(kind: FixNoticeKind, createdAt: Date): Date {
  const offset = kind === "REMINDER_36H" ? FIX_REMINDER_MS : FIX_OVERDUE_MS;
  return new Date(createdAt.getTime() + offset);
}

/**
 * The notices due now for one issue (not counting ones already recorded).
 * `pilotOnSince` is when the pilot was last switched on or re-scoped; null
 * means no lower bound is known and nothing is sent (unknown is not "since
 * forever").
 */
export function dueFixNotices(issue: FixNoticeIssue, now: Date, pilotOnSince: Date | null): FixNoticeKind[] {
  if (!pilotOnSince || Number.isNaN(pilotOnSince.getTime())) return [];
  if (!isOpenRectification(issue.rectificationStatus)) return [];
  const raised = issue.createdAt.getTime();
  if (Number.isNaN(raised)) return [];
  const elapsed = now.getTime() - raised;
  const due: FixNoticeKind[] = [];
  const reminderAt = fixNoticeDueAt("REMINDER_36H", issue.createdAt);
  const overdueAt = fixNoticeDueAt("OVERDUE_48H", issue.createdAt);
  if (elapsed >= FIX_REMINDER_MS && elapsed <= FIX_OVERDUE_MS && reminderAt >= pilotOnSince) due.push("REMINDER_36H");
  if (elapsed > FIX_OVERDUE_MS && overdueAt >= pilotOnSince) due.push("OVERDUE_48H");
  return due;
}

/** The overall record for a notice from the per-person outcomes: never more than the pipeline took. */
export function fixNoticeState(outcomeStates: readonly string[]): Exclude<FixNoticeState, "CLAIMED"> {
  if (outcomeStates.includes("inbox_available")) return "IN_INBOX";
  if (outcomeStates.includes("queued")) return "QUEUED";
  return "NOT_QUEUED";
}

export const FIX_NOTICE_HOURS: Record<FixNoticeKind, number> = {
  REMINDER_36H: FIX_REMINDER_HOURS,
  OVERDUE_48H: FIX_OVERDUE_HOURS,
};

/** Wording part ids (lib/notifications/wording/definitions/qa-fix-reminder.ts). */
export function fixNoticePartId(kind: FixNoticeKind, audience: "cleaner" | "office"): string {
  return `${kind === "REMINDER_36H" ? "reminder" : "overdue"}-${audience}`;
}

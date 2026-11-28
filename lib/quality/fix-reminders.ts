import "server-only";
/**
 * QA 48-hour clock reminders (pilot "QA fix reminders", 2026-11-28): the
 * worker sweep (job `qa-fix-reminders`, every 30 minutes).
 *
 * - The pilot is decided at sweep time, per issue, for the issue's cleaner and
 *   property. Pilot off (or unreadable) → nothing is read or queued.
 * - Each notice (36 h reminder, 48 h overdue) goes once per issue: a
 *   QaFixNotice row (unique issue + kind) is committed before anything is
 *   queued. A send that throws removes its claim so the next sweep retries;
 *   the intent pipeline's own idempotency key (same event id, same words)
 *   keeps any intent already queued from being queued twice.
 * - Inbox only, chosen explicitly (`transports: ["INBOX"]`): never email, SMS
 *   or a device push, never clients. The cleaner and the office are separate
 *   scopes, re-checked when queued and at dispatch.
 * - The record says what the pipeline took (IN_INBOX / QUEUED / NOT_QUEUED),
 *   never "sent".
 * - Nothing about the issue changes: closing a fix is still the office's
 *   "Mark fixed" in Quality.
 */
import { Prisma, Role } from "@prisma/client";
import { db } from "@/lib/db";
import { getAppSettings } from "@/lib/settings";
import { loadPilotState } from "@/lib/pilots/state";
import { pilotSettingApplies } from "@/lib/pilots/registry";
import { sendOfficeNotification, type OfficeRecipient, type RecipientOutcome } from "@/lib/notifications/office-sends";
import { getNotificationTypeControls } from "@/lib/notifications/type-controls";
import { loadNotificationWording } from "@/lib/notifications/wording/render";
import { OPEN_RECTIFICATION_STATUSES } from "./types";
import { issueCategoryLabel } from "./rectify";
import { issueHubHref } from "./case-origin";
import { FIX_REMINDER_MS, dueFixNotices, fixNoticePartId, fixNoticeState, type FixNoticeKind } from "./fix-reminder-rules";

export const QA_FIX_REMINDER_TYPE = "job.qa_fix_reminder";
const EVENT_KEYS: Record<FixNoticeKind, string> = {
  REMINDER_36H: "qa_fix.reminder_36h",
  OVERDUE_48H: "qa_fix.overdue_48h",
};
/** Issues read per sweep (oldest due first); the rest wait for the next sweep. */
const SWEEP_LIMIT = 300;
const DESCRIPTION_MAX = 160;

export type QaFixSweepResult = {
  pilot: "off" | "on";
  checked: number;
  notices: number;
  failed: number;
};

type SweepIssue = {
  id: string;
  jobId: string;
  propertyId: string;
  cleanerId: string;
  category: string;
  description: string;
  rectificationStatus: string;
  createdAt: Date;
};

type NoticeContext = {
  wording: Awaited<ReturnType<typeof loadNotificationWording>>;
  settings: Awaited<ReturnType<typeof getAppSettings>>;
  disabledTransports: Awaited<ReturnType<typeof getNotificationTypeControls>>["disabledTransports"][string];
  office: OfficeRecipient[];
};

type OutcomeRecord = { userId: string; audience: "cleaner" | "office"; state: string; errorCode: string | null };

function shortDescription(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > DESCRIPTION_MAX ? `${flat.slice(0, DESCRIPTION_MAX - 1)}…` : flat;
}

/** Commit the one claim for this issue and notice; false when it already exists. */
async function claimNotice(issueId: string, kind: FixNoticeKind): Promise<string | null> {
  try {
    const row = await db.qaFixNotice.create({ data: { qaIssueId: issueId, kind, state: "CLAIMED" }, select: { id: true } });
    return row.id;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return null;
    throw error;
  }
}

async function sendNotice(issue: SweepIssue, kind: FixNoticeKind, context: NoticeContext): Promise<OutcomeRecord[]> {
  const [job, property, cleaner] = await Promise.all([
    db.job.findUnique({ where: { id: issue.jobId }, select: { jobNumber: true } }),
    db.property.findUnique({ where: { id: issue.propertyId }, select: { name: true } }),
    db.user.findUnique({ where: { id: issue.cleanerId }, select: { id: true, role: true, name: true, email: true } }),
  ]);
  const variables = {
    propertyName: property?.name ?? "the property",
    jobNumber: job?.jobNumber ?? "job",
    categoryLabel: issueCategoryLabel(context.settings, issue.category),
    cleanerName: cleaner?.name || cleaner?.email || "cleaner not recorded",
    description: shortDescription(issue.description),
  };
  const base = {
    typeKey: QA_FIX_REMINDER_TYPE,
    eventKey: EVENT_KEYS[kind],
    eventId: `qa-fix:${issue.id}:${kind}`,
    entity: { type: "QaIssue", id: issue.id },
    actorId: null,
    scopeId: () => issue.id,
    category: "jobs" as const,
    severity: kind === "OVERDUE_48H" ? ("ACTION" as const) : ("INFO" as const),
    jobId: issue.jobId,
    transports: ["INBOX" as const],
    respectsPreferences: true,
    disabledTransports: context.disabledTransports ?? [],
  };
  const records: OutcomeRecord[] = [];
  const keep = (audience: OutcomeRecord["audience"]) => (outcome: RecipientOutcome) =>
    records.push({ userId: outcome.userId, audience, state: outcome.state, errorCode: outcome.errorCode ?? null });

  if (cleaner) {
    const text = context.wording.render(fixNoticePartId(kind, "cleaner"), "INBOX", variables);
    const outcomes = await sendOfficeNotification({
      ...base,
      scopeType: "QA_ISSUE_CLEANER",
      url: "/v2/cleaner/quality",
      subject: text.title,
      body: text.body,
      recipients: [{ id: cleaner.id, role: cleaner.role, name: cleaner.name, email: cleaner.email }],
    });
    outcomes.forEach(keep("cleaner"));
  } else {
    records.push({ userId: issue.cleanerId, audience: "cleaner", state: "skipped", errorCode: "recipient_unavailable" });
  }

  if (context.office.length > 0) {
    const text = context.wording.render(fixNoticePartId(kind, "office"), "INBOX", variables);
    const outcomes = await sendOfficeNotification({
      ...base,
      scopeType: "QA_ISSUE_OFFICE",
      url: issueHubHref(issue.id),
      subject: text.title,
      body: text.body,
      recipients: context.office,
    });
    outcomes.forEach(keep("office"));
  }
  return records;
}

/**
 * The sweep. `now` is injectable for tests. Reads nothing beyond the pilot
 * state while the pilot is off.
 */
export async function sweepQaFixReminders(now: Date = new Date()): Promise<QaFixSweepResult> {
  const state = await loadPilotState(now.getTime());
  const setting = state.pilots["qa-fix-reminders"];
  if (!state.readable || setting.mode === "OFF" || !setting.onSince) return { pilot: "off", checked: 0, notices: 0, failed: 0 };
  const onSince = new Date(setting.onSince);
  if (Number.isNaN(onSince.getTime())) return { pilot: "off", checked: 0, notices: 0, failed: 0 };

  // A notice is due at 36 h at the earliest and never for a moment before the
  // pilot was switched on, so issues raised more than 48 h before that are out.
  const raisedAfter = new Date(onSince.getTime() - 48 * 3_600_000);
  const raisedBefore = new Date(now.getTime() - FIX_REMINDER_MS);
  const scoped = setting.mode === "SCOPED"
    ? { OR: [{ cleanerId: { in: setting.userIds } }, { propertyId: { in: setting.propertyIds } }] }
    : {};
  const issues: SweepIssue[] = await db.qaIssue.findMany({
    where: { rectificationStatus: { in: [...OPEN_RECTIFICATION_STATUSES] }, createdAt: { gte: raisedAfter, lte: raisedBefore }, ...scoped },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: SWEEP_LIMIT,
    select: { id: true, jobId: true, propertyId: true, cleanerId: true, category: true, description: true, rectificationStatus: true, createdAt: true },
  });
  if (issues.length === 0) return { pilot: "on", checked: 0, notices: 0, failed: 0 };

  const recorded = await db.qaFixNotice.findMany({ where: { qaIssueId: { in: issues.map((issue) => issue.id) } }, select: { qaIssueId: true, kind: true } });
  const done = new Set(recorded.map((row) => `${row.qaIssueId}:${row.kind}`));
  const work = issues.flatMap((issue) =>
    pilotSettingApplies(setting, { userId: issue.cleanerId, propertyId: issue.propertyId })
      ? dueFixNotices(issue, now, onSince).filter((kind) => !done.has(`${issue.id}:${kind}`)).map((kind) => ({ issue, kind }))
      : [],
  );
  if (work.length === 0) return { pilot: "on", checked: issues.length, notices: 0, failed: 0 };

  const [wording, settings, controls, officeUsers] = await Promise.all([
    loadNotificationWording(QA_FIX_REMINDER_TYPE),
    getAppSettings(),
    getNotificationTypeControls(),
    db.user.findMany({ where: { isActive: true, role: { in: [Role.ADMIN, Role.OPS_MANAGER] } }, select: { id: true, role: true, name: true, email: true }, orderBy: { id: "asc" } }),
  ]);
  const context: NoticeContext = { wording, settings, disabledTransports: controls.disabledTransports[QA_FIX_REMINDER_TYPE] ?? [], office: officeUsers };

  let notices = 0;
  let failed = 0;
  for (const { issue, kind } of work) {
    const claimId = await claimNotice(issue.id, kind);
    if (!claimId) continue;
    try {
      const outcomes = await sendNotice(issue, kind, context);
      await db.qaFixNotice.update({
        where: { id: claimId },
        data: { state: fixNoticeState(outcomes.map((outcome) => outcome.state)), outcomes: outcomes as unknown as Prisma.InputJsonValue },
      });
      notices += 1;
    } catch (error) {
      failed += 1;
      console.error("[qa-fix-reminders] notice could not be queued; the next sweep retries", { issueId: issue.id, kind, error });
      await db.qaFixNotice.delete({ where: { id: claimId } }).catch(() => undefined);
    }
  }
  return { pilot: "on", checked: issues.length, notices, failed };
}

import { JobAssignmentResponseStatus, JobType, Role } from "@prisma/client";
import { db } from "@/lib/db";
import { parseJobInternalNotes, serializeJobInternalNotes } from "@/lib/jobs/meta";
import { reserveJobNumber } from "@/lib/jobs/job-number";
import { getAppSettings } from "@/lib/settings";
import { assignPreferredCleanerIfAvailable } from "@/lib/jobs/preferred-cleaner";
import { resolveAssignmentPayRate } from "@/lib/finance/assignment-rate";
import { resolvePropertyCleanHours } from "@/lib/properties/clean-hours";
import { holdsRoleWhere } from "@/lib/auth/role-query";

const RECURRING_RULES_KEY = "recurring_job_rules_v1";

export interface RecurringJobRule {
  id: string;
  name: string;
  isActive: boolean;
  propertyId: string;
  jobType: JobType;
  daysOfWeek: number[]; // 0-6 (Sun-Sat)
  /**
   * 2 = every second week, counted from the week of startDate (2026-12-18,
   * fortnightly home cleans). Absent = every week, as every older rule.
   * Only kept with a startDate, which anchors the fortnight.
   */
  intervalWeeks?: 2;
  startDate?: string; // YYYY-MM-DD
  endDate?: string; // YYYY-MM-DD
  startTime?: string;
  dueTime?: string;
  estimatedHours?: number;
  notes?: string;
  assigneeIds: string[];
}

function sanitizeRule(input: unknown): RecurringJobRule | null {
  if (!input || typeof input !== "object") return null;
  const row = input as Record<string, unknown>;
  const id = typeof row.id === "string" && row.id.trim() ? row.id.trim() : null;
  const name = typeof row.name === "string" && row.name.trim() ? row.name.trim() : null;
  const propertyId = typeof row.propertyId === "string" && row.propertyId.trim() ? row.propertyId.trim() : null;
  const jobType =
    typeof row.jobType === "string" && Object.values(JobType).includes(row.jobType as JobType)
      ? (row.jobType as JobType)
      : null;
  if (!id || !name || !propertyId || !jobType) return null;

  const daysOfWeek = Array.isArray(row.daysOfWeek)
    ? Array.from(
        new Set(
          row.daysOfWeek
            .map((value) => Number(value))
            .filter((value) => Number.isInteger(value) && value >= 0 && value <= 6)
        )
      ).sort((a, b) => a - b)
    : [];
  if (daysOfWeek.length === 0) return null;

  const assigneeIds = Array.isArray(row.assigneeIds)
    ? Array.from(
        new Set(
          row.assigneeIds
            .filter((value): value is string => typeof value === "string")
            .map((value) => value.trim())
            .filter(Boolean)
        )
      )
    : [];

  const isDate = (value: unknown) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
  const fortnightly = Number(row.intervalWeeks) === 2 && isDate(row.startDate);
  const isTime = (value: unknown) => typeof value === "string" && /^\d{2}:\d{2}$/.test(value);
  const estimated = Number(row.estimatedHours);

  return {
    id,
    name,
    isActive: row.isActive !== false,
    propertyId,
    jobType,
    daysOfWeek,
    ...(fortnightly ? { intervalWeeks: 2 as const } : {}),
    startDate: isDate(row.startDate) ? (row.startDate as string) : undefined,
    endDate: isDate(row.endDate) ? (row.endDate as string) : undefined,
    startTime: isTime(row.startTime) ? (row.startTime as string) : undefined,
    dueTime: isTime(row.dueTime) ? (row.dueTime as string) : undefined,
    estimatedHours: Number.isFinite(estimated) && estimated > 0 ? estimated : undefined,
    notes: typeof row.notes === "string" && row.notes.trim() ? row.notes.trim() : undefined,
    assigneeIds,
  };
}

function sanitizeRules(input: unknown): RecurringJobRule[] {
  if (!Array.isArray(input)) return [];
  return input.map(sanitizeRule).filter((item): item is RecurringJobRule => Boolean(item));
}

function dateKey(value: Date) {
  return value.toISOString().slice(0, 10);
}

function toUtcDateOnly(key: string) {
  return new Date(`${key}T00:00:00.000Z`);
}

function addDays(date: Date, days: number) {
  const next = new Date(date.getTime());
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

function dayOfWeekUtc(date: Date) {
  return date.getUTCDay();
}

/** Whole weeks (Sunday to Saturday) from the week holding `from` to the week holding `to`. */
function weeksBetween(fromKey: string, toKey: string): number {
  const from = toUtcDateOnly(fromKey);
  const to = toUtcDateOnly(toKey);
  const fromSunday = addDays(from, -dayOfWeekUtc(from));
  const toSunday = addDays(to, -dayOfWeekUtc(to));
  return Math.round((toSunday.getTime() - fromSunday.getTime()) / (7 * 24 * 60 * 60 * 1000));
}

function matchesRuleDate(rule: RecurringJobRule, key: string) {
  if (rule.startDate && key < rule.startDate) return false;
  if (rule.endDate && key > rule.endDate) return false;
  if (rule.intervalWeeks === 2 && rule.startDate && weeksBetween(rule.startDate, key) % 2 !== 0) return false;
  return true;
}

/** The settings store, or the transaction an activation runs in. */
type RulesStore = Pick<typeof db, "appSetting">;

export async function getRecurringJobRules(store: RulesStore = db) {
  const row = await store.appSetting.findUnique({ where: { key: RECURRING_RULES_KEY } });
  return sanitizeRules(row?.value);
}

export async function saveRecurringJobRules(rules: RecurringJobRule[], store: RulesStore = db) {
  const cleaned = sanitizeRules(rules);
  await store.appSetting.upsert({
    where: { key: RECURRING_RULES_KEY },
    create: { key: RECURRING_RULES_KEY, value: cleaned as any },
    update: { value: cleaned as any },
  });
  return cleaned;
}

export async function upsertRecurringJobRule(rule: RecurringJobRule, store: RulesStore = db) {
  const rules = await getRecurringJobRules(store);
  const next = sanitizeRule(rule);
  if (!next) throw new Error("Invalid recurring rule.");
  const index = rules.findIndex((item) => item.id === next.id);
  if (index >= 0) {
    rules[index] = next;
  } else {
    rules.push(next);
  }
  return saveRecurringJobRules(rules, store);
}

export async function deleteRecurringJobRule(id: string) {
  const rules = await getRecurringJobRules();
  const next = rules.filter((item) => item.id !== id);
  await saveRecurringJobRules(next);
  return next.length !== rules.length;
}

export async function generateRecurringJobs(input: {
  startDate: string;
  endDate: string;
  ruleIds?: string[];
  actorUserId?: string;
}) {
  const start = toUtcDateOnly(input.startDate);
  const end = toUtcDateOnly(input.endDate);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) {
    throw new Error("Invalid date range.");
  }

  const [allRules, settings] = await Promise.all([getRecurringJobRules(), getAppSettings()]);
  if (!settings.recurringJobs.enabled) {
    return { created: 0, skipped: 0, reasons: ["Recurring job generation is disabled in settings."] };
  }

  const rules = allRules.filter((rule) => {
    if (!rule.isActive) return false;
    if (input.ruleIds && input.ruleIds.length > 0 && !input.ruleIds.includes(rule.id)) return false;
    return true;
  });
  if (rules.length === 0) return { created: 0, skipped: 0, reasons: ["No active recurring rules."] };

  const propertyIds = Array.from(new Set(rules.map((rule) => rule.propertyId)));
  const properties = await db.property.findMany({
    where: { id: { in: propertyIds }, isActive: true },
    // cleanerServiceRate rides along on a query we already make, so a recurring
    // job pays the same rate the admin assign route would have paid. The three
    // hours fields ride along for the same reason — see the fallback below.
    select: {
      id: true,
      name: true,
      isActive: true,
      cleanerServiceRate: true,
      assignedCleaningHours: true,
      cleaningDurationMinutes: true,
      accessInfo: true,
    },
  });
  const propertyMap = new Map(properties.map((property) => [property.id, property] as const));

  const existingJobs = await db.job.findMany({
    where: {
      propertyId: { in: propertyIds },
      scheduledDate: { gte: start, lte: addDays(end, 1) },
    },
    select: { id: true, propertyId: true, jobType: true, scheduledDate: true, startTime: true, internalNotes: true },
  });
  const plan = planRecurringOccurrences({ rules, activePropertyIds: new Set(propertyMap.keys()), existingJobs, start, end });

  const activeCleanerIds = new Set(
    (
      await db.user.findMany({
        where: { isActive: true, ...holdsRoleWhere(Role.CLEANER) },
        select: { id: true },
      })
    ).map((user) => user.id)
  );

  let created = 0;
  const skipped = plan.skipped;
  for (const occurrence of plan.occurrences) {
    const { rule, key } = occurrence;
    {
      const metaNotes = serializeJobInternalNotes({
        internalNoteText: rule.notes ?? "",
        tags: [`recurring:${rule.id}`, `recurring-name:${rule.name}`],
      });
      const jobNumber = await reserveJobNumber(db);
      const createdJob = await db.job.create({
        data: {
          jobNumber,
          propertyId: rule.propertyId,
          jobType: rule.jobType,
          status: "UNASSIGNED",
          scheduledDate: toUtcDateOnly(key),
          startTime: rule.startTime,
          dueTime: rule.dueTime,
          // Job.estimatedHours is the ONLY input to cleaner pay, and a rule is
          // allowed to carry none — which used to create a job worth nothing
          // and no error anywhere. The rule still wins when it has a value.
          estimatedHours:
            rule.estimatedHours ??
            resolvePropertyCleanHours(propertyMap.get(rule.propertyId) ?? {}) ??
            undefined,
          notes: rule.notes,
          internalNotes: metaNotes,
        },
        select: { id: true, jobType: true },
      });

      const assigneeIds = rule.assigneeIds.filter((id) => activeCleanerIds.has(id));
      if (assigneeIds.length > 0) {
        const changedAt = new Date();
        for (let index = 0; index < assigneeIds.length; index += 1) {
          const userId = assigneeIds[index];
          const payRate =
            resolveAssignmentPayRate({
              perCleanerRate: settings.cleanerJobHourlyRates?.[userId]?.[createdJob.jobType],
              propertyCleanerServiceRate: propertyMap.get(rule.propertyId)?.cleanerServiceRate,
            }) ?? undefined;
          await db.jobAssignment.upsert({
            where: { jobId_userId: { jobId: createdJob.id, userId } },
            create: {
              jobId: createdJob.id,
              userId,
              isPrimary: index === 0,
              payRate,
              offeredAt: changedAt,
              responseStatus: JobAssignmentResponseStatus.PENDING,
              assignedById: input.actorUserId,
            },
            update: {
              removedAt: null,
              isPrimary: index === 0,
              payRate,
              offeredAt: changedAt,
              responseStatus: JobAssignmentResponseStatus.PENDING,
              respondedAt: null,
              responseNote: null,
              assignedById: input.actorUserId,
              transferredFromUserId: null,
            },
          });
        }
        await db.job.update({
          where: { id: createdJob.id },
          data: { status: "OFFERED" },
        });
      }

      if (input.actorUserId) {
        await db.auditLog.create({
          data: {
            userId: input.actorUserId,
            jobId: createdJob.id,
            action: "CREATE_RECURRING_JOB",
            entity: "Job",
            entityId: createdJob.id,
            after: { recurringRuleId: rule.id, recurringRuleName: rule.name } as any,
          },
        });
      }

      await assignPreferredCleanerIfAvailable({
        jobId: createdJob.id,
        propertyId: rule.propertyId,
        jobType: createdJob.jobType,
      });

      created += 1;
    }
  }

  return { created, skipped, reasons: [] as string[] };
}

export type RecurringOccurrence = { rule: RecurringJobRule; key: string };

/**
 * PURE: which recurring jobs a run would create, and how many it would skip —
 * the exact decisions generateRecurringJobs makes, in its order (rules in
 * stored order, each day from start to end), without writing anything. Also
 * used by the scheduling-rules preview to count a look-ahead change.
 */
export function planRecurringOccurrences(input: {
  rules: RecurringJobRule[];
  activePropertyIds: Set<string>;
  existingJobs: Array<{ propertyId: string; jobType: JobType | string; scheduledDate: Date; startTime: string | null; internalNotes: string | null }>;
  start: Date;
  end: Date;
}): { occurrences: RecurringOccurrence[]; skipped: number } {
  const existingBaseKeys = new Set<string>();
  const existingRuleKeys = new Set<string>();
  for (const job of input.existingJobs) {
    const meta = parseJobInternalNotes(job.internalNotes);
    const recurringTag = meta.tags.find((tag) => tag.startsWith("recurring:"));
    const baseKey = `${job.propertyId}|${job.jobType}|${dateKey(job.scheduledDate)}|${job.startTime ?? ""}`;
    existingBaseKeys.add(baseKey);
    if (recurringTag) {
      existingRuleKeys.add(`${baseKey}|${recurringTag}`);
    }
  }

  const occurrences: RecurringOccurrence[] = [];
  let skipped = 0;
  for (const rule of input.rules) {
    if (!input.activePropertyIds.has(rule.propertyId)) {
      skipped += 1;
      continue;
    }

    for (let cursor = new Date(input.start.getTime()); cursor <= input.end; cursor = addDays(cursor, 1)) {
      const key = dateKey(cursor);
      if (!matchesRuleDate(rule, key)) continue;
      if (!rule.daysOfWeek.includes(dayOfWeekUtc(cursor))) continue;

      const baseKey = `${rule.propertyId}|${rule.jobType}|${key}|${rule.startTime ?? ""}`;
      const dedupeKey = `${baseKey}|recurring:${rule.id}`;
      if (existingBaseKeys.has(baseKey) || existingRuleKeys.has(dedupeKey)) {
        skipped += 1;
        continue;
      }
      occurrences.push({ rule, key });
      existingBaseKeys.add(baseKey);
      existingRuleKeys.add(dedupeKey);
    }
  }
  return { occurrences, skipped };
}

/**
 * Preview only: how many recurring jobs one nightly run would create with the
 * given switch and look-ahead, from today's worker window. Writes nothing.
 */
export async function previewRecurringRun(input: { enabled: boolean; lookaheadDays: number; now?: Date }): Promise<{ wouldCreate: number; skipped: number }> {
  if (!input.enabled) return { wouldCreate: 0, skipped: 0 };
  const now = input.now ?? new Date();
  // Same window the worker uses (workers/boss.ts recurring-job-generate).
  const start = toUtcDateOnly(now.toISOString().slice(0, 10));
  const end = toUtcDateOnly(new Date(now.getTime() + input.lookaheadDays * 24 * 60 * 60 * 1000).toISOString().slice(0, 10));
  const rules = (await getRecurringJobRules()).filter((rule) => rule.isActive);
  if (rules.length === 0) return { wouldCreate: 0, skipped: 0 };
  const propertyIds = Array.from(new Set(rules.map((rule) => rule.propertyId)));
  const [properties, existingJobs] = await Promise.all([
    db.property.findMany({ where: { id: { in: propertyIds }, isActive: true }, select: { id: true } }),
    db.job.findMany({
      where: { propertyId: { in: propertyIds }, scheduledDate: { gte: start, lte: addDays(end, 1) } },
      select: { propertyId: true, jobType: true, scheduledDate: true, startTime: true, internalNotes: true },
    }),
  ]);
  const plan = planRecurringOccurrences({ rules, activePropertyIds: new Set(properties.map((row) => row.id)), existingJobs, start, end });
  return { wouldCreate: plan.occurrences.length, skipped: plan.skipped };
}

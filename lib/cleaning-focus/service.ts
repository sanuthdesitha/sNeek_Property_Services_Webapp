import "server-only";
/**
 * Cleaning focus, the office side (pilot "Cleaning focus", 2026-11-30): list
 * the focus periods with what each got on its jobs, add, edit and end early.
 * The routes check the live role and pack; this module checks the data. Every
 * change is audited with the actual actor and role.
 *
 * At most one focus applies to a job date and property: a save that would
 * give any job two focuses is refused (409 FOCUS_OVERLAP), under one advisory
 * lock so two saves at once cannot both pass.
 */
import { Prisma, Role, type CleaningFocus } from "@prisma/client";
import { db } from "@/lib/db";
import { getAppSettings } from "@/lib/settings";
import { loadPilotState } from "@/lib/pilots/state";
import { organisationTodayKey } from "@/lib/properties/reminders/load";
import {
  FOCUS_JOB_OUTCOME_LABEL,
  classifyJobOutcome,
  dateFromKey,
  dateKeyOf,
  effectiveLastDay,
  findOverlap,
  focusInput,
  focusPatch,
  formatDateRange,
  type FocusInput,
  type FocusJobOutcome,
  type FocusWindow,
} from "./model";

export class FocusServiceError extends Error {
  constructor(public readonly status: number, message: string, public readonly code: string) {
    super(message);
  }
}

export type FocusActor = { id: string; role: Role };

export type FocusPilotStatus = "ON" | "SCOPED" | "OFF" | "UNREADABLE";

export type FocusPeriodStatus = "ACTIVE" | "UPCOMING" | "FINISHED" | "ENDED";

export type FocusOutcomeCounts = Record<FocusJobOutcome, number>;

export type FocusPeriodView = {
  id: string;
  title: string;
  instructions: string;
  startDate: string;
  endDate: string;
  /** The last day it applies (the day before it was ended early), or null when it never applied. */
  lastDay: string | null;
  proofRequired: boolean;
  allProperties: boolean;
  properties: Array<{ id: string; name: string }>;
  /** The job types it applies to. */
  jobTypes: string[];
  status: FocusPeriodStatus;
  /** Jobs in the period by outcome; null when they could not be counted (never shown as zero). */
  counts: FocusOutcomeCounts | null;
  jobsTotal: number | null;
  /** More jobs than were read: only the first ones are counted. */
  countsCapped: boolean;
  createdBy: string;
  createdAt: string;
  updatedBy: string | null;
  updatedAt: string;
  endedBy: string | null;
  endedAt: string | null;
};

export type FocusListView = {
  periods: FocusPeriodView[];
  /**
   * Active properties with the job types they had in the last 180 days or have
   * booked ahead (`jobTypes` null when they could not be read: the form then
   * lists every property, never a shorter list).
   */
  properties: Array<{ id: string; name: string; jobTypes: string[] | null }>;
  pilot: FocusPilotStatus;
  todayKey: string;
  timeZone: string;
};

export type FocusJobRow = {
  jobId: string;
  jobNumber: string;
  jobHref: string;
  date: string;
  propertyName: string;
  status: string;
  outcome: FocusJobOutcome;
  outcomeLabel: string;
  photoCount: number;
  notPossibleReason: string | null;
  recordedBy: string | null;
  recordedAt: string | null;
};

const ENDED_SHOWN_DAYS = 90;
const JOBS_READ_CAP = 2000;
const EXCLUDED_JOB_STATUSES = ["CANCELLED"] as const;

function toWindow(row: Pick<CleaningFocus, "id" | "startDate" | "endDate" | "endedOn" | "allProperties" | "propertyIds" | "jobTypes">): FocusWindow {
  return {
    id: row.id,
    startDate: dateKeyOf(row.startDate)!,
    endDate: dateKeyOf(row.endDate)!,
    endedOn: dateKeyOf(row.endedOn),
    allProperties: row.allProperties,
    propertyIds: row.propertyIds,
    jobTypes: row.jobTypes,
  };
}

function periodStatus(window: FocusWindow, endedAt: Date | null, todayKey: string): FocusPeriodStatus {
  if (endedAt) return "ENDED";
  if (todayKey < window.startDate) return "UPCOMING";
  if (todayKey > window.endDate) return "FINISHED";
  return "ACTIVE";
}

export async function focusPilotStatus(): Promise<FocusPilotStatus> {
  const state = await loadPilotState();
  if (!state.readable || state.unreadable.includes("cleaning-focus")) return "UNREADABLE";
  const mode = state.pilots["cleaning-focus"].mode;
  return mode === "ON" ? "ON" : mode === "SCOPED" ? "SCOPED" : "OFF";
}

async function names(ids: Array<string | null | undefined>): Promise<Map<string, string>> {
  const unique = Array.from(new Set(ids.filter((id): id is string => Boolean(id))));
  if (unique.length === 0) return new Map();
  const users = await db.user.findMany({ where: { id: { in: unique } }, select: { id: true, name: true, email: true } });
  return new Map(users.map((user) => [user.id, user.name ?? user.email ?? user.id] as const));
}

/** The jobs a focus applies to (its days and properties), plus any job that already has its proof. */
async function jobsOfFocus(row: CleaningFocus): Promise<{ jobs: Array<{ id: string; jobNumber: string; status: string; scheduledDate: Date; property: { name: string } }>; capped: boolean }> {
  const window = toWindow(row);
  const lastDay = effectiveLastDay(window);
  const proofJobIds = (await db.cleaningFocusProof.findMany({ where: { focusId: row.id }, select: { jobId: true } })).map((proof) => proof.jobId);
  const inWindow: Prisma.JobWhereInput | null = lastDay
    ? {
        scheduledDate: { gte: dateFromKey(window.startDate), lte: dateFromKey(lastDay) },
        status: { notIn: [...EXCLUDED_JOB_STATUSES] },
        cleanSkipStatus: { not: "SKIPPED" },
        jobType: { in: row.jobTypes },
        ...(window.allProperties ? {} : { propertyId: { in: [...window.propertyIds] } }),
      }
    : null;
  const or: Prisma.JobWhereInput[] = [...(inWindow ? [inWindow] : []), ...(proofJobIds.length ? [{ id: { in: proofJobIds } }] : [])];
  if (or.length === 0) return { jobs: [], capped: false };
  const jobs = await db.job.findMany({
    where: { OR: or },
    select: { id: true, jobNumber: true, status: true, scheduledDate: true, property: { select: { name: true } } },
    orderBy: [{ scheduledDate: "asc" }, { jobNumber: "asc" }],
    take: JOBS_READ_CAP + 1,
  });
  return { jobs: jobs.slice(0, JOBS_READ_CAP), capped: jobs.length > JOBS_READ_CAP };
}

async function countsFor(row: CleaningFocus): Promise<{ counts: FocusOutcomeCounts; total: number; capped: boolean }> {
  const { jobs, capped } = await jobsOfFocus(row);
  const proofs = await db.cleaningFocusProof.findMany({ where: { focusId: row.id }, select: { jobId: true, photoKeys: true, notPossibleReason: true } });
  const proofByJob = new Map(proofs.map((proof) => [proof.jobId, proof] as const));
  const counts: FocusOutcomeCounts = { PHOTOS: 0, NOT_POSSIBLE: 0, MISSING: 0, NOT_FINISHED: 0 };
  for (const job of jobs) counts[classifyJobOutcome(job.status, proofByJob.get(job.id))] += 1;
  return { counts, total: jobs.length, capped };
}

export async function listFocusPeriods(now: Date = new Date()): Promise<FocusListView> {
  const endedSince = new Date(now.getTime() - ENDED_SHOWN_DAYS * 86_400_000);
  const [rows, todayKey, pilot, properties, settings] = await Promise.all([
    db.cleaningFocus.findMany({
      where: { OR: [{ endedAt: null }, { endedAt: { gte: endedSince } }] },
      orderBy: [{ startDate: "desc" }, { createdAt: "desc" }],
      take: 60,
    }),
    organisationTodayKey(now),
    focusPilotStatus(),
    db.property.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: [{ name: "asc" }, { id: "asc" }], take: 1000 }),
    getAppSettings().catch(() => null),
  ]);
  const people = await names(rows.flatMap((row) => [row.createdById, row.updatedById, row.endedById]));
  const propertyNames = new Map(properties.map((property) => [property.id, property.name] as const));
  const scopedIds = Array.from(new Set(rows.flatMap((row) => row.propertyIds).filter((id) => !propertyNames.has(id))));
  if (scopedIds.length) {
    const others = await db.property.findMany({ where: { id: { in: scopedIds } }, select: { id: true, name: true } });
    for (const property of others) propertyNames.set(property.id, property.name);
  }
  const periods: FocusPeriodView[] = [];
  for (const row of rows) {
    const window = toWindow(row);
    const counted = await countsFor(row).catch((error) => {
      console.error("[cleaning-focus] jobs of a focus period could not be counted", error);
      return null;
    });
    periods.push({
      id: row.id,
      title: row.title,
      instructions: row.instructions,
      startDate: window.startDate,
      endDate: window.endDate,
      lastDay: effectiveLastDay(window),
      proofRequired: row.proofRequired,
      allProperties: row.allProperties,
      properties: row.propertyIds.map((id) => ({ id, name: propertyNames.get(id) ?? "Unknown property" })),
      jobTypes: [...row.jobTypes],
      status: periodStatus(window, row.endedAt, todayKey),
      counts: counted?.counts ?? null,
      jobsTotal: counted?.total ?? null,
      countsCapped: counted?.capped ?? false,
      createdBy: people.get(row.createdById) ?? "Unknown person",
      createdAt: row.createdAt.toISOString(),
      updatedBy: row.updatedById ? people.get(row.updatedById) ?? "Unknown person" : null,
      updatedAt: row.updatedAt.toISOString(),
      endedBy: row.endedById ? people.get(row.endedById) ?? "Unknown person" : null,
      endedAt: row.endedAt ? row.endedAt.toISOString() : null,
    });
  }
  const typesByProperty = await propertyJobTypes(now).catch((error) => {
    console.error("[cleaning-focus] the job types of properties could not be read", error);
    return null;
  });
  return {
    periods,
    properties: properties.map((property) => ({ ...property, jobTypes: typesByProperty ? typesByProperty.get(property.id) ?? [] : null })),
    pilot,
    todayKey,
    timeZone: settings?.timezone || "Australia/Sydney",
  };
}

const PROPERTY_JOB_TYPES_LOOKBACK_DAYS = 180;

/** Job types each property had in the last 180 days or has booked ahead. */
async function propertyJobTypes(now: Date): Promise<Map<string, string[]>> {
  const since = new Date(now.getTime() - PROPERTY_JOB_TYPES_LOOKBACK_DAYS * 86_400_000);
  const rows = await db.job.groupBy({
    by: ["propertyId", "jobType"],
    where: { scheduledDate: { gte: since }, status: { notIn: [...EXCLUDED_JOB_STATUSES] } },
  });
  const map = new Map<string, string[]>();
  for (const row of rows) {
    if (!row.propertyId) continue;
    map.set(row.propertyId, [...(map.get(row.propertyId) ?? []), row.jobType]);
  }
  return map;
}

/** Every job of one period with its proof (the period's "Jobs in this period" list). */
export async function listFocusJobs(focusId: string): Promise<{ focusId: string; jobs: FocusJobRow[]; capped: boolean }> {
  const row = await db.cleaningFocus.findUnique({ where: { id: focusId } });
  if (!row) throw new FocusServiceError(404, "Focus period not found.", "NOT_FOUND");
  const { jobs, capped } = await jobsOfFocus(row);
  const proofs = await db.cleaningFocusProof.findMany({ where: { focusId } });
  const proofByJob = new Map(proofs.map((proof) => [proof.jobId, proof] as const));
  const people = await names(proofs.flatMap((proof) => [proof.recordedById, proof.updatedById]));
  return {
    focusId,
    capped,
    jobs: jobs.map<FocusJobRow>((job) => {
      const proof = proofByJob.get(job.id) ?? null;
      const outcome = classifyJobOutcome(job.status, proof);
      const by = proof ? proof.updatedById ?? proof.recordedById : null;
      return {
        jobId: job.id,
        jobNumber: job.jobNumber,
        jobHref: `/v2/admin/jobs/${encodeURIComponent(job.id)}`,
        date: dateKeyOf(job.scheduledDate)!,
        propertyName: job.property.name,
        status: job.status,
        outcome,
        outcomeLabel: FOCUS_JOB_OUTCOME_LABEL[outcome],
        photoCount: proof?.photoKeys.length ?? 0,
        notPossibleReason: proof?.notPossibleReason ?? null,
        recordedBy: by ? people.get(by) ?? "Unknown person" : null,
        recordedAt: proof ? proof.updatedAt.toISOString() : null,
      };
    }),
  };
}

function auditValue(value: object): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

type FocusTx = Prisma.TransactionClient;

async function lockFocusPlan(tx: FocusTx): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"cleaning-focus-plan"}))`;
}

async function assertPropertiesExist(input: FocusInput): Promise<string[]> {
  if (input.allProperties) return [];
  const ids = Array.from(new Set(input.propertyIds));
  const found = await db.property.findMany({ where: { id: { in: ids } }, select: { id: true } });
  if (found.length !== ids.length) throw new FocusServiceError(400, "One of the chosen properties no longer exists. Reload and choose again.", "PROPERTY_NOT_FOUND");
  return ids;
}

/** Refuse a save that would give a job two focuses (inside the plan lock). */
async function assertNoOverlap(tx: FocusTx, candidate: Omit<FocusWindow, "id"> & { id?: string }): Promise<void> {
  const others = await tx.cleaningFocus.findMany({
    where: { startDate: { lte: dateFromKey(candidate.endDate) }, endDate: { gte: dateFromKey(candidate.startDate) } },
    select: { id: true, title: true, startDate: true, endDate: true, endedOn: true, allProperties: true, propertyIds: true, jobTypes: true },
  });
  const clash = findOverlap(candidate, others.map((other) => ({ ...toWindow(other), title: other.title })));
  if (clash) {
    const range = formatDateRange(clash.startDate, effectiveLastDay(clash) ?? clash.endDate);
    throw new FocusServiceError(
      409,
      `"${clash.title}" (${range}) already covers some of these days for the same job type at ${clash.allProperties || candidate.allProperties ? "the same properties" : "a chosen property"}. A job can have only one focus: change the dates, properties or job types, or end that focus first.`,
      "FOCUS_OVERLAP",
    );
  }
}

function dataOf(input: FocusInput, propertyIds: string[]) {
  return {
    title: input.title,
    instructions: input.instructions,
    startDate: dateFromKey(input.startDate),
    endDate: dateFromKey(input.endDate),
    proofRequired: input.proofRequired,
    allProperties: input.allProperties,
    propertyIds: input.allProperties ? [] : propertyIds,
    jobTypes: Array.from(new Set(input.jobTypes)),
  };
}

export async function createFocusPeriod(actor: FocusActor, raw: unknown): Promise<{ id: string; updatedAt: string }> {
  const input = focusInput.parse(raw);
  const todayKey = await organisationTodayKey();
  if (input.endDate < todayKey) throw new FocusServiceError(400, "The last day cannot be in the past.", "DATE_IN_PAST");
  const propertyIds = await assertPropertiesExist(input);
  return db.$transaction(async (tx) => {
    await lockFocusPlan(tx);
    await assertNoOverlap(tx, { startDate: input.startDate, endDate: input.endDate, endedOn: null, allProperties: input.allProperties, propertyIds, jobTypes: input.jobTypes });
    const created = await tx.cleaningFocus.create({ data: { ...dataOf(input, propertyIds), createdById: actor.id, createdByRole: actor.role } });
    await tx.auditLog.create({
      data: { userId: actor.id, action: "CLEANING_FOCUS_CREATED", entity: "CleaningFocus", entityId: created.id, after: auditValue({ ...created, actorRole: actor.role }) },
    });
    return { id: created.id, updatedAt: created.updatedAt.toISOString() };
  });
}

/**
 * Edit or end one focus early. `expectedUpdatedAt` is the version the office
 * saw: a focus changed meanwhile is refused (409 CONFLICT), never overwritten.
 * Ending keeps the row and its proof; it applies to no job from today.
 */
export async function patchFocusPeriod(actor: FocusActor, focusId: string, raw: unknown): Promise<{ id: string; updatedAt: string }> {
  const patch = focusPatch.parse(raw);
  const todayKey = await organisationTodayKey();
  const propertyIds = patch.action === "edit" ? await assertPropertiesExist(patch.focus) : [];
  if (patch.action === "edit" && patch.focus.endDate < todayKey) throw new FocusServiceError(400, "The last day cannot be in the past.", "DATE_IN_PAST");
  return db.$transaction(async (tx) => {
    await lockFocusPlan(tx);
    const current = await tx.cleaningFocus.findUnique({ where: { id: focusId } });
    if (!current) throw new FocusServiceError(404, "Focus period not found.", "NOT_FOUND");
    if (current.endedAt) throw new FocusServiceError(409, "This focus has already ended.", "ENDED");
    if (current.updatedAt.toISOString() !== new Date(patch.expectedUpdatedAt).toISOString()) {
      throw new FocusServiceError(409, "Someone changed this focus. Reload to see the latest version; your changes are kept here.", "CONFLICT");
    }
    if (patch.action === "edit") {
      await assertNoOverlap(tx, { id: focusId, startDate: patch.focus.startDate, endDate: patch.focus.endDate, endedOn: null, allProperties: patch.focus.allProperties, propertyIds, jobTypes: patch.focus.jobTypes });
    }
    const data: Prisma.CleaningFocusUpdateManyMutationInput =
      patch.action === "end"
        ? { endedAt: new Date(), endedOn: dateFromKey(todayKey), endedById: actor.id, endedByRole: actor.role }
        : { ...dataOf(patch.focus, propertyIds), updatedById: actor.id, updatedByRole: actor.role };
    const changed = await tx.cleaningFocus.updateMany({ where: { id: focusId, updatedAt: current.updatedAt, endedAt: null }, data });
    if (changed.count !== 1) throw new FocusServiceError(409, "Someone changed this focus. Reload to see the latest version; your changes are kept here.", "CONFLICT");
    const after = await tx.cleaningFocus.findUniqueOrThrow({ where: { id: focusId } });
    await tx.auditLog.create({
      data: {
        userId: actor.id,
        action: patch.action === "end" ? "CLEANING_FOCUS_ENDED" : "CLEANING_FOCUS_EDITED",
        entity: "CleaningFocus",
        entityId: focusId,
        before: auditValue(current),
        after: auditValue({ ...after, actorRole: actor.role }),
      },
    });
    return { id: focusId, updatedAt: after.updatedAt.toISOString() };
  });
}

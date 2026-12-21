/**
 * System-wide maintenance mode (build brief feature 3, 2026-12-20).
 *
 * One switch in Settings › System › Maintenance mode, behind the
 * "system-maintenance" pilot. While it is on, only signed-in administrators
 * use the system; everyone else sees the office's message and every protected
 * API answers 503 MAINTENANCE. The enforcement is the request gate preloaded
 * into the web server (scripts/maintenance/system-maintenance.cjs), which reads
 * the same AppSetting row; this module reads and changes it, with an audit row
 * for every change. Separate from the public website's own maintenance page
 * (websiteContent.maintenanceMode), which is unchanged.
 */
import "server-only";
import { Prisma, Role } from "@prisma/client";
import { z } from "zod";
import { db } from "@/lib/db";
import { loadPilotState } from "@/lib/pilots/state";

// Shared with the request gate (plain CommonJS, so it runs before Next);
// tests/lib/system-maintenance.test.ts keeps the two in step.
export const SYSTEM_MAINTENANCE_KEY = "systemMaintenance";
export const SYSTEM_MAINTENANCE_PILOT = "system-maintenance" as const;
export const DEFAULT_MAINTENANCE_MESSAGE = "sNeek is down for maintenance. Please try again shortly.";
export const MESSAGE_MAX = 300;
/** The furthest ahead an expected-back time may be set. */
export const EXPECTED_BACK_MAX_MS = 7 * 24 * 60 * 60 * 1000;

export type StoredMaintenance = {
  enabled: boolean;
  message: string;
  changedAt: string | null;
  changedById: string | null;
  /** When it was last switched on, and by whom; empty while off. */
  startedAt: string | null;
  startedById: string | null;
  /** Shown as "around 3:30 pm". Never turns maintenance off by itself. */
  expectedBackAt: string | null;
};

export type SystemMaintenanceView = StoredMaintenance & {
  /** The pilot is not Off, so the switch can be used. */
  pilotOn: boolean;
  /** On and applying now (switch on and pilot not Off). */
  enforcing: boolean;
  changedByName: string | null;
  startedByName: string | null;
};

export class SystemMaintenanceError extends Error {
  constructor(readonly status: number, message: string, readonly code: string) {
    super(message);
  }
}

export const systemMaintenanceInput = z.object({
  enabled: z.boolean(),
  message: z.string().trim().min(10, "Write a message of at least 10 characters.").max(MESSAGE_MAX),
  /** Absent: keep the current one (cleared when switching off); null: don't say. */
  expectedBackAt: z.string().datetime({ offset: true }).nullable().optional(),
});

function readStored(value: unknown): StoredMaintenance {
  const raw = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const message = typeof raw.message === "string" && raw.message.trim() ? raw.message.trim() : DEFAULT_MAINTENANCE_MESSAGE;
  const enabled = raw.enabled === true;
  return {
    enabled,
    message,
    changedAt: typeof raw.changedAt === "string" ? raw.changedAt : null,
    changedById: typeof raw.changedById === "string" ? raw.changedById : null,
    startedAt: enabled && typeof raw.startedAt === "string" ? raw.startedAt : null,
    startedById: enabled && typeof raw.startedById === "string" ? raw.startedById : null,
    expectedBackAt: enabled && typeof raw.expectedBackAt === "string" && !Number.isNaN(Date.parse(raw.expectedBackAt)) ? raw.expectedBackAt : null,
  };
}

async function userNames(ids: Array<string | null>): Promise<Map<string, string>> {
  const wanted = Array.from(new Set(ids.filter((id): id is string => Boolean(id))));
  if (!wanted.length) return new Map();
  const rows = await db.user.findMany({ where: { id: { in: wanted } }, select: { id: true, name: true, email: true } });
  return new Map(rows.map((row) => [row.id, row.name || row.email]));
}

async function pilotIsOn(): Promise<boolean> {
  const state = await loadPilotState();
  return (state.pilots[SYSTEM_MAINTENANCE_PILOT]?.mode ?? "OFF") !== "OFF";
}

export async function loadSystemMaintenance(): Promise<SystemMaintenanceView> {
  const [row, pilotOn] = await Promise.all([
    db.appSetting.findUnique({ where: { key: SYSTEM_MAINTENANCE_KEY } }),
    pilotIsOn(),
  ]);
  const stored = readStored(row?.value ?? null);
  const names = await userNames([stored.changedById, stored.startedById]);
  return {
    ...stored,
    pilotOn,
    enforcing: stored.enabled && pilotOn,
    changedByName: stored.changedById ? names.get(stored.changedById) ?? null : null,
    startedByName: stored.startedById ? names.get(stored.startedById) ?? null : null,
  };
}

/** What the maintenance page, its 30-second check and the administrator strip show. */
export type MaintenanceBanner = {
  enforcing: boolean;
  message: string;
  startedAt: string | null;
  startedByName: string | null;
  expectedBackAt: string | null;
};

let bannerCache: (MaintenanceBanner & { at: number }) | null = null;

/** A few seconds old at most. Never throws: an unreadable state reads as open, as the gate does. */
export async function maintenanceBanner(now = Date.now()): Promise<MaintenanceBanner> {
  if (bannerCache && now - bannerCache.at < 5_000) return bannerCache;
  try {
    const [row, pilotOn] = await Promise.all([db.appSetting.findUnique({ where: { key: SYSTEM_MAINTENANCE_KEY } }), pilotIsOn()]);
    const stored = readStored(row?.value ?? null);
    const enforcing = stored.enabled && pilotOn;
    const names = enforcing ? await userNames([stored.startedById]) : new Map<string, string>();
    bannerCache = {
      at: now,
      enforcing,
      message: stored.message,
      startedAt: enforcing ? stored.startedAt : null,
      startedByName: enforcing && stored.startedById ? names.get(stored.startedById) ?? null : null,
      expectedBackAt: enforcing ? stored.expectedBackAt : null,
    };
  } catch {
    bannerCache = { at: now, enforcing: false, message: DEFAULT_MAINTENANCE_MESSAGE, startedAt: null, startedByName: null, expectedBackAt: null };
  }
  return bannerCache;
}

/** Work under way that closing the system would interrupt; null when it cannot be counted (never shown as none). */
export type MaintenanceActivity = { cleansUnderWay: number; laundryLinenOut: number };

export async function maintenanceActivity(): Promise<MaintenanceActivity | null> {
  try {
    const [cleansUnderWay, laundryLinenOut] = await Promise.all([
      db.job.count({ where: { status: { in: ["EN_ROUTE", "IN_PROGRESS", "PAUSED", "WAITING_CONTINUATION_APPROVAL"] } } }),
      db.laundryTask.count({ where: { status: { in: ["PICKED_UP", "READY_TO_RETURN"] } } }),
    ]);
    return { cleansUnderWay, laundryLinenOut };
  } catch {
    return null;
  }
}

function expectedBackProblem(value: string, now: Date): string | null {
  const at = Date.parse(value);
  if (at <= now.getTime()) return "Choose an expected-back time that is still ahead.";
  if (at - now.getTime() > EXPECTED_BACK_MAX_MS) return "Choose an expected-back time within the next 7 days.";
  return null;
}

function minutesBetween(from: string | null, to: Date): number | null {
  if (!from) return null;
  const start = Date.parse(from);
  return Number.isNaN(start) ? null : Math.max(0, Math.round((to.getTime() - start) / 60_000));
}

export type MaintenanceActor = { id: string; role: Role };

/**
 * Switch on or off, or change the message. Administrators only (the route
 * checks the live role); refused while the pilot is Off. Audited as
 * SYSTEM_MAINTENANCE_ON, SYSTEM_MAINTENANCE_OFF or SYSTEM_MAINTENANCE_MESSAGE.
 */
export async function setSystemMaintenance(
  actor: MaintenanceActor,
  input: z.infer<typeof systemMaintenanceInput>,
  now = new Date(),
): Promise<SystemMaintenanceView> {
  if (actor.role !== Role.ADMIN) throw new SystemMaintenanceError(403, "Only an administrator can change maintenance mode.", "FORBIDDEN");
  if (input.enabled && !(await pilotIsOn())) {
    throw new SystemMaintenanceError(409, "Turn on the Maintenance mode pilot first (Settings › System › Pilot features).", "PILOT_OFF");
  }
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"system-maintenance"}))`;
    const row = await tx.appSetting.findUnique({ where: { key: SYSTEM_MAINTENANCE_KEY } });
    const before = readStored(row?.value ?? null);
    const expectedBackAt = !input.enabled ? null : input.expectedBackAt === undefined ? (before.enabled ? before.expectedBackAt : null) : input.expectedBackAt;
    // Only a newly chosen time is checked: an unchanged one may already have passed.
    if (expectedBackAt && expectedBackAt !== before.expectedBackAt) {
      const problem = expectedBackProblem(expectedBackAt, now);
      if (problem) throw new SystemMaintenanceError(400, problem, "INVALID_EXPECTED_BACK");
    }
    const switching = before.enabled !== input.enabled;
    if (!switching && before.message === input.message && before.expectedBackAt === expectedBackAt) return;
    const next: StoredMaintenance = {
      enabled: input.enabled,
      message: input.message,
      changedAt: now.toISOString(),
      changedById: actor.id,
      startedAt: input.enabled ? (switching ? now.toISOString() : before.startedAt ?? now.toISOString()) : null,
      startedById: input.enabled ? (switching ? actor.id : before.startedById ?? actor.id) : null,
      expectedBackAt,
    };
    const value = next as unknown as Prisma.InputJsonValue;
    await tx.appSetting.upsert({ where: { key: SYSTEM_MAINTENANCE_KEY }, create: { key: SYSTEM_MAINTENANCE_KEY, value }, update: { value } });
    const action = switching
      ? input.enabled
        ? "SYSTEM_MAINTENANCE_ON"
        : "SYSTEM_MAINTENANCE_OFF"
      : before.message !== input.message
        ? "SYSTEM_MAINTENANCE_MESSAGE"
        : "SYSTEM_MAINTENANCE_EXPECTED_BACK";
    const closedMinutes = switching && !input.enabled ? minutesBetween(before.startedAt, now) : null;
    await tx.auditLog.create({
      data: {
        userId: actor.id,
        action,
        entity: "SystemMaintenance",
        entityId: SYSTEM_MAINTENANCE_KEY,
        before: { enabled: before.enabled, message: before.message, expectedBackAt: before.expectedBackAt } as Prisma.InputJsonValue,
        after: { enabled: next.enabled, message: next.message, expectedBackAt: next.expectedBackAt, closedMinutes, actorRole: actor.role } as Prisma.InputJsonValue,
      },
    });
  });
  bannerCache = null;
  return loadSystemMaintenance();
}

export type MaintenanceHistoryRow = {
  id: string;
  action: string;
  at: string;
  byName: string;
  message: string | null;
  expectedBackAt: string | null;
  closedMinutes: number | null;
};

/** Who turned it on and off, newest first. */
export async function maintenanceHistory(take = 20): Promise<MaintenanceHistoryRow[]> {
  const rows = await db.auditLog.findMany({
    where: { entity: "SystemMaintenance", entityId: SYSTEM_MAINTENANCE_KEY },
    orderBy: { createdAt: "desc" },
    take,
    select: { id: true, action: true, createdAt: true, after: true, user: { select: { name: true, email: true } } },
  });
  return rows.map((row) => {
    const after = row.after && typeof row.after === "object" ? (row.after as Record<string, unknown>) : {};
    return {
      id: row.id,
      action: row.action,
      at: row.createdAt.toISOString(),
      byName: row.user.name || row.user.email,
      message: typeof after.message === "string" ? after.message : null,
      expectedBackAt: typeof after.expectedBackAt === "string" ? after.expectedBackAt : null,
      closedMinutes: typeof after.closedMinutes === "number" ? after.closedMinutes : null,
    };
  });
}

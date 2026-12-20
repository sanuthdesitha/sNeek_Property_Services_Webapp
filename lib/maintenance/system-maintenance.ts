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

export type StoredMaintenance = {
  enabled: boolean;
  message: string;
  changedAt: string | null;
  changedById: string | null;
};

export type SystemMaintenanceView = StoredMaintenance & {
  /** The pilot is not Off, so the switch can be used. */
  pilotOn: boolean;
  /** On and applying now (switch on and pilot not Off). */
  enforcing: boolean;
  changedByName: string | null;
};

export class SystemMaintenanceError extends Error {
  constructor(readonly status: number, message: string, readonly code: string) {
    super(message);
  }
}

export const systemMaintenanceInput = z.object({
  enabled: z.boolean(),
  message: z.string().trim().min(10, "Write a message of at least 10 characters.").max(MESSAGE_MAX),
});

function readStored(value: unknown): StoredMaintenance {
  const raw = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const message = typeof raw.message === "string" && raw.message.trim() ? raw.message.trim() : DEFAULT_MAINTENANCE_MESSAGE;
  return {
    enabled: raw.enabled === true,
    message,
    changedAt: typeof raw.changedAt === "string" ? raw.changedAt : null,
    changedById: typeof raw.changedById === "string" ? raw.changedById : null,
  };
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
  const changedBy = stored.changedById
    ? await db.user.findUnique({ where: { id: stored.changedById }, select: { name: true, email: true } })
    : null;
  return { ...stored, pilotOn, enforcing: stored.enabled && pilotOn, changedByName: changedBy ? changedBy.name || changedBy.email : null };
}

let bannerCache: { at: number; enforcing: boolean; message: string } | null = null;

/** For the strip administrators see while it is on; a few seconds old at most. Never throws. */
export async function maintenanceBanner(now = Date.now()): Promise<{ enforcing: boolean; message: string }> {
  if (bannerCache && now - bannerCache.at < 5_000) return bannerCache;
  try {
    const [row, pilotOn] = await Promise.all([db.appSetting.findUnique({ where: { key: SYSTEM_MAINTENANCE_KEY } }), pilotIsOn()]);
    const stored = readStored(row?.value ?? null);
    bannerCache = { at: now, enforcing: stored.enabled && pilotOn, message: stored.message };
  } catch {
    bannerCache = { at: now, enforcing: false, message: DEFAULT_MAINTENANCE_MESSAGE };
  }
  return bannerCache;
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
    if (before.enabled === input.enabled && before.message === input.message) return;
    const next: StoredMaintenance = { enabled: input.enabled, message: input.message, changedAt: now.toISOString(), changedById: actor.id };
    const value = next as unknown as Prisma.InputJsonValue;
    await tx.appSetting.upsert({ where: { key: SYSTEM_MAINTENANCE_KEY }, create: { key: SYSTEM_MAINTENANCE_KEY, value }, update: { value } });
    const action = before.enabled === input.enabled ? "SYSTEM_MAINTENANCE_MESSAGE" : input.enabled ? "SYSTEM_MAINTENANCE_ON" : "SYSTEM_MAINTENANCE_OFF";
    await tx.auditLog.create({
      data: {
        userId: actor.id,
        action,
        entity: "SystemMaintenance",
        entityId: SYSTEM_MAINTENANCE_KEY,
        before: { enabled: before.enabled, message: before.message } as Prisma.InputJsonValue,
        after: { enabled: next.enabled, message: next.message, actorRole: actor.role } as Prisma.InputJsonValue,
      },
    });
  });
  bannerCache = null;
  return loadSystemMaintenance();
}

export type MaintenanceHistoryRow = { id: string; action: string; at: string; byName: string; message: string | null };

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
    };
  });
}

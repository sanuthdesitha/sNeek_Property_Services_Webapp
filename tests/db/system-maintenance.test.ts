// @vitest-environment node
/**
 * Maintenance mode against a real database (SNEEK_TEST_DATABASE_URL, a
 * disposable loopback PostgreSQL; run with --no-file-parallelism): refused
 * while the pilot is Off, administrators only, every change audited once,
 * and the request gate's own reads (state and live administrator check).
 */
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => {
  if (process.env.SNEEK_TEST_DATABASE_URL && !process.env.DATABASE_URL) process.env.DATABASE_URL = process.env.SNEEK_TEST_DATABASE_URL;
  return { client: null as any };
});
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: new Proxy({}, { get(_target, key) { const value = m.client[key]; return typeof value === "function" ? value.bind(m.client) : value; } }) }));

import { Role } from "@prisma/client";
import {
  SystemMaintenanceError,
  loadSystemMaintenance,
  maintenanceHistory,
  setSystemMaintenance,
  SYSTEM_MAINTENANCE_KEY,
} from "@/lib/maintenance/system-maintenance";
import { clearPilotCache } from "@/lib/pilots/state";

const require = createRequire(import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-var-requires
const gate = require("../../scripts/maintenance/system-maintenance.cjs");

const url = process.env.SNEEK_TEST_DATABASE_URL;
const run = randomUUID().slice(0, 8);
const adminId = `sm-admin-${run}`;
const extraAdminId = `sm-extra-${run}`;
const opsId = `sm-ops-${run}`;
const goneAdminId = `sm-gone-${run}`;
const MESSAGE = "Upgrading the system, back by 3pm.";

let originalState: { value: unknown } | null = null;
let originalPilots: { value: unknown } | null = null;
let deps: { readState: () => Promise<{ enforcing: boolean; message: string }>; isActiveAdmin: (id: string) => Promise<boolean> } | null = null;

async function setPilot(mode: "ON" | "OFF") {
  const value = { ...((originalPilots?.value as Record<string, unknown>) ?? {}), "system-maintenance": { mode, userIds: [], propertyIds: [], onSince: null, changedAt: null, changedById: null } };
  await m.client.appSetting.upsert({ where: { key: "pilotFeatures" }, create: { key: "pilotFeatures", value }, update: { value } });
  clearPilotCache();
}

describe.skipIf(!url)("maintenance mode (database)", () => {
  beforeAll(async () => {
    const parsed = new URL(url!);
    if (!["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname) || !/^postgres(ql)?:$/.test(parsed.protocol)) throw new Error("Loopback DB required");
    m.client = new PrismaClient({ datasources: { db: { url } } });
    await m.client.$connect();
    originalState = await m.client.appSetting.findUnique({ where: { key: SYSTEM_MAINTENANCE_KEY }, select: { value: true } });
    originalPilots = await m.client.appSetting.findUnique({ where: { key: "pilotFeatures" }, select: { value: true } });
    await m.client.appSetting.deleteMany({ where: { key: SYSTEM_MAINTENANCE_KEY } });
    await m.client.auditLog.deleteMany({ where: { entity: "SystemMaintenance" } });
    await m.client.user.create({ data: { id: adminId, email: `${adminId}@example.invalid`, name: "Hannah Lee", role: "ADMIN", isActive: true } });
    await m.client.user.create({ data: { id: extraAdminId, email: `${extraAdminId}@example.invalid`, name: "Omar Diaz", role: "OPS_MANAGER", isActive: true } });
    await m.client.userRole.create({ data: { userId: extraAdminId, role: "ADMIN" } });
    await m.client.user.create({ data: { id: opsId, email: `${opsId}@example.invalid`, name: "Mia Chen", role: "OPS_MANAGER", isActive: true } });
    await m.client.user.create({ data: { id: goneAdminId, email: `${goneAdminId}@example.invalid`, name: "Ava Brown", role: "ADMIN", isActive: false } });
    deps = gate.createDefaultDeps({ DATABASE_URL: url });
  });

  afterAll(async () => {
    if (!m.client) return;
    await m.client.auditLog.deleteMany({ where: { entity: "SystemMaintenance" } });
    if (originalState) await m.client.appSetting.update({ where: { key: SYSTEM_MAINTENANCE_KEY }, data: { value: originalState.value } });
    else await m.client.appSetting.deleteMany({ where: { key: SYSTEM_MAINTENANCE_KEY } });
    if (originalPilots) await m.client.appSetting.update({ where: { key: "pilotFeatures" }, data: { value: originalPilots.value } });
    else await m.client.appSetting.deleteMany({ where: { key: "pilotFeatures" } });
    await m.client.userRole.deleteMany({ where: { userId: extraAdminId } });
    await m.client.user.deleteMany({ where: { id: { in: [adminId, extraAdminId, opsId, goneAdminId] } } });
    await m.client.$disconnect();
  });

  it("cannot be turned on while the pilot is Off, and an operations manager cannot change it", async () => {
    await setPilot("OFF");
    await expect(setSystemMaintenance({ id: adminId, role: Role.ADMIN }, { enabled: true, message: MESSAGE })).rejects.toMatchObject({ status: 409, code: "PILOT_OFF" });
    await setPilot("ON");
    await expect(setSystemMaintenance({ id: opsId, role: Role.OPS_MANAGER }, { enabled: true, message: MESSAGE })).rejects.toBeInstanceOf(SystemMaintenanceError);
    expect(await m.client.appSetting.findUnique({ where: { key: SYSTEM_MAINTENANCE_KEY } })).toBeNull();
    expect(await m.client.auditLog.count({ where: { entity: "SystemMaintenance" } })).toBe(0);
    expect((await deps!.readState()).enforcing).toBe(false);
  });

  it("turns on, audits once, and the gate reads it as applying", async () => {
    await setPilot("ON");
    const view = await setSystemMaintenance({ id: adminId, role: Role.ADMIN }, { enabled: true, message: MESSAGE });
    expect(view).toMatchObject({ enabled: true, pilotOn: true, enforcing: true, message: MESSAGE, changedById: adminId, changedByName: "Hannah Lee" });
    // The same again changes nothing and writes no second audit row.
    await setSystemMaintenance({ id: adminId, role: Role.ADMIN }, { enabled: true, message: MESSAGE });
    const rows = await m.client.auditLog.findMany({ where: { entity: "SystemMaintenance" } });
    expect(rows.map((row: { action: string }) => row.action)).toEqual(["SYSTEM_MAINTENANCE_ON"]);
    expect(rows[0]).toMatchObject({ userId: adminId, entityId: SYSTEM_MAINTENANCE_KEY });
    expect(await deps!.readState()).toEqual({ enforcing: true, message: MESSAGE });
  });

  it("stops applying at once when the pilot is turned Off, without changing the switch", async () => {
    await setPilot("OFF");
    expect((await deps!.readState()).enforcing).toBe(false);
    expect(await loadSystemMaintenance()).toMatchObject({ enabled: true, pilotOn: false, enforcing: false });
    await setPilot("ON");
    expect((await deps!.readState()).enforcing).toBe(true);
  });

  it("records a message change and turning off, newest first in the history", async () => {
    await setSystemMaintenance({ id: extraAdminId, role: Role.ADMIN }, { enabled: true, message: "Nearly done, back by 3.30pm." });
    const off = await setSystemMaintenance({ id: adminId, role: Role.ADMIN }, { enabled: false, message: "Nearly done, back by 3.30pm." });
    expect(off).toMatchObject({ enabled: false, enforcing: false });
    const history = await maintenanceHistory();
    expect(history.map((row) => [row.action, row.byName])).toEqual([
      ["SYSTEM_MAINTENANCE_OFF", "Hannah Lee"],
      ["SYSTEM_MAINTENANCE_MESSAGE", "Omar Diaz"],
      ["SYSTEM_MAINTENANCE_ON", "Hannah Lee"],
    ]);
    expect((await deps!.readState()).enforcing).toBe(false);
  });

  it("keeps who closed it and when, an expected-back time, and how long it was closed", async () => {
    await setPilot("ON");
    await m.client.auditLog.deleteMany({ where: { entity: "SystemMaintenance" } });
    const start = new Date("2026-12-20T03:00:00.000Z");
    const back = "2026-12-20T03:30:00.000Z";
    await expect(
      setSystemMaintenance({ id: adminId, role: Role.ADMIN }, { enabled: true, message: MESSAGE, expectedBackAt: "2026-12-20T02:59:00.000Z" }, start),
    ).rejects.toMatchObject({ status: 400, code: "INVALID_EXPECTED_BACK" });
    await expect(
      setSystemMaintenance({ id: adminId, role: Role.ADMIN }, { enabled: true, message: MESSAGE, expectedBackAt: "2026-12-28T03:00:00.000Z" }, start),
    ).rejects.toMatchObject({ code: "INVALID_EXPECTED_BACK" });
    const on = await setSystemMaintenance({ id: adminId, role: Role.ADMIN }, { enabled: true, message: MESSAGE, expectedBackAt: back }, start);
    expect(on).toMatchObject({ enabled: true, startedAt: start.toISOString(), startedByName: "Hannah Lee", expectedBackAt: back });
    // A later save without the field keeps the time; the start stays with the first administrator.
    const later = new Date("2026-12-20T03:40:00.000Z");
    const kept = await setSystemMaintenance({ id: extraAdminId, role: Role.ADMIN }, { enabled: true, message: "Nearly done, thank you." }, later);
    expect(kept).toMatchObject({ startedAt: start.toISOString(), startedByName: "Hannah Lee", expectedBackAt: back });
    // A passed time is shown as overdue; it never opens the system.
    expect((await deps!.readState()).enforcing).toBe(true);
    const extended = await setSystemMaintenance(
      { id: extraAdminId, role: Role.ADMIN },
      { enabled: true, message: "Nearly done, thank you.", expectedBackAt: "2026-12-20T04:00:00.000Z" },
      later,
    );
    expect(extended.expectedBackAt).toBe("2026-12-20T04:00:00.000Z");
    const off = await setSystemMaintenance({ id: adminId, role: Role.ADMIN }, { enabled: false, message: "Nearly done, thank you." }, new Date("2026-12-20T03:45:00.000Z"));
    expect(off).toMatchObject({ enabled: false, startedAt: null, startedByName: null, expectedBackAt: null });
    const history = await maintenanceHistory();
    expect(history.map((row) => row.action)).toEqual([
      "SYSTEM_MAINTENANCE_OFF",
      "SYSTEM_MAINTENANCE_EXPECTED_BACK",
      "SYSTEM_MAINTENANCE_MESSAGE",
      "SYSTEM_MAINTENANCE_ON",
    ]);
    expect(history[0].closedMinutes).toBe(45);
    expect(history[1].expectedBackAt).toBe("2026-12-20T04:00:00.000Z");
    expect(history[3].expectedBackAt).toBe(back);
  });

  it("checks administrators live: main role or added role, active only", async () => {
    expect(await deps!.isActiveAdmin(adminId)).toBe(true);
    expect(await deps!.isActiveAdmin(extraAdminId)).toBe(true);
    expect(await deps!.isActiveAdmin(opsId)).toBe(false);
    expect(await deps!.isActiveAdmin(goneAdminId)).toBe(false);
    expect(await deps!.isActiveAdmin(`missing-${run}`)).toBe(false);
  });
});

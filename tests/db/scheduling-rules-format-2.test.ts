// @vitest-environment node
/**
 * Rules format 2 on PostgreSQL (2026-12-23): a store whose versions were all
 * saved in format 1 (before "Stop at a multiple of the assigned hours"
 * existed) keeps loading with the multiple off; the owner then publishes 4×
 * through the locked flow; from its effective day the setting is mirrored and
 * the clock rule stops a job with assigned hours only at four times them.
 */
import { randomUUID } from "node:crypto";
import { PrismaClient, Role } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ client: null as unknown as PrismaClient }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: new Proxy({}, { get(_t, key) { const value = (m.client as unknown as Record<string | symbol, unknown>)[key]; return typeof value === "function" ? value.bind(m.client) : value; } }) }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/security/admin-verification", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/security/admin-verification")>();
  return {
    ...original,
    verifySensitiveAction: vi.fn(async (_userId: string, credentials: { pin?: string } | null) => {
      if (credentials?.pin !== "2468") throw new original.SensitiveVerificationError("INVALID_SECURITY_VERIFICATION");
      return true;
    }),
  };
});

import { DEFAULT_SETTINGS, getTransactionAppSettings } from "@/lib/settings";
import { format1ChecksumOf, loadSchedulingRuleBook, originalValuesFromSettings, SCHEDULING_RULES_SCHEMA_VERSION } from "@/lib/scheduling-rules/store";
import { publishRules, unlockRules } from "@/lib/scheduling-rules/service";
import { canonicalFormat1RuleValues } from "@/lib/scheduling-rules/values";
import { resolveClockRuleForLog } from "@/lib/time/clock-rules";

const url = process.env.SNEEK_TEST_DATABASE_URL;
const tag = `sched2-${randomUUID().slice(0, 8)}`;
const adminId = `${tag}-admin`;
const adminSession = { user: { id: adminId, role: "ADMIN", heldRoles: ["ADMIN"] } } as any;
const T0 = new Date("2026-12-23T01:00:00Z"); // 12:00 Sydney, 23 Dec 2026
const DAY_AFTER = new Date("2026-12-23T13:30:00Z"); // 00:30 Sydney, 24 Dec

async function reset() {
  await m.client.schedulingRuleSnapshot.deleteMany({});
  await m.client.schedulingRuleVersion.deleteMany({});
  await m.client.auditLog.deleteMany({ where: { entity: "SchedulingRules" } });
  await m.client.appSetting.deleteMany({ where: { OR: [{ key: "app" }, { key: { startsWith: "scheduling_rules_unlock:" } }] } });
}

describe.skipIf(!url)("scheduling rules format 2 (database)", () => {
  beforeAll(async () => {
    const parsed = new URL(url!);
    if (parsed.hostname !== "127.0.0.1" || parsed.port !== "55439") throw new Error("Dedicated loopback fixture DB required");
    m.client = new PrismaClient({ datasources: { db: { url } } });
    await m.client.$connect();
    await m.client.user.create({ data: { id: adminId, email: `${tag}@example.invalid`, name: "Ada", role: Role.ADMIN } });
  });
  afterAll(async () => {
    if (!m.client) return;
    await reset();
    await m.client.auditLog.deleteMany({ where: { userId: adminId } });
    await m.client.user.deleteMany({ where: { id: adminId } });
    await m.client.$disconnect();
  });
  beforeEach(async () => {
    await reset();
    // A settings row from before the field existed: no assignedHoursMultiple.
    const { assignedHoursMultiple: _dropped, ...oldClock } = DEFAULT_SETTINGS.autoClockOut;
    await m.client.appSetting.create({ data: { key: "app", value: { ...DEFAULT_SETTINGS, autoClockOut: { ...oldClock, stopAtEstimatedDuration: true } } as any } });
    // Version 1 exactly as the format-1 code saved it.
    const values = originalValuesFromSettings({ ...DEFAULT_SETTINGS, autoClockOut: { ...DEFAULT_SETTINGS.autoClockOut, stopAtEstimatedDuration: true } }).values;
    await m.client.schedulingRuleVersion.create({
      data: {
        version: 1, kind: "ORIGINAL", values: canonicalFormat1RuleValues(values), checksum: format1ChecksumOf(values), schemaVersion: 1,
        effectiveFrom: "2000-01-01", appliesToExisting: false, reason: "Original (current behaviour)", activatedAt: new Date("2026-11-14T00:00:00Z"),
      },
    });
  });

  it("loads a format-1 store unchanged, with the multiple off, and rewrites nothing", async () => {
    const before = await m.client.schedulingRuleVersion.findMany();
    const book = await loadSchedulingRuleBook(m.client, T0);
    expect(book.live.version).toBe(1);
    expect(book.live.values["jobs.autoClockOutAssignedMultiple"]).toBe(0);
    expect(book.live.values["jobs.autoClockOutStopAtEstimate"]).toBe(true);
    const after = await m.client.schedulingRuleVersion.findMany();
    expect(after).toEqual(before);
    const settings = await getTransactionAppSettings(m.client);
    expect(settings.autoClockOut.assignedHoursMultiple).toBe(0);
  });

  it("publishes 4× as a format-2 version through the locked flow; from its day the clock rule uses it", async () => {
    const book = await loadSchedulingRuleBook(m.client, T0);
    const { token } = await unlockRules(adminSession, { pin: "2468" }, T0);
    await publishRules(adminSession, {
      token, credentials: { pin: "2468" }, values: { ...book.live.values, "jobs.autoClockOutAssignedMultiple": 4 },
      effectiveFrom: "2026-12-24", reason: "Owner: clock out only after four times the assigned hours", expectedLatestVersion: 1,
      appliesToExisting: false, confirmed: true, kind: "EDIT",
    }, T0);
    const stored = await m.client.schedulingRuleVersion.findUnique({ where: { version: 2 } });
    expect(stored?.schemaVersion).toBe(SCHEDULING_RULES_SCHEMA_VERSION);
    expect((stored?.values as Record<string, unknown>)["jobs.autoClockOutAssignedMultiple"]).toBe(4);
    const audit = await m.client.auditLog.findFirst({ where: { action: "SCHEDULING_RULES_PUBLISHED" } });
    expect(audit?.after).toMatchObject({ changes: [{ key: "jobs.autoClockOutAssignedMultiple", from: 0, to: 4 }] });

    // Not live today.
    expect((await getTransactionAppSettings(m.client)).autoClockOut.assignedHoursMultiple).toBe(0);
    // Live from tomorrow, read back from the mixed-format store and mirrored.
    const live = await loadSchedulingRuleBook(m.client, DAY_AFTER);
    expect(live.live.version).toBe(2);
    const settings = await getTransactionAppSettings(m.client);
    expect(settings.autoClockOut.assignedHoursMultiple).toBe(4);

    const job = { scheduledDate: new Date("2026-12-24T00:00:00Z"), dueTime: "12:00", endTime: null, estimatedHours: 2 };
    const rule = resolveClockRuleForLog({ job, startedAt: new Date("2026-12-23T22:00:00Z"), settings });
    expect(rule).toMatchObject({ source: "ASSIGNED_MULTIPLE", allowedDurationMinutes: 480 });
  });
});

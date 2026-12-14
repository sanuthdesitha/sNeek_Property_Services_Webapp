// @vitest-environment node
/**
 * QA 48-hour clock reminders on PostgreSQL (pilot "QA fix reminders"): pilot
 * off queues nothing; on, the cleaner and the office each get one inbox
 * notice at 36 h and one at 48 h per issue, never twice across sweeps; a
 * fixed issue, an issue that passed the moment before the pilot was switched
 * on, and an issue outside a scoped pilot get none; the record never says
 * more than the pipeline took.
 */
import { randomUUID } from "node:crypto";
import { PrismaClient, type Prisma } from "@prisma/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ client: null as unknown as PrismaClient }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({
  db: new Proxy({}, {
    get(_target, key) {
      const value = (m.client as unknown as Record<string | symbol, unknown>)[key];
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(m.client) : value;
    },
  }),
}));

import { sweepQaFixReminders } from "@/lib/quality/fix-reminders";
import { clearPilotCache, PILOT_SETTING_KEY } from "@/lib/pilots/state";

const url = process.env.SNEEK_TEST_DATABASE_URL;
const tag = `qfr-${randomUUID().slice(0, 8)}`;
const id = (name: string) => `${tag}-${name}`;
const USERS = ["admin", "ops", "cleaner", "other", "inspector"].map(id);
const HOUR = 3_600_000;
const OPS_KEY = "ops_feature_permissions_v1";
let savedOpsPolicy: Prisma.JsonValue | undefined;
const NOW = new Date("2026-11-28T12:00:00Z");
const ON_SINCE = new Date(NOW.getTime() - 72 * HOUR);

async function setPilot(value: Record<string, unknown> | null) {
  await m.client.appSetting.deleteMany({ where: { key: PILOT_SETTING_KEY } });
  if (value) await m.client.appSetting.create({ data: { key: PILOT_SETTING_KEY, value: { "qa-fix-reminders": value } as object } });
  clearPilotCache();
}

const ON = { mode: "ON", userIds: [], propertyIds: [], onSince: ON_SINCE.toISOString(), changedAt: ON_SINCE.toISOString(), changedById: null };

async function issue(name: string, hoursAgo: number, data: { status?: "PENDING" | "FIXED_BY_QA" | "RETURNED_TO_CLEANER"; cleaner?: string } = {}) {
  return m.client.qaIssue.create({
    data: {
      id: id(name),
      jobId: id("job"),
      propertyId: id("property"),
      cleanerId: id(data.cleaner ?? "cleaner"),
      raisedById: id("inspector"),
      category: "bathroom",
      description: `Mould on the shower screen ${name}`,
      severity: "MAJOR",
      rectificationStatus: data.status ?? "PENDING",
      createdAt: new Date(NOW.getTime() - hoursAgo * HOUR),
    },
  });
}

async function intents() {
  return m.client.notificationIntent.findMany({ where: { recipientId: { in: USERS } }, orderBy: { createdAt: "asc" } });
}

async function sweep(at: Date = NOW) {
  clearPilotCache();
  return sweepQaFixReminders(at);
}

describe.skipIf(!url)("QA fix reminders (PostgreSQL)", () => {
  beforeAll(async () => {
    const parsed = new URL(url!);
    if (parsed.hostname !== "127.0.0.1" || parsed.port !== "55439") throw new Error("Dedicated loopback fixture database required");
    m.client = new PrismaClient({ datasources: { db: { url } } });
    await m.client.$connect();
    savedOpsPolicy = (await m.client.appSetting.findUnique({ where: { key: OPS_KEY } }))?.value;
  });

  beforeEach(async () => {
    await m.client.user.createMany({
      data: [
        { id: id("admin"), email: `${id("admin")}@example.invalid`, role: "ADMIN", name: "Office Admin" },
        { id: id("ops"), email: `${id("ops")}@example.invalid`, role: "OPS_MANAGER", name: "Office Ops" },
        { id: id("cleaner"), email: `${id("cleaner")}@example.invalid`, role: "CLEANER", name: "Casey Cleaner" },
        { id: id("other"), email: `${id("other")}@example.invalid`, role: "CLEANER", name: "Other Cleaner" },
        { id: id("inspector"), email: `${id("inspector")}@example.invalid`, role: "QA_INSPECTOR", name: "Ivy Inspector" },
      ],
    });
    await m.client.client.create({ data: { id: id("client"), name: `${tag} client` } });
    // Since 2026-12-14 an operations manager with no pack assignment has no access, so the
    // office reminder (QA_ISSUE_OFFICE, quality feature) reaches the manager only through an explicit pack.
    const opsPolicy = { revision: 1, presets: [], assignments: { [id("ops")]: { presetId: "existing", overrides: { quality: "manage" } } } };
    await m.client.appSetting.upsert({ where: { key: OPS_KEY }, create: { key: OPS_KEY, value: opsPolicy }, update: { value: opsPolicy } });
    await m.client.property.create({ data: { id: id("property"), clientId: id("client"), name: `${tag} Unit 4`, address: "1 Fixture Street", suburb: "Sydney" } });
    await m.client.job.create({
      data: { id: id("job"), jobNumber: id("job"), propertyId: id("property"), jobType: "AIRBNB_TURNOVER", status: "COMPLETED", scheduledDate: new Date("2026-11-25T00:00:00Z") },
    });
  });

  afterEach(async () => {
    await m.client.qaFixNotice.deleteMany({ where: { qaIssueId: { startsWith: tag } } });
    await m.client.notificationAttempt.deleteMany({ where: { intent: { recipientId: { in: USERS } } } });
    await m.client.notificationIntent.deleteMany({ where: { recipientId: { in: USERS } } });
    await m.client.notification.deleteMany({ where: { userId: { in: USERS } } });
    await m.client.qaIssue.deleteMany({ where: { id: { startsWith: tag } } });
    await m.client.job.deleteMany({ where: { id: { startsWith: tag } } });
    await m.client.property.deleteMany({ where: { id: id("property") } });
    await m.client.client.deleteMany({ where: { id: id("client") } });
    await m.client.user.deleteMany({ where: { id: { in: USERS } } });
    await m.client.appSetting.deleteMany({ where: { key: OPS_KEY } });
    await setPilot(null);
  });

  afterAll(async () => {
    if (!m.client) return;
    if (savedOpsPolicy !== undefined) {
      await m.client.appSetting.upsert({ where: { key: OPS_KEY }, create: { key: OPS_KEY, value: savedOpsPolicy as Prisma.InputJsonValue }, update: { value: savedOpsPolicy as Prisma.InputJsonValue } });
    }
    await m.client.$disconnect();
  });

  it("pilot off (nothing saved, or Off): nothing is claimed or queued", async () => {
    await issue("a", 40);
    await setPilot(null);
    expect(await sweep()).toMatchObject({ pilot: "off", notices: 0 });
    await setPilot({ ...ON, mode: "OFF", onSince: null });
    expect(await sweep()).toMatchObject({ pilot: "off", notices: 0 });
    expect(await m.client.qaFixNotice.count({ where: { qaIssueId: { startsWith: tag } } })).toBe(0);
    expect(await intents()).toHaveLength(0);
  });

  it("36 h: one inbox reminder to the cleaner and the office, once across sweeps; at 48 h one overdue alert", async () => {
    await issue("b", 37);
    await setPilot(ON);
    expect(await sweep()).toMatchObject({ pilot: "on", notices: 1, failed: 0 });
    expect(await sweep()).toMatchObject({ notices: 0 });
    let rows = await intents();
    expect(rows.map((row) => row.recipientId).sort()).toEqual([id("admin"), id("cleaner"), id("ops")].sort());
    expect(new Set(rows.map((row) => row.transport))).toEqual(new Set(["INBOX"]));
    expect(new Set(rows.map((row) => row.eventKey))).toEqual(new Set(["qa_fix.reminder_36h"]));
    expect(rows.every((row) => !(row.envelope as { mobilePushCategory?: string }).mobilePushCategory)).toBe(true);
    const notice = await m.client.qaFixNotice.findUniqueOrThrow({ where: { qaIssueId_kind: { qaIssueId: id("b"), kind: "REMINDER_36H" } } });
    expect(["IN_INBOX", "QUEUED"]).toContain(notice.state);

    // Twelve hours later the same issue is overdue: one alert, then never again.
    const later = new Date(NOW.getTime() + 12 * HOUR);
    expect(await sweep(later)).toMatchObject({ notices: 1 });
    expect(await sweep(later)).toMatchObject({ notices: 0 });
    rows = await intents();
    expect(rows.filter((row) => row.eventKey === "qa_fix.overdue_48h").map((row) => row.recipientId).sort()).toEqual([id("admin"), id("cleaner"), id("ops")].sort());
    expect(rows).toHaveLength(6);
    // Nothing about the issue changed.
    expect((await m.client.qaIssue.findUniqueOrThrow({ where: { id: id("b") } })).rectificationStatus).toBe("PENDING");
  });

  it("past 48 h at the first sweep: only the overdue alert (the 36 h reminder is not sent late)", async () => {
    await issue("c", 50);
    await setPilot(ON);
    await sweep();
    const kinds = (await m.client.qaFixNotice.findMany({ where: { qaIssueId: id("c") } })).map((row) => row.kind);
    expect(kinds).toEqual(["OVERDUE_48H"]);
  });

  it("no notice for a fixed issue, an issue under 36 h, or one whose 48 h passed before the pilot was switched on", async () => {
    await issue("fixed", 40, { status: "FIXED_BY_QA" });
    await issue("young", 20);
    await issue("old", 200);
    await setPilot(ON);
    expect(await sweep()).toMatchObject({ notices: 0 });
    expect(await intents()).toHaveLength(0);
  });

  it("scoped pilot: only issues whose cleaner or property is chosen", async () => {
    await issue("mine", 40, { cleaner: "cleaner" });
    await issue("theirs", 40, { cleaner: "other" });
    await setPilot({ ...ON, mode: "SCOPED", userIds: [id("other")] });
    await sweep();
    const notices = await m.client.qaFixNotice.findMany({ where: { qaIssueId: { startsWith: tag } } });
    expect(notices.map((row) => row.qaIssueId)).toEqual([id("theirs")]);
    const cleanerIntents = (await intents()).filter((row) => row.recipientId === id("cleaner") || row.recipientId === id("other"));
    expect(cleanerIntents.map((row) => row.recipientId)).toEqual([id("other")]);
  });

  it("an operations manager without the Quality pack is not told; a deactivated cleaner is recorded as not reached", async () => {
    const value = { revision: 1, presets: [], assignments: { [id("ops")]: { presetId: "existing", overrides: { quality: "off" } } } };
    await m.client.appSetting.upsert({ where: { key: OPS_KEY }, create: { key: OPS_KEY, value }, update: { value } });
    await m.client.user.update({ where: { id: id("cleaner") }, data: { isActive: false } });
    await issue("d", 40);
    await setPilot(ON);
    await sweep();
    const rows = await intents();
    expect(rows.map((row) => row.recipientId)).toEqual([id("admin")]);
    const notice = await m.client.qaFixNotice.findUniqueOrThrow({ where: { qaIssueId_kind: { qaIssueId: id("d"), kind: "REMINDER_36H" } } });
    const outcomes = notice.outcomes as Array<{ userId: string; audience: string; state: string; errorCode: string | null }>;
    expect(outcomes.find((row) => row.audience === "cleaner")).toMatchObject({ state: "skipped" });
    expect(outcomes.find((row) => row.userId === id("ops"))).toMatchObject({ state: "skipped", errorCode: "recipient_not_in_scope" });
  });
});

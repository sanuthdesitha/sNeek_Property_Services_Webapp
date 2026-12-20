// @vitest-environment node
/**
 * "Hold job" on PostgreSQL (2026-12-20): an unfinished job is taken off a
 * submitted invoice as an amendment (original kept, audit row, payee told);
 * the job and the extra pay on its line go back to the payee; a retry replays;
 * an approved invoice is refused; nothing is held while testing as someone else.
 */
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ client: null as unknown as PrismaClient, sent: [] as Array<{ subject: string }> }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({
  db: new Proxy({}, {
    get(_target, key) {
      const value = (m.client as unknown as Record<string | symbol, unknown>)[key];
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(m.client) : value;
    },
  }),
}));
vi.mock("resend", () => ({
  Resend: class {
    emails = {
      send: async (payload: { subject: string }) => {
        m.sent.push({ subject: payload.subject });
        return { data: { id: `ext-${m.sent.length}` }, error: null };
      },
    };
  },
}));
vi.mock("@/lib/notifications/safeguards/gate", async () => {
  const actual = await vi.importActual<typeof import("@/lib/notifications/safeguards/gate")>("@/lib/notifications/safeguards/gate");
  return { ...actual, guardOutbound: vi.fn(async () => ({ allowed: true, eventId: null, messageClass: "NORMAL" })), recordOutboundOutcome: vi.fn(async () => undefined), refuseOversizedSend: vi.fn(async () => null) };
});

import { holdUnfinishedJobs, type HoldRequest } from "@/lib/cleaner/invoice-amend";
import { heldJobsOf } from "@/lib/cleaner/invoice-hold-rules";
import { priorJobPayments } from "@/lib/cleaner/invoice-started-jobs";
import { unfinishedJobsBySubmission } from "@/lib/cleaner/invoice-unfinished";
import { cleanerInvoiceLines, cleanerUnfinishedSummary } from "@/lib/cleaner/invoice-review-extras";

const url = process.env.SNEEK_TEST_DATABASE_URL;
const tag = `cih-${randomUUID().slice(0, 8)}`;
const id = (name: string) => `${tag}-${name}`;
const admin = { userId: id("admin"), role: "ADMIN", impersonating: false };
const ops = { userId: id("ops"), role: "OPS_MANAGER", impersonating: false };
const users = [id("admin"), id("ops"), id("cleaner")];
const lineData = {
  contact: { name: "Payee" },
  payeeRole: "CLEANER",
  jobIds: [id("done"), id("started"), id("paused")],
  partJobs: { [id("started")]: { paidBase: 70, hours: 2, state: "STARTED" }, [id("paused")]: { paidBase: 35, hours: 1, state: "PAUSED" } },
  lines: [
    { kind: "CLEANING", category: "LABOUR", description: `1 Dec · ${tag} House`, quantity: 1, unitAmount: 105 },
    { kind: "CLEANING", category: "LABOUR", description: `2 Dec · ${tag} House`, quantity: 1, unitAmount: 80, partJobId: id("started"), partExtras: 10 },
    { kind: "CLEANING", category: "LABOUR", description: `3 Dec · ${tag} House`, quantity: 1, unitAmount: 35, partJobId: id("paused"), partExtras: 0 },
  ],
};

async function submission(name: string, status = "SUBMITTED") {
  return m.client.cleanerInvoiceSubmission.create({
    data: { id: id(name), cleanerId: id("cleaner"), periodStart: new Date("2026-12-01T00:00:00Z"), periodEnd: new Date("2026-12-15T00:00:00Z"), hours: 6, totalAmount: 220, jobCount: 3, lineData, status },
  });
}

function request(row: { updatedAt: Date; amendmentCount: number }, jobIds: string[]): HoldRequest {
  return { requestKey: randomUUID(), expectedUpdatedAt: row.updatedAt.toISOString(), expectedRevision: row.amendmentCount, jobIds };
}

describe.skipIf(!url)("hold an unfinished job on a cleaner invoice (PostgreSQL)", () => {
  beforeAll(async () => {
    const parsed = new URL(url!);
    if (!["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname)) throw new Error("Explicit loopback PostgreSQL required");
    process.env.RESEND_API_KEY = "re_test_stub";
    process.env.APP_BASE_URL = "https://app.example.invalid";
    m.client = new PrismaClient({ datasources: { db: { url } } });
    await m.client.$connect();
  });
  beforeEach(async () => {
    m.sent.length = 0;
    await m.client.user.createMany({ data: [
      { id: id("admin"), email: `${id("admin")}@example.invalid`, role: "ADMIN", name: "Office Admin" },
      { id: id("ops"), email: `${id("ops")}@example.invalid`, role: "OPS_MANAGER", name: "Office Ops" },
      { id: id("cleaner"), email: `${id("cleaner")}@example.invalid`, role: "CLEANER", name: "Pat Payee" },
    ] });
    await m.client.client.create({ data: { id: id("client"), name: `${tag} Stays` } });
    await m.client.property.create({ data: { id: id("property"), name: `${tag} House`, clientId: id("client"), address: "1 Beach Rd", suburb: "Bondi" } });
    for (const [name, status] of [["done", "SUBMITTED"], ["started", "IN_PROGRESS"], ["paused", "PAUSED"]] as const) {
      await m.client.job.create({ data: { id: id(name), jobNumber: id(name), propertyId: id("property"), jobType: "GENERAL_CLEAN", status, scheduledDate: new Date("2026-12-02T00:00:00Z") } });
    }
    await m.client.timeLog.create({ data: { jobId: id("started"), userId: id("cleaner"), startedAt: new Date("2026-12-02T01:00:00Z"), stoppedAt: new Date("2026-12-02T03:00:00Z"), durationM: 120 } });
  });
  afterEach(async () => {
    await m.client.auditLog.deleteMany({ where: { userId: { in: users } } });
    await m.client.notificationAttempt.deleteMany({ where: { intent: { recipientId: { in: users } } } });
    await m.client.notificationIntent.deleteMany({ where: { recipientId: { in: users } } });
    await m.client.notification.deleteMany({ where: { userId: { in: users } } });
    await m.client.appSetting.deleteMany({ where: { key: { startsWith: "notificationDispatch:" }, value: { path: ["recipientId"], equals: id("cleaner") } } });
    await m.client.cleanerPayAdjustment.deleteMany({ where: { cleanerId: id("cleaner") } });
    await m.client.cleanerInvoiceRevision.deleteMany({ where: { submissionId: { startsWith: tag } } });
    await m.client.cleanerInvoiceSubmission.deleteMany({ where: { id: { startsWith: tag } } });
    await m.client.timeLog.deleteMany({ where: { jobId: { startsWith: tag } } });
    await m.client.job.deleteMany({ where: { id: { startsWith: tag } } });
    await m.client.property.deleteMany({ where: { id: id("property") } });
    await m.client.client.deleteMany({ where: { id: id("client") } });
    await m.client.user.deleteMany({ where: { id: { in: users } } });
  });
  afterAll(async () => m.client?.$disconnect());

  it("reads the unfinished jobs for the office and the payee before any hold", async () => {
    const row = await submission("a");
    const open = await unfinishedJobsBySubmission([row]);
    expect(open.get(row.id)?.map((job) => [job.jobId, job.state])).toEqual([[id("started"), "IN_PROGRESS"], [id("paused"), "PAUSED"]]);
    const lines = await cleanerInvoiceLines({ cleanerId: id("cleaner"), lineData: row.lineData });
    expect(lines[1].work).toMatchObject({ partJob: true, addedByCleaner: false, state: "IN_PROGRESS", formSubmitted: false, recordedMinutes: 120 });
    expect(lines[2].work).toMatchObject({ partJob: true, addedByCleaner: true, state: "PAUSED", recordedMinutes: null });
    expect(lines[0].work).toMatchObject({ partJob: false, state: "FINISHED" });
    expect(cleanerUnfinishedSummary(lines, row.lineData, row.totalAmount)).toMatchObject({ count: 2, amount: 115, totalWithoutUnfinished: 105 });
  });

  it("holds one job: line removed, total and hours reduced, job and its extra pay handed back, payee told, original kept", async () => {
    const row = await submission("b");
    const extra = await m.client.cleanerPayAdjustment.create({
      data: { jobId: id("started"), cleanerId: id("cleaner"), type: "FIXED", requestedAmount: 10, approvedAmount: 10, status: "APPROVED", includedInCleanerInvoiceId: row.id, includedInCleanerInvoiceAt: new Date() },
    });
    const kept = await m.client.cleanerPayAdjustment.create({
      data: { jobId: id("done"), cleanerId: id("cleaner"), type: "FIXED", requestedAmount: 5, approvedAmount: 5, status: "APPROVED", includedInCleanerInvoiceId: row.id, includedInCleanerInvoiceAt: new Date() },
    });
    const outcome = await holdUnfinishedJobs({ id: row.id, actor: ops, request: request(row, [id("started")]) });
    expect(outcome).toMatchObject({ ok: true, replayed: false, revision: 1, beforeTotal: 220, afterTotal: 140 });
    const after = await m.client.cleanerInvoiceSubmission.findUniqueOrThrow({ where: { id: row.id } });
    expect(after).toMatchObject({ status: "SUBMITTED", totalAmount: 140, hours: 4, jobCount: 2, amendmentCount: 1 });
    const data = after.lineData as { jobIds: string[]; lines: unknown[]; partJobs: Record<string, unknown> };
    expect(data.jobIds).toEqual([id("done"), id("paused")]);
    expect(data.lines).toHaveLength(2);
    expect(Object.keys(data.partJobs)).toEqual([id("paused")]);
    expect(heldJobsOf(after.lineData)).toMatchObject([{ jobId: id("started"), amount: 80, revision: 1 }]);
    // The held job is owed in full on a later invoice; the other part job keeps what it was paid.
    const prior = priorJobPayments([after.lineData]);
    expect(prior.fullyInvoiced.has(id("started"))).toBe(false);
    expect(prior.partPaidBase.has(id("started"))).toBe(false);
    expect(prior.partPaidBase.get(id("paused"))).toBe(35);
    // Extra pay on the held line goes back; extra pay on another job stays claimed.
    expect((await m.client.cleanerPayAdjustment.findUniqueOrThrow({ where: { id: extra.id } })).includedInCleanerInvoiceId).toBeNull();
    expect((await m.client.cleanerPayAdjustment.findUniqueOrThrow({ where: { id: kept.id } })).includedInCleanerInvoiceId).toBe(row.id);
    const revision = await m.client.cleanerInvoiceRevision.findFirstOrThrow({ where: { submissionId: row.id } });
    expect(revision).toMatchObject({ actorUserId: id("ops"), actorRole: "OPS_MANAGER", beforeTotal: 220, afterTotal: 140, statusBefore: "SUBMITTED", statusAfter: "SUBMITTED" });
    expect(revision.reason).toContain("taken off this invoice by the office");
    expect((revision.beforeLines as unknown[]).length).toBe(3);
    const audit = await m.client.auditLog.findFirstOrThrow({ where: { entityId: row.id, action: "CLEANER_INVOICE_AMENDED" } });
    expect(audit.after).toMatchObject({ heldJobIds: [id("started")], effectiveRole: "OPS_MANAGER" });
    expect(await m.client.notification.count({ where: { userId: id("cleaner") } })).toBeGreaterThan(0);
    expect((await unfinishedJobsBySubmission([after])).get(row.id)?.map((job) => job.jobId)).toEqual([id("paused")]);
  });

  it("replays a retry with the same key and refuses a stale second hold", async () => {
    const row = await submission("c");
    const first = request(row, [id("started")]);
    expect(await holdUnfinishedJobs({ id: row.id, actor: admin, request: first })).toMatchObject({ ok: true, replayed: false });
    expect(await holdUnfinishedJobs({ id: row.id, actor: admin, request: first })).toMatchObject({ ok: true, replayed: true, revision: 1 });
    expect(await m.client.cleanerInvoiceRevision.count({ where: { submissionId: row.id } })).toBe(1);
    const stale = await holdUnfinishedJobs({ id: row.id, actor: admin, request: request(row, [id("paused")]) });
    expect(stale).toMatchObject({ ok: false, status: 409 });
    expect((await m.client.cleanerInvoiceSubmission.findUniqueOrThrow({ where: { id: row.id } })).totalAmount).toBe(140);
  });

  it("refuses an approved invoice, a finished job, and anyone testing as someone else; nothing changes", async () => {
    const approved = await submission("d", "APPROVED");
    const refused = await holdUnfinishedJobs({ id: approved.id, actor: admin, request: request(approved, [id("started")]) });
    expect(refused).toMatchObject({ ok: false, status: 409 });
    if (!refused.ok) expect(refused.reason).toContain("only while the invoice is Submitted");
    const row = await submission("e");
    expect(await holdUnfinishedJobs({ id: row.id, actor: admin, request: request(row, [id("done")]) })).toMatchObject({ ok: false, status: 409 });
    expect(await holdUnfinishedJobs({ id: row.id, actor: { ...admin, impersonating: true }, request: request(row, [id("started")]) })).toMatchObject({ ok: false, status: 403 });
    expect(await m.client.cleanerInvoiceRevision.count({ where: { submissionId: { in: [approved.id, row.id] } } })).toBe(0);
    expect((await m.client.cleanerInvoiceSubmission.findUniqueOrThrow({ where: { id: row.id } })).totalAmount).toBe(220);
  });
});

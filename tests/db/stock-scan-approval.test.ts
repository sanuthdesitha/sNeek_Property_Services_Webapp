// @vitest-environment node
/**
 * Security review 2026-12-14, owner decision: cleaners may read and change
 * stock at any property through the scan flow, but their numbers only reach
 * stock levels once the office approves them. Real PostgreSQL
 * (SNEEK_TEST_DATABASE_URL, loopback 55439):
 *  - a cleaner's scanned count and quick scans write no PropertyStock or
 *    StockTx; they become ONE SUBMITTED stock run per cleaner per property;
 *  - quick-scan adds build on the figure already submitted;
 *  - the office is told once (inbox intent), only ADMIN and managers whose
 *    inventory pack allows read;
 *  - approve applies through the existing stock-run apply, reject leaves stock;
 *  - a decided submission never gains lines; ADMIN still writes directly;
 *  - another cleaner cannot open the submission; office-requested runs open
 *    only at the cleaner's assigned properties.
 */
import { randomUUID } from "node:crypto";
import { PrismaClient, Role, StockRunStatus } from "@prisma/client";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ client: null as unknown as PrismaClient, session: null as unknown }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: new Proxy({}, { get: (_target, key) => { const value = (m.client as unknown as Record<string | symbol, unknown>)[key]; return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(m.client) : value; } }) }));
vi.mock("@/lib/settings", async (importOriginal) => ({ ...(await importOriginal<object>()), getAppSettings: async () => ({ timezone: "Australia/Sydney", notificationDefaults: { categories: {} } }) }));
vi.mock("@/lib/auth/session", () => ({ requireRole: async () => m.session, requireSession: async () => m.session }));
// Delivery is the pipeline's concern; these tests check what is queued.
vi.mock("@/lib/notifications/inline-dispatch", () => ({ deliverInboxIntentsNow: async () => new Map() }));
vi.mock("@/lib/inventory/notifications", () => ({ notifyScanCountCompleted: async () => ({ itemsNeeded: 0 }) }));

import { POST as quickScan } from "@/app/api/inventory/quick-scan/route";
import { POST as applyCount } from "@/app/api/inventory/scan/apply/route";
import { getStockRun, listStockRuns, updateStockRun } from "@/lib/inventory/stock-runs";

const url = process.env.SNEEK_TEST_DATABASE_URL;
const tag = randomUUID().slice(0, 8);
const id = (name: string) => `ssa-${tag}-${name}`;
const admin = { id: id("admin"), role: Role.ADMIN };
const opsRead = { id: id("ops-read"), role: Role.OPS_MANAGER };
const opsOff = { id: id("ops-off"), role: Role.OPS_MANAGER };
const cleaner = { id: id("cleaner"), role: Role.CLEANER };
const otherCleaner = { id: id("other"), role: Role.CLEANER };
const users = [admin, opsRead, opsOff, cleaner, otherCleaner];
const userIds = users.map((user) => user.id);
const propertyId = id("property");
const secondPropertyId = id("property-2");
const propertyIds = [propertyId, secondPropertyId];
const soapId = id("soap");
const towelId = id("towel");
const soapCode = `FIXSOAP${tag}`.toUpperCase();
const towelCode = `FIXTOWEL${tag}`.toUpperCase();
const OPS_KEY = "ops_feature_permissions_v1";

function sessionFor(user: { id: string; role: Role }) {
  return { user: { id: user.id, role: user.role, heldRoles: [user.role], name: user.id, email: `${user.id}@example.invalid` } };
}
function post(body: unknown) {
  return new NextRequest("http://localhost/api", { method: "POST", body: JSON.stringify(body) });
}
async function onHand(itemId: string, where = propertyId) {
  return (await m.client.propertyStock.findFirstOrThrow({ where: { propertyId: where, itemId } })).onHand;
}
async function submissions(userId = cleaner.id) {
  return m.client.stockRun.findMany({
    where: { requestedByUserId: userId, propertyId: { in: propertyIds } },
    include: { lines: { include: { propertyStock: { select: { itemId: true, propertyId: true } } } } },
    orderBy: { createdAt: "asc" },
  });
}

describe.skipIf(!url)("cleaner stock changes wait for office approval", () => {
  beforeAll(async () => {
    if (new URL(url!).hostname !== "127.0.0.1" || new URL(url!).port !== "55439") throw Error("Dedicated loopback fixture database required");
    m.client = new PrismaClient({ datasources: { db: { url } } });
    await m.client.user.createMany({ data: users.map((user) => ({ id: user.id, email: `${user.id}@example.invalid`, name: user.id, role: user.role })) });
    await m.client.client.create({ data: { id: id("client"), name: "Approval client" } });
    await m.client.property.createMany({ data: [
      { id: propertyId, name: "Approval property", clientId: id("client"), address: "1 Fixture St", suburb: "Fixture", inventoryEnabled: true },
      { id: secondPropertyId, name: "Second property", clientId: id("client"), address: "2 Fixture St", suburb: "Fixture", inventoryEnabled: true },
    ] });
    await m.client.inventoryItem.createMany({ data: [{ id: soapId, name: "Soap", category: "Fixture", unit: "bottle" }, { id: towelId, name: "Towels", category: "Fixture" }] });
    await m.client.itemBarcode.createMany({ data: [{ itemId: soapId, code: soapCode }, { itemId: towelId, code: towelCode }] });
  });
  beforeEach(async () => {
    await m.client.notificationAttempt.deleteMany({ where: { intent: { recipientId: { in: userIds } } } });
    await m.client.notificationIntent.deleteMany({ where: { recipientId: { in: userIds } } });
    await m.client.stockRun.deleteMany({ where: { propertyId: { in: propertyIds } } });
    await m.client.stockTx.deleteMany({ where: { propertyStock: { propertyId: { in: propertyIds } } } });
    await m.client.propertyStock.deleteMany({ where: { propertyId: { in: propertyIds } } });
    await m.client.propertyStock.createMany({ data: [
      { propertyId, itemId: soapId, onHand: 10, parLevel: 6, reorderThreshold: 2 },
      { propertyId, itemId: towelId, onHand: 8, parLevel: 8, reorderThreshold: 3 },
      { propertyId: secondPropertyId, itemId: soapId, onHand: 1 },
    ] });
    const value = { revision: 1, presets: [], assignments: { [opsRead.id]: { presetId: "existing", overrides: { inventory: "read" } }, [opsOff.id]: { presetId: "existing", overrides: { inventory: "off" } } } };
    await m.client.appSetting.upsert({ where: { key: OPS_KEY }, create: { key: OPS_KEY, value }, update: { value } });
    m.session = sessionFor(cleaner);
  });
  afterAll(async () => {
    if (!m.client) return;
    await m.client.notificationAttempt.deleteMany({ where: { intent: { recipientId: { in: userIds } } } });
    await m.client.notificationIntent.deleteMany({ where: { recipientId: { in: userIds } } });
    await m.client.stockRun.deleteMany({ where: { propertyId: { in: propertyIds } } });
    await m.client.stockTx.deleteMany({ where: { propertyStock: { propertyId: { in: propertyIds } } } });
    await m.client.propertyStock.deleteMany({ where: { propertyId: { in: propertyIds } } });
    await m.client.itemBarcode.deleteMany({ where: { itemId: { in: [soapId, towelId] } } });
    await m.client.inventoryItem.deleteMany({ where: { id: { in: [soapId, towelId] } } });
    await m.client.appSetting.deleteMany({ where: { key: OPS_KEY } });
    await m.client.property.deleteMany({ where: { id: { in: propertyIds } } });
    await m.client.client.deleteMany({ where: { id: id("client") } });
    await m.client.user.deleteMany({ where: { id: { in: userIds } } });
    await m.client.$disconnect();
  });

  it("turns a cleaner's scanned count into one pending submission and leaves stock alone", async () => {
    // Three soap scans, towels typed as 5 by hand.
    const res = await applyCount(post({ propertyId, scans: [soapCode, soapCode, soapCode], overrides: { [towelId]: 5 } }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ status: "PENDING_APPROVAL", applied: 0, submitted: 2 });
    expect(await onHand(soapId)).toBe(10);
    expect(await onHand(towelId)).toBe(8);
    expect(await m.client.stockTx.count({ where: { propertyStock: { propertyId } } })).toBe(0);

    const runs = await submissions();
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: StockRunStatus.SUBMITTED, requestedByAdmin: false });
    const byItem = new Map(runs[0].lines.map((line) => [line.propertyStock.itemId, line]));
    expect(byItem.get(soapId)).toMatchObject({ expectedOnHand: 10, countedOnHand: 3, parLevel: null, note: "Scanned" });
    expect(byItem.get(towelId)).toMatchObject({ expectedOnHand: 8, countedOnHand: 5, note: "Counted by hand" });

    // The office is told once: ADMIN and the manager whose pack allows read.
    const intents = await m.client.notificationIntent.findMany({ where: { eventKey: "stock.scan_submitted", recipientId: { in: userIds } } });
    expect(intents.map((intent) => intent.recipientId).sort()).toEqual([admin.id, opsRead.id].sort());
    expect(intents.every((intent) => intent.transport === "INBOX")).toBe(true);
  });

  it("collects quick scans into the same submission, building on the submitted figure", async () => {
    const add = () => quickScan(post({ code: soapCode, propertyId, mode: "INCREMENT" }));
    const first = await (await add()).json();
    expect(first).toMatchObject({ pending: true, onHand: 10, pendingOnHand: 11, previousOnHand: 10, changed: true });
    const second = await (await add()).json();
    expect(second).toMatchObject({ pending: true, onHand: 10, pendingOnHand: 12, previousOnHand: 11 });
    const setTowels = await quickScan(post({ code: towelCode, propertyId, mode: "SET", quantity: 2 }));
    expect(setTowels.status).toBe(200);

    expect(await onHand(soapId)).toBe(10);
    const runs = await submissions();
    expect(runs).toHaveLength(1);
    expect(runs[0].lines).toHaveLength(2);
    expect(await m.client.notificationIntent.count({ where: { eventKey: "stock.scan_submitted", recipientId: admin.id } })).toBe(1);

    // Removing more than the submitted figure is refused, not clamped.
    const tooMany = await quickScan(post({ code: towelCode, propertyId, mode: "TRANSFER", quantity: 5, toPropertyId: secondPropertyId }));
    expect(tooMany.status).toBe(409);
  });

  it("refuses a pending move to a property that does not stock the item", async () => {
    const res = await quickScan(post({ code: towelCode, propertyId, mode: "TRANSFER", quantity: 1, toPropertyId: secondPropertyId }));
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "NOT_STOCKED_THERE" });
    expect(await submissions()).toHaveLength(0);
  });

  it("records a pending move at both properties without moving stock", async () => {
    const res = await quickScan(post({ code: soapCode, propertyId, mode: "TRANSFER", quantity: 4, toPropertyId: secondPropertyId }));
    expect(res.status).toBe(200);
    expect(await onHand(soapId)).toBe(10);
    expect(await onHand(soapId, secondPropertyId)).toBe(1);
    const runs = await submissions();
    expect(runs.map((run) => [run.propertyId, run.lines[0]?.countedOnHand]).sort()).toEqual([[propertyId, 6], [secondPropertyId, 5]].sort());
  });

  it("applies on office approval through the stock-run apply, and never twice", async () => {
    await applyCount(post({ propertyId, scans: [soapCode, soapCode, soapCode], overrides: { [towelId]: 5 } }));
    const [run] = await submissions();
    // Stock moved in between: approval sets the counted figure.
    await m.client.propertyStock.updateMany({ where: { propertyId, itemId: soapId }, data: { onHand: 9 } });

    const applied = await updateStockRun({ role: Role.ADMIN, userId: admin.id }, run.id, { apply: true });
    expect(applied.status).toBe(StockRunStatus.APPLIED);
    expect(await onHand(soapId)).toBe(3);
    expect(await onHand(towelId)).toBe(5);
    const stock = await m.client.propertyStock.findFirstOrThrow({ where: { propertyId, itemId: soapId } });
    expect(stock).toMatchObject({ parLevel: 6, reorderThreshold: 2 });
    const ledger = await m.client.stockTx.findMany({ where: { propertyStock: { propertyId } }, orderBy: { quantity: "asc" } });
    expect(ledger.map((row) => row.quantity)).toEqual([-6, -3]);
    expect(ledger.some((row) => row.notes?.includes("Counted by hand"))).toBe(true);

    await expect(updateStockRun({ role: Role.ADMIN, userId: admin.id }, run.id, { apply: true })).rejects.toThrow("read-only");
    // A decided submission gains no lines: the next scan opens a new one.
    await quickScan(post({ code: soapCode, propertyId, mode: "INCREMENT" }));
    const after = await submissions();
    expect(after).toHaveLength(2);
    expect(after[0].lines).toHaveLength(2);
    expect(await onHand(soapId)).toBe(3);
  });

  it("leaves stock unchanged when the office rejects, and a cleaner cannot approve their own", async () => {
    await quickScan(post({ code: soapCode, propertyId, mode: "DECREMENT" }));
    const [run] = await submissions();
    await expect(updateStockRun({ role: Role.CLEANER, userId: cleaner.id }, run.id, { apply: true })).rejects.toThrow("FORBIDDEN");
    const rejected = await updateStockRun({ role: Role.ADMIN, userId: admin.id }, run.id, { status: StockRunStatus.DISCARDED });
    expect(rejected.status).toBe(StockRunStatus.DISCARDED);
    expect(await onHand(soapId)).toBe(10);
    expect(await m.client.stockTx.count({ where: { propertyStock: { propertyId } } })).toBe(0);
  });

  it("still lets ADMIN write directly from the scan flow", async () => {
    m.session = sessionFor(admin);
    const res = await quickScan(post({ code: soapCode, propertyId, mode: "INCREMENT" }));
    expect(await res.json()).toMatchObject({ changed: true, onHand: 11 });
    expect(await onHand(soapId)).toBe(11);
    expect(await submissions(admin.id)).toHaveLength(0);
  });

  it("scopes run access: own submissions anywhere, office runs only at assigned properties", async () => {
    await quickScan(post({ code: soapCode, propertyId, mode: "INCREMENT" }));
    const [own] = await submissions();
    await expect(getStockRun({ role: Role.CLEANER, userId: cleaner.id }, own.id)).resolves.toMatchObject({ id: own.id });
    await expect(getStockRun({ role: Role.CLEANER, userId: otherCleaner.id }, own.id)).rejects.toThrow("FORBIDDEN");

    const officeRun = await m.client.stockRun.create({ data: { propertyId, requestedByUserId: admin.id, requestedByAdmin: true, title: "Office count", status: StockRunStatus.ACTIVE } });
    await expect(getStockRun({ role: Role.CLEANER, userId: cleaner.id }, officeRun.id)).rejects.toThrow("FORBIDDEN");
    expect((await listStockRuns({ role: Role.CLEANER, userId: cleaner.id })).runs.map((run) => run.id)).toEqual([own.id]);

    const job = await m.client.job.create({ data: { jobNumber: id("J"), propertyId, jobType: "AIRBNB_TURNOVER", status: "ASSIGNED", scheduledDate: new Date(), assignments: { create: { userId: cleaner.id, responseStatus: "ACCEPTED" } } } });
    try {
      await expect(getStockRun({ role: Role.CLEANER, userId: cleaner.id }, officeRun.id)).resolves.toMatchObject({ id: officeRun.id });
      expect((await listStockRuns({ role: Role.CLEANER, userId: cleaner.id })).runs.map((run) => run.id).sort()).toEqual([own.id, officeRun.id].sort());
      // The office list shows every submission.
      expect((await listStockRuns({ role: Role.ADMIN, userId: admin.id })).runs.map((run) => run.id)).toEqual(expect.arrayContaining([own.id, officeRun.id]));
    } finally {
      await m.client.jobAssignment.deleteMany({ where: { jobId: job.id } });
      await m.client.job.delete({ where: { id: job.id } });
    }
  });
});

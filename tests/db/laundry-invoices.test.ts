// @vitest-environment node
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ client: null as unknown as PrismaClient }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({
  db: new Proxy(
    {},
    {
      get(_target, key) {
        const value = (m.client as unknown as Record<string | symbol, unknown>)[key];
        return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(m.client) : value;
      },
    },
  ),
}));

import {
  decideLaundryInvoice,
  getLaundryInvoiceDraft,
  getLaundryInvoiceForOffice,
  LAUNDRY_INVOICE_CHANGED,
  sendLaundryInvoice,
} from "@/lib/laundry/laundry-invoices";
import { sydneyTodayKey } from "@/lib/time/sydney-range";

const url = process.env.SNEEK_TEST_DATABASE_URL;
const tag = randomUUID().slice(0, 8);
const laundryId = `lninv-laundry-${tag}`;
const otherLaundryId = `lninv-other-${tag}`;
const adminId = `lninv-admin-${tag}`;
const clientId = `lninv-client-${tag}`;
const propertyId = `lninv-property-${tag}`;
const hiddenPropertyId = `lninv-hidden-${tag}`;
const jobIds = [1, 2, 3, 4, 5].map((n) => `lninv-job-${n}-${tag}`);
const taskIds = {
  priced: `lninv-task-priced-${tag}`,
  column: `lninv-task-column-${tag}`,
  unpriced: `lninv-task-unpriced-${tag}`,
  notBack: `lninv-task-notback-${tag}`,
  hidden: `lninv-task-hidden-${tag}`,
};
const today = sydneyTodayKey();

function droppedNote(price: number | null, bags: number | null) {
  return JSON.stringify({ event: "DROPPED", ...(price === null ? {} : { totalPrice: price }), ...(bags === null ? {} : { bagCount: bags }) });
}

describe.skipIf(!url)("laundry invoices persistence", () => {
  beforeAll(async () => {
    if (new URL(url!).hostname !== "127.0.0.1" || new URL(url!).port !== "55439") throw Error("Dedicated disposable database required");
    m.client = new PrismaClient({ datasources: { db: { url } } });
    await m.client.user.createMany({
      data: [
        { id: laundryId, role: "LAUNDRY", name: "Fixture Laundry", email: `${laundryId}@example.invalid` },
        { id: otherLaundryId, role: "LAUNDRY", name: "Other Laundry", email: `${otherLaundryId}@example.invalid` },
        { id: adminId, role: "ADMIN", name: "Fixture Admin", email: `${adminId}@example.invalid` },
      ],
    });
    await m.client.client.create({ data: { id: clientId, name: "Fixture client" } });
    await m.client.property.create({
      data: { id: propertyId, clientId, name: "Fixture House", address: "Fixture", suburb: "Fixture", accessInfo: { laundryTeamUserIds: [laundryId] } },
    });
    await m.client.property.create({
      data: { id: hiddenPropertyId, clientId, name: "Other team", address: "Fixture", suburb: "Fixture", accessInfo: { laundryTeamUserIds: [otherLaundryId] } },
    });
    await m.client.job.createMany({
      data: jobIds.map((id, index) => ({
        id,
        jobNumber: id,
        propertyId: index === 4 ? hiddenPropertyId : propertyId,
        jobType: "AIRBNB_TURNOVER" as const,
        scheduledDate: new Date(),
      })),
    });
    const now = new Date();
    const task = (id: string, jobId: string, property: string, status: "DROPPED" | "PICKED_UP", cost: number | null) => ({
      id,
      jobId,
      propertyId: property,
      status,
      pickupDate: now,
      dropoffDate: now,
      pickedUpAt: now,
      droppedAt: status === "DROPPED" ? now : null,
      dropoffCostAud: cost,
    });
    await m.client.laundryTask.createMany({
      data: [
        task(taskIds.priced, jobIds[0], propertyId, "DROPPED", null),
        task(taskIds.column, jobIds[1], propertyId, "DROPPED", 30),
        task(taskIds.unpriced, jobIds[2], propertyId, "DROPPED", null),
        task(taskIds.notBack, jobIds[3], propertyId, "PICKED_UP", null),
        task(taskIds.hidden, jobIds[4], hiddenPropertyId, "DROPPED", 99),
      ],
    });
    await m.client.laundryConfirmation.createMany({
      data: [
        { laundryTaskId: taskIds.priced, confirmedById: laundryId, laundryReady: true, notes: JSON.stringify({ event: "PICKED_UP", bagCount: 3 }) },
        { laundryTaskId: taskIds.priced, confirmedById: laundryId, laundryReady: true, notes: droppedNote(45.5, null) },
        { laundryTaskId: taskIds.column, confirmedById: laundryId, laundryReady: true, notes: droppedNote(null, null) },
        { laundryTaskId: taskIds.unpriced, confirmedById: laundryId, laundryReady: true, notes: droppedNote(null, 2) },
        { laundryTaskId: taskIds.notBack, confirmedById: laundryId, laundryReady: true, notes: JSON.stringify({ event: "PICKED_UP", bagCount: 4 }) },
      ],
    });
  });

  afterAll(async () => {
    if (!m.client) return;
    const invoices = await m.client.laundryInvoice.findMany({ where: { senderId: { in: [laundryId, otherLaundryId] } }, select: { id: true } });
    await m.client.laundryInvoiceLine.deleteMany({ where: { invoiceId: { in: invoices.map((row) => row.id) } } });
    await m.client.laundryInvoice.deleteMany({ where: { id: { in: invoices.map((row) => row.id) } } });
    await m.client.laundryConfirmation.deleteMany({ where: { laundryTaskId: { in: Object.values(taskIds) } } });
    await m.client.laundryTask.deleteMany({ where: { id: { in: Object.values(taskIds) } } });
    await m.client.job.deleteMany({ where: { id: { in: jobIds } } });
    await m.client.property.deleteMany({ where: { id: { in: [propertyId, hiddenPropertyId] } } });
    await m.client.client.deleteMany({ where: { id: clientId } });
    await m.client.user.deleteMany({ where: { id: { in: [laundryId, otherLaundryId, adminId] } } });
    await m.client.$disconnect();
  });

  it("drafts only visible returned runs with a price, lists unpriced ones and counts runs not back", async () => {
    const draft = await getLaundryInvoiceDraft({ senderId: laundryId, startDay: today, endDay: today });
    if ("ok" in draft) throw new Error(draft.reason);
    expect(draft.summary.billable.map((run) => run.taskId).sort()).toEqual([taskIds.column, taskIds.priced].sort());
    expect(draft.summary.unpriced.map((run) => run.taskId)).toEqual([taskIds.unpriced]);
    expect(draft.summary.total).toBe(75.5);
    expect(draft.summary.bags).toBe(3);
    expect(draft.summary.runsWithoutBagCount).toBe(1);
    expect(draft.notReturned).toEqual({ runs: 1, bags: 4, runsWithoutBagCount: 0 });
  });

  it("refuses a send that no longer matches, then stores one invoice per request key and never bills a run twice", async () => {
    const base = { sender: { id: laundryId, name: "Fixture Laundry" }, startDay: today, endDay: today };
    const stale = await sendLaundryInvoice({ ...base, taskIds: [taskIds.priced], expectedTotal: 45.5, requestKey: `stale-${tag}` });
    expect(stale).toEqual({ ok: false, status: 409, reason: LAUNDRY_INVOICE_CHANGED });

    const checked = { taskIds: [taskIds.priced, taskIds.column], expectedTotal: 75.5 };
    const [first, retry] = await Promise.all([
      sendLaundryInvoice({ ...base, ...checked, requestKey: `key-${tag}` }),
      sendLaundryInvoice({ ...base, ...checked, requestKey: `key-${tag}` }),
    ]);
    if (!first.ok || !retry.ok) throw new Error("send failed");
    expect(first.invoice.id).toBe(retry.invoice.id);
    expect([first.replay, retry.replay].sort()).toEqual([false, true]);
    expect(first.invoice.invoiceNumber).toMatch(/^LN-\d{4,}$/);
    expect(first.invoice.totalAmount).toBe(75.5);

    const again = await sendLaundryInvoice({ ...base, ...checked, requestKey: `second-${tag}` });
    expect(again).toMatchObject({ ok: false, status: 409 });
    const draft = await getLaundryInvoiceDraft({ senderId: laundryId, startDay: today, endDay: today });
    if ("ok" in draft) throw new Error(draft.reason);
    expect(draft.summary.billable).toEqual([]);
    expect(draft.sent[0]?.id).toBe(first.invoice.id);
  });

  it("flags a run changed after sending, asks to confirm approval, and sending back frees its runs", async () => {
    const invoice = await m.client.laundryInvoice.findFirstOrThrow({ where: { senderId: laundryId, status: "SUBMITTED" } });
    await m.client.laundryTask.update({ where: { id: taskIds.column }, data: { dropoffCostAud: 35 } });
    const detail = await getLaundryInvoiceForOffice(invoice.id);
    expect(detail?.mismatchCount).toBe(1);
    expect(detail?.lines.find((line) => line.taskId === taskIds.column)?.differences).toEqual(["PRICE_CHANGED"]);

    const manager = { id: adminId, isAdmin: false };
    expect(await decideLaundryInvoice({ id: invoice.id, action: "approve", actor: manager, expectedStatus: "SUBMITTED" })).toMatchObject({ status: 403 });
    const unconfirmed = await decideLaundryInvoice({ id: invoice.id, action: "approve", actor: { id: adminId, isAdmin: true }, expectedStatus: "SUBMITTED" });
    expect(unconfirmed).toMatchObject({ ok: false, status: 409, mismatchCount: 1 });

    expect(await decideLaundryInvoice({ id: invoice.id, action: "return", actor: manager, expectedStatus: "SUBMITTED", note: "" })).toMatchObject({ status: 400 });
    expect(await decideLaundryInvoice({ id: invoice.id, action: "return", actor: manager, expectedStatus: "SUBMITTED", note: "Price changed" })).toEqual({
      ok: true,
      status: "RETURNED",
    });
    // A second decision on the same stage loses.
    expect(await decideLaundryInvoice({ id: invoice.id, action: "return", actor: manager, expectedStatus: "SUBMITTED", note: "Again" })).toMatchObject({ status: 409 });

    const draft = await getLaundryInvoiceDraft({ senderId: laundryId, startDay: today, endDay: today });
    if ("ok" in draft) throw new Error(draft.reason);
    expect(draft.summary.billable).toHaveLength(2);
    expect(draft.summary.total).toBe(80.5);
    const stored = await m.client.laundryInvoice.findUniqueOrThrow({ where: { id: invoice.id }, include: { lines: true } });
    expect(stored.lines).toHaveLength(2);
    expect(stored.returnNote).toBe("Price changed");
  });

  it("approves and records payment only from the right stage", async () => {
    const sent = await sendLaundryInvoice({
      sender: { id: laundryId, name: "Fixture Laundry" },
      startDay: today,
      endDay: today,
      taskIds: [taskIds.priced, taskIds.column],
      expectedTotal: 80.5,
      requestKey: `resend-${tag}`,
    });
    if (!sent.ok) throw new Error(sent.reason);
    const admin = { id: adminId, isAdmin: true };
    expect(await decideLaundryInvoice({ id: sent.invoice.id, action: "pay", actor: admin, expectedStatus: "SUBMITTED", paidDay: today })).toMatchObject({ status: 409 });
    expect(await decideLaundryInvoice({ id: sent.invoice.id, action: "approve", actor: admin, expectedStatus: "SUBMITTED" })).toEqual({ ok: true, status: "APPROVED" });
    expect(await decideLaundryInvoice({ id: sent.invoice.id, action: "pay", actor: admin, expectedStatus: "APPROVED", paidDay: "2999-01-01" })).toMatchObject({ status: 400 });
    expect(
      await decideLaundryInvoice({ id: sent.invoice.id, action: "pay", actor: admin, expectedStatus: "APPROVED", paidDay: today, reference: "EFT 123" }),
    ).toEqual({ ok: true, status: "PAID" });
    const stored = await m.client.laundryInvoice.findUniqueOrThrow({ where: { id: sent.invoice.id } });
    expect(stored).toMatchObject({ status: "PAID", paidDay: today, paymentReference: "EFT 123", approvedById: adminId, paidById: adminId });
  });
});

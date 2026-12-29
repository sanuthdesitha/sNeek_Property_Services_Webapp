// @vitest-environment node
/**
 * Paused jobs on a cleaner invoice, on PostgreSQL (owner request 2026-12-23):
 * a paused job the cleaner adds is paid as the office set the job, the cleaner
 * may lower that amount, the sent snapshot keeps the office's figure for the
 * office's review, and once the job is finished the next invoice pays the rest.
 */
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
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

import { getCleanerInvoiceData } from "@/lib/cleaner/invoice";
import { partLineMarker } from "@/lib/cleaner/invoice-started-jobs";
import { cleanerInvoiceLines } from "@/lib/cleaner/invoice-review-extras";

const url = process.env.SNEEK_TEST_DATABASE_URL;
const tag = `cipa-${randomUUID().slice(0, 8)}`;
const id = (name: string) => `${tag}-${name}`;
const cleaner = id("cleaner");

type InvoiceData = Awaited<ReturnType<typeof getCleanerInvoiceData>>;

function build(options: { includedPausedJobIds?: string[]; pausedJobAmounts?: Record<string, number> } = {}) {
  return getCleanerInvoiceData({
    userId: cleaner,
    startDate: "2026-12-01",
    endDate: "2026-12-15",
    excludeInvoicedJobs: true,
    includeStartedJobs: true,
    ...options,
  });
}

/** What the send route stores for the job lines (app/api/cleaner/invoice/send/route.ts). */
function snapshotOf(data: InvoiceData) {
  return {
    payeeRole: "CLEANER",
    jobIds: data.rows.map((row) => row.jobId),
    partJobs: data.partJobs ?? {},
    lines: data.rows.map((row) => ({
      kind: "CLEANING",
      category: "LABOUR",
      description: `${row.date} · ${row.property}`,
      quantity: 1,
      unitAmount: row.amount,
      ...(data.partJobs?.[row.jobId] ? partLineMarker(row) : {}),
    })),
  };
}

describe.skipIf(!url)("paused jobs paid as the office set them (PostgreSQL)", () => {
  beforeAll(async () => {
    const parsed = new URL(url!);
    if (parsed.hostname !== "127.0.0.1" || parsed.port !== "55439") throw new Error("Dedicated loopback fixture DB required");
    m.client = new PrismaClient({ datasources: { db: { url } } });
    await m.client.$connect();
  });

  beforeEach(async () => {
    await m.client.user.create({ data: { id: cleaner, email: `${cleaner}@example.invalid`, role: "CLEANER", name: "Pat Payee", hourlyRate: 50 } });
    await m.client.client.create({ data: { id: id("client"), name: `${tag} Stays` } });
    await m.client.property.create({ data: { id: id("property"), name: `${tag} House`, clientId: id("client"), address: "1 Beach Rd", suburb: "Bondi" } });
    const jobs = [
      // Pay hours set by the office: 2 h at $50.
      { name: "hours", estimatedHours: 2, internalNotes: null },
      // A fixed pay of $80 for this cleaner.
      { name: "fixed", estimatedHours: 3, internalNotes: JSON.stringify({ version: 1, cleanerPayouts: { [cleaner]: 80 } }) },
      // No pay hours: clocked time.
      { name: "clocked", estimatedHours: null, internalNotes: null },
    ];
    for (const job of jobs) {
      await m.client.job.create({
        data: {
          id: id(job.name),
          jobNumber: id(job.name),
          propertyId: id("property"),
          jobType: "GENERAL_CLEAN",
          status: "PAUSED",
          scheduledDate: new Date("2026-12-02T00:00:00Z"),
          estimatedHours: job.estimatedHours,
          internalNotes: job.internalNotes,
        },
      });
      await m.client.jobAssignment.create({ data: { jobId: id(job.name), userId: cleaner, payRate: 50 } });
      await m.client.timeLog.create({
        data: { jobId: id(job.name), userId: cleaner, startedAt: new Date("2026-12-02T01:00:00Z"), stoppedAt: new Date("2026-12-02T02:30:00Z"), durationM: 90 },
      });
    }
  });

  afterEach(async () => {
    await m.client.cleanerInvoiceSubmission.deleteMany({ where: { cleanerId: cleaner } });
    await m.client.timeLog.deleteMany({ where: { jobId: { startsWith: tag } } });
    await m.client.jobAssignment.deleteMany({ where: { jobId: { startsWith: tag } } });
    await m.client.job.deleteMany({ where: { id: { startsWith: tag } } });
    await m.client.property.deleteMany({ where: { id: id("property") } });
    await m.client.client.deleteMany({ where: { id: id("client") } });
    await m.client.user.deleteMany({ where: { id: cleaner } });
  });

  afterAll(async () => m.client?.$disconnect());

  it("offers each paused job at the office's figure, by the office's rule", async () => {
    const data = await build();
    expect(data.rows).toHaveLength(0);
    const offered = Object.fromEntries((data.pausedJobs ?? []).map((job) => [job.jobId, [job.amount, job.officePayRule]]));
    expect(offered).toEqual({
      [id("hours")]: [100, "ASSIGNED_HOURS"],
      [id("fixed")]: [80, "FIXED_PAY"],
      [id("clocked")]: [75, "CLOCKED_TIME"],
    });
  });

  it("bills the cleaner's lower amount, keeps the office's figure for review, and pays the rest once finished", async () => {
    const first = await build({ includedPausedJobIds: [id("hours"), id("fixed")], pausedJobAmounts: { [id("hours")]: 35.5 } });
    const byId = new Map(first.rows.map((row) => [row.jobId, row]));
    expect(byId.get(id("hours"))).toMatchObject({ baseAmount: 35.5, amount: 35.5, officeBaseAmount: 100, officePayRule: "ASSIGNED_HOURS" });
    expect(byId.get(id("fixed"))).toMatchObject({ baseAmount: 80, amount: 80, officePayRule: "FIXED_PAY" });
    expect(byId.get(id("fixed"))?.officeBaseAmount).toBeUndefined();
    expect(first.estimatedPay).toBe(115.5);

    const sent = await m.client.cleanerInvoiceSubmission.create({
      data: {
        cleanerId: cleaner,
        periodStart: new Date("2026-12-01T00:00:00Z"),
        periodEnd: new Date("2026-12-15T00:00:00Z"),
        hours: first.hours,
        totalAmount: first.estimatedPay,
        jobCount: first.rows.length,
        lineData: snapshotOf(first),
        status: "SUBMITTED",
      },
    });

    // The office's review reads the stored snapshot.
    const lines = await cleanerInvoiceLines({ cleanerId: cleaner, lineData: sent.lineData });
    const hoursLine = lines.find((line) => line.jobId === id("hours"));
    const fixedLine = lines.find((line) => line.jobId === id("fixed"));
    expect(hoursLine?.work).toMatchObject({ addedByCleaner: true, officeBaseAmount: 100 });
    expect(fixedLine?.work).toMatchObject({ addedByCleaner: true, officeBaseAmount: null });

    // The cleaner finishes the job with pay hours: the next invoice pays the rest.
    await m.client.job.update({ where: { id: id("hours") }, data: { status: "COMPLETED" } });
    const next = await build();
    const balance = next.rows.find((row) => row.jobId === id("hours"));
    expect(balance).toMatchObject({ workState: "FINISHED", alreadyPaidBase: 35.5, baseAmount: 64.5 });
    // The clocked job was not added, so it is still offered in full.
    expect(next.pausedJobs?.find((job) => job.jobId === id("clocked"))?.amount).toBe(75);
  });

  it("refuses an amount above the office's figure without building the invoice", async () => {
    await expect(build({ includedPausedJobIds: [id("fixed")], pausedJobAmounts: { [id("fixed")]: 80.01 } })).rejects.toThrow(
      `The amount for ${tag} House (02/12/2026) is more than the office's figure of $80.00. Enter $80.00 or less.`,
    );
  });
});

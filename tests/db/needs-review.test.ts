// @vitest-environment node
/**
 * "Needs review" on PostgreSQL (pilot "Review flags and Needs review list"):
 * the list works flags out from real clock segments, hours and records; two
 * cleaners together are counted once and the expected time is split; unknown
 * expected time gives no flag; a scoped pilot lists only its people; "Mark
 * reviewed" and "Raise QA issue" are audited with the actual actor, decided
 * once, and a retry with the same key is the same answer.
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

import { readNeedsReview, readReviewRow } from "@/lib/quality/review/load";
import { decideReview } from "@/lib/quality/review/decide";
import { saveReviewFlagSettings } from "@/lib/quality/review/settings-store";
import { DEFAULT_REVIEW_FLAG_SETTINGS, REVIEW_FLAG_SETTINGS_KEY } from "@/lib/quality/review/settings";
import { EMPTY_REVIEW_FILTERS } from "@/lib/quality/review/model";
import type { PilotSetting } from "@/lib/pilots/registry";

const url = process.env.SNEEK_TEST_DATABASE_URL;
const tag = `nrv-${randomUUID().slice(0, 8)}`;
const id = (name: string) => `${tag}-${name}`;
const USERS = ["admin", "ana", "ben"].map(id);
const NOW = new Date();
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);
const ON: PilotSetting = { mode: "ON", userIds: [], propertyIds: [], onSince: NOW.toISOString(), changedAt: null, changedById: null };
const period = { start: new Date(NOW.getTime() - 7 * 86_400_000), end: new Date(NOW.getTime() + 60_000) };
const admin = { id: id("admin"), role: "ADMIN" as const };

async function job(name: string, estimatedHours: number | null, cleaners: string[]) {
  await m.client.job.create({
    data: {
      id: id(name), jobNumber: id(name), propertyId: id("property"), jobType: "AIRBNB_TURNOVER", status: "SUBMITTED", estimatedHours,
      scheduledDate: new Date(NOW.getTime() - 86_400_000),
      assignments: { create: cleaners.map((cleaner) => ({ userId: id(cleaner), responseStatus: "ACCEPTED" as const })) },
    },
  });
  await m.client.formSubmission.create({ data: { id: id(`sub-${name}`), jobId: id(name), templateId: id("template"), submittedById: id(cleaners[0]), data: {}, createdAt: minutesAgo(10) } });
}

async function clock(name: string, cleaner: string, fromAgo: number, toAgo: number, extra: Record<string, unknown> = {}) {
  await m.client.timeLog.create({ data: { jobId: id(name), userId: id(cleaner), startedAt: minutesAgo(fromAgo), stoppedAt: minutesAgo(toAgo), durationM: fromAgo - toAgo, startVerdict: "ON_SITE", ...extra } });
}

const read = (setting: PilotSetting = ON, status: "open" | "reviewed" | "all" = "open") =>
  readNeedsReview({ setting, period, filters: { ...EMPTY_REVIEW_FILTERS, status }, page: 1, canDecide: true });

describe.skipIf(!url)("Needs review (PostgreSQL)", () => {
  beforeAll(async () => {
    const parsed = new URL(url!);
    if (parsed.hostname !== "127.0.0.1" || parsed.port !== "55439") throw new Error("Dedicated loopback fixture database required");
    m.client = new PrismaClient({ datasources: { db: { url } } });
    await m.client.$connect();
  });

  beforeEach(async () => {
    await m.client.user.createMany({
      data: [
        { id: id("admin"), email: `${id("admin")}@example.invalid`, role: "ADMIN", name: "Office Admin" },
        { id: id("ana"), email: `${id("ana")}@example.invalid`, role: "CLEANER", name: "Ana Cleaner" },
        { id: id("ben"), email: `${id("ben")}@example.invalid`, role: "CLEANER", name: "Ben Cleaner" },
      ],
    });
    await m.client.client.create({ data: { id: id("client"), name: `${tag} client` } });
    await m.client.property.create({ data: { id: id("property"), clientId: id("client"), name: `${tag} Unit 4`, address: "1 Fixture Street", suburb: "Sydney" } });
    await m.client.formTemplate.create({ data: { id: id("template"), name: `${tag} form`, serviceType: "AIRBNB_TURNOVER", schema: {} } });
    // Two cleaners together for 50 minutes against 4 person-hours: 2 h each expected → 42%, flagged.
    await job("pair", 4, ["ana", "ben"]);
    await clock("pair", "ana", 120, 70);
    await clock("pair", "ben", 120, 70);
    // No hours anywhere and no estimate: unknown expected time, no flag.
    await job("unknown", null, ["ana"]);
    await clock("unknown", "ana", 60, 50);
    // Plenty of time, but started without a location fix: flagged for the location.
    await job("nofix", 1, ["ana"]);
    await clock("nofix", "ana", 200, 120, { startVerdict: "NO_FIX", startReasonCode: "PERMISSION_DENIED", startNote: "Location off" });
  });

  afterEach(async () => {
    await m.client.auditLog.deleteMany({ where: { userId: { in: USERS } } });
    await m.client.submissionReview.deleteMany({ where: { submissionId: { startsWith: tag } } });
    await m.client.qaIssue.deleteMany({ where: { jobId: { startsWith: tag } } });
    await m.client.formSubmission.deleteMany({ where: { id: { startsWith: tag } } });
    await m.client.timeLog.deleteMany({ where: { jobId: { startsWith: tag } } });
    await m.client.jobAssignment.deleteMany({ where: { jobId: { startsWith: tag } } });
    await m.client.job.deleteMany({ where: { id: { startsWith: tag } } });
    await m.client.formTemplate.deleteMany({ where: { id: id("template") } });
    await m.client.property.deleteMany({ where: { id: id("property") } });
    await m.client.client.deleteMany({ where: { id: id("client") } });
    await m.client.appSetting.deleteMany({ where: { key: REVIEW_FLAG_SETTINGS_KEY } });
    await m.client.user.deleteMany({ where: { id: { in: USERS } } });
  });

  afterAll(async () => m.client?.$disconnect());

  it("flags from real records: shared time counted once and split; unknown expected time is not a flag; location reason flagged", async () => {
    const body = await read();
    const mine = body.rows.filter((row) => row.jobId.startsWith(tag));
    const pair = mine.find((row) => row.jobId === id("pair"))!;
    expect(pair.time).toMatchObject({ state: "short", onSiteMinutes: 50, expectedMinutes: 120, cleaners: 2, source: "JOB" });
    expect(pair.flags.map((flag) => flag.kind)).toContain("time_short");
    const nofix = mine.find((row) => row.jobId === id("nofix"))!;
    expect(nofix.flags.map((flag) => flag.kind)).toEqual(["location"]);
    expect(nofix.flags[0].detail).toContain("Location is turned off for the app on the phone");
    const unknown = (await readReviewRow(ON, id("sub-unknown")))!;
    expect(unknown.time.state).toBe("unknown");
    expect(unknown.flags).toEqual([]);
    expect(mine.some((row) => row.jobId === id("unknown"))).toBe(unknown.sampled);
    expect(body.thresholds.readable).toBe(true);
  });

  it("the settings estimate makes the expected time known (saved by ADMIN, audited)", async () => {
    await saveReviewFlagSettings(admin, { ...DEFAULT_REVIEW_FLAG_SETTINGS, estimate: { baseMinutes: 60, perBedroomMinutes: 0, perBathroomMinutes: 0 } });
    const row = (await readReviewRow(ON, id("sub-unknown")))!;
    expect(row.time).toMatchObject({ state: "short", onSiteMinutes: 10, expectedMinutes: 60, source: "SETTINGS" });
    expect(await m.client.auditLog.count({ where: { userId: id("admin"), action: "REVIEW_FLAG_SETTINGS_CHANGED" } })).toBe(1);
  });

  it("a scoped pilot lists only the chosen people's submissions", async () => {
    const scoped: PilotSetting = { ...ON, mode: "SCOPED", userIds: [id("ben")] };
    const body = await read(scoped, "all");
    expect(body.rows.filter((row) => row.jobId.startsWith(tag))).toEqual([]);
    const byAna = await read({ ...ON, mode: "SCOPED", userIds: [id("ana")] }, "all");
    expect(byAna.rows.filter((row) => row.jobId.startsWith(tag)).map((row) => row.jobId)).toEqual(expect.arrayContaining([id("pair"), id("nofix")]));
  });

  it("mark reviewed: audited as the actual actor, decided once, the same key replays", async () => {
    const row = (await readReviewRow(ON, id("sub-pair")))!;
    const input = { action: "reviewed" as const, submissionId: row.submissionId, requestKey: "needs-review-key-0001" };
    const [first, second] = await Promise.all([decideReview(admin, input, row), decideReview(admin, input, row)]);
    expect([first.replayed, second.replayed].sort()).toEqual([false, true]);
    await expect(decideReview(admin, { ...input, requestKey: "needs-review-key-0002" }, row)).rejects.toMatchObject({ status: 409, code: "ALREADY_DECIDED" });
    const audit = await m.client.auditLog.findMany({ where: { action: "SUBMISSION_REVIEWED", entityId: row.submissionId } });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ userId: id("admin"), jobId: id("pair") });
    expect((await read()).rows.some((item) => item.submissionId === row.submissionId)).toBe(false);
    const done = (await read(ON, "reviewed")).rows.find((item) => item.submissionId === row.submissionId);
    expect(done?.review).toMatchObject({ outcome: "REVIEWED", reviewedBy: "Office Admin" });
  });

  it("raise QA issue: a normal QaIssue for a cleaner on the job, no deduction; a cleaner not on the job is refused", async () => {
    const row = (await readReviewRow(ON, id("sub-nofix")))!;
    const input = { action: "raise" as const, submissionId: row.submissionId, requestKey: "needs-review-raise-0001", cleanerId: id("ana"), category: "bathroom_detail", severity: "MINOR" as const, description: "Mirror streaks missed" };
    await expect(decideReview(admin, { ...input, cleanerId: id("ben") }, row)).rejects.toMatchObject({ status: 400 });
    const categories = (await read()).categories.map((category) => category.key);
    const result = await decideReview(admin, { ...input, category: categories[0] }, row);
    expect(result.outcome).toBe("QA_ISSUE_RAISED");
    const issue = await m.client.qaIssue.findFirstOrThrow({ where: { jobId: id("nofix") } });
    expect(issue).toMatchObject({ cleanerId: id("ana"), raisedById: id("admin"), itemKey: `review:${row.submissionId}`, payAdjustmentId: null, rectificationStatus: "PENDING" });
    expect(await m.client.auditLog.count({ where: { action: "QA_ISSUE_RAISED_FROM_REVIEW", userId: id("admin") } })).toBe(1);
  });
});

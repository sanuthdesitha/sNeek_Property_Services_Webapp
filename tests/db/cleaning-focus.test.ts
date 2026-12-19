// @vitest-environment node
/**
 * Cleaning focus on PostgreSQL (pilot "Cleaning focus", 2026-11-30): the
 * office adds, edits and ends focus periods with the actual actor audited; a
 * stale edit and an overlapping period are refused; on the cleaner's side the
 * pilot and the focus are decided at the time — off → nothing, on → the
 * focus, "Got it" once per job per cleaner, a submit gate satisfied by a photo
 * or a not-possible reason, no gate once the focus is ended or when it was
 * added after the job started; per period the office sees jobs by outcome.
 * Run with SNEEK_TEST_DATABASE_URL pointing at a migrated disposable database.
 */
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ client: null as unknown as PrismaClient }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/settings", () => ({ getAppSettings: async () => ({ timezone: "Australia/Sydney" }) }));
vi.mock("@/lib/s3", () => ({ getPresignedDownloadUrl: async (key: string) => `https://files.invalid/${key}` }));
vi.mock("@/lib/db", () => ({
  db: new Proxy({}, {
    get(_target, key) {
      const value = (m.client as unknown as Record<string | symbol, unknown>)[key];
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(m.client) : value;
    },
  }),
}));

import { createFocusPeriod, listFocusJobs, listFocusPeriods, patchFocusPeriod } from "@/lib/cleaning-focus/service";
import { changeFocusProof, cleanerDashboardFocus, cleanerFocusView, markFocusSeen, missingFocusProof, officeJobFocus, type FocusJobSubject } from "@/lib/cleaning-focus/job";
import { PILOT_SETTING_KEY, clearPilotCache } from "@/lib/pilots/state";
import { organisationTodayKey } from "@/lib/properties/reminders/load";

const url = process.env.SNEEK_TEST_DATABASE_URL;
const tag = `cfo-${randomUUID().slice(0, 8)}`;
const id = (name: string) => `${tag}-${name}`;
const USERS = ["admin", "ops", "cleaner", "partner"].map(id);
const admin = { id: id("admin"), role: "ADMIN" as const };
const ops = { id: id("ops"), role: "OPS_MANAGER" as const };
const DAY = "2031-03-04";
const wardrobes = { title: "Inside wardrobes", instructions: "Vacuum the floor and shelves, wipe the rail.", startDate: "2031-03-03", endDate: "2031-03-16" };

async function setPilot(mode: "OFF" | "ON" | "SCOPED", extra: { userIds?: string[]; propertyIds?: string[]; onSince?: string } = {}) {
  const value = { "cleaning-focus": { mode, userIds: extra.userIds ?? [], propertyIds: extra.propertyIds ?? [], onSince: mode === "OFF" ? null : extra.onSince ?? "2020-01-01T00:00:00.000Z", changedAt: "2020-01-01T00:00:00.000Z", changedById: id("admin") } };
  await m.client.appSetting.upsert({ where: { key: PILOT_SETTING_KEY }, create: { key: PILOT_SETTING_KEY, value }, update: { value } });
  clearPilotCache();
}

async function makeJob(name: string, data: { propertyId?: string; status?: "ASSIGNED" | "IN_PROGRESS" | "SUBMITTED"; day?: string } = {}) {
  return m.client.job.create({
    data: {
      id: id(name),
      jobNumber: id(name),
      propertyId: data.propertyId ?? id("property-a"),
      jobType: "AIRBNB_TURNOVER",
      status: data.status ?? "IN_PROGRESS",
      fixedPrice: 120,
      scheduledDate: new Date(`${data.day ?? DAY}T00:00:00.000Z`),
      startTime: "10:00",
      assignments: { create: [{ userId: id("cleaner"), responseStatus: "ACCEPTED" }, { userId: id("partner"), responseStatus: "ACCEPTED" }] },
    },
  });
}

function subject(jobId: string, userId = id("cleaner"), propertyId = id("property-a"), day = DAY): FocusJobSubject {
  return { jobId, userId, propertyId, scheduledDate: new Date(`${day}T00:00:00.000Z`), jobType: "AIRBNB_TURNOVER" };
}

describe.skipIf(!url)("cleaning focus (PostgreSQL)", () => {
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
        { id: id("ops"), email: `${id("ops")}@example.invalid`, role: "OPS_MANAGER", name: "Office Ops" },
        { id: id("cleaner"), email: `${id("cleaner")}@example.invalid`, role: "CLEANER", name: "Casey Cleaner" },
        { id: id("partner"), email: `${id("partner")}@example.invalid`, role: "CLEANER", name: "Pat Partner" },
      ],
    });
    await m.client.client.create({ data: { id: id("client"), name: `${tag} client` } });
    await m.client.property.createMany({
      data: [
        { id: id("property-a"), clientId: id("client"), name: `${tag} Unit 4`, address: "1 Fixture Street", suburb: "Sydney" },
        { id: id("property-b"), clientId: id("client"), name: `${tag} Unit 9`, address: "9 Fixture Street", suburb: "Sydney" },
      ],
    });
  });

  afterEach(async () => {
    const focusIds = (await m.client.auditLog.findMany({ where: { userId: { in: USERS }, entity: "CleaningFocus" }, select: { entityId: true } })).map((row) => row.entityId);
    await m.client.cleaningFocus.deleteMany({ where: { OR: [{ id: { in: focusIds } }, { createdById: { in: USERS } }] } });
    await m.client.auditLog.deleteMany({ where: { userId: { in: USERS } } });
    await m.client.timeLog.deleteMany({ where: { jobId: { startsWith: tag } } });
    await m.client.jobAssignment.deleteMany({ where: { jobId: { startsWith: tag } } });
    await m.client.job.deleteMany({ where: { id: { startsWith: tag } } });
    await m.client.property.deleteMany({ where: { clientId: id("client") } });
    await m.client.client.deleteMany({ where: { id: id("client") } });
    await m.client.user.deleteMany({ where: { id: { in: USERS } } });
    await m.client.appSetting.deleteMany({ where: { key: PILOT_SETTING_KEY } });
    clearPilotCache();
  });

  afterAll(async () => m.client?.$disconnect());

  it("adds, edits and ends with the actual actor and role audited; a stale edit is refused", async () => {
    const created = await createFocusPeriod(ops, wardrobes);
    await expect(createFocusPeriod(admin, { ...wardrobes, title: "Ovens", startDate: "2031-03-16", endDate: "2031-03-20" })).rejects.toMatchObject({ status: 409, code: "FOCUS_OVERLAP" });
    // Another property set does not clash with selected properties elsewhere.
    const edited = await patchFocusPeriod(admin, created.id, { action: "edit", expectedUpdatedAt: created.updatedAt, focus: { ...wardrobes, allProperties: false, propertyIds: [id("property-a")] } });
    const other = await createFocusPeriod(admin, { ...wardrobes, title: "Ovens", allProperties: false, propertyIds: [id("property-b")] });
    expect(other.id).toBeTruthy();
    await expect(patchFocusPeriod(admin, created.id, { action: "end", expectedUpdatedAt: created.updatedAt })).rejects.toMatchObject({ status: 409, code: "CONFLICT" });
    await patchFocusPeriod(ops, created.id, { action: "end", expectedUpdatedAt: edited.updatedAt });
    await expect(patchFocusPeriod(admin, created.id, { action: "end", expectedUpdatedAt: edited.updatedAt })).rejects.toMatchObject({ code: "ENDED" });

    const audits = await m.client.auditLog.findMany({ where: { entity: "CleaningFocus", entityId: created.id }, orderBy: { createdAt: "asc" } });
    expect(audits.map((row) => [row.action, row.userId, (row.after as { actorRole?: string }).actorRole])).toEqual([
      ["CLEANING_FOCUS_CREATED", id("ops"), "OPS_MANAGER"],
      ["CLEANING_FOCUS_EDITED", id("admin"), "ADMIN"],
      ["CLEANING_FOCUS_ENDED", id("ops"), "OPS_MANAGER"],
    ]);
    const row = await m.client.cleaningFocus.findUniqueOrThrow({ where: { id: created.id } });
    expect(row.endedOn?.toISOString().slice(0, 10)).toBe(await organisationTodayKey());
    const view = await listFocusPeriods();
    expect(view.periods.find((period) => period.id === created.id)).toMatchObject({ status: "ENDED", endedBy: "Office Ops", createdBy: "Office Ops" });
  });

  it("two overlapping saves at once: exactly one is kept", async () => {
    const results = await Promise.allSettled([createFocusPeriod(admin, wardrobes), createFocusPeriod(ops, { ...wardrobes, title: "Skirting boards" })]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find((result) => result.status === "rejected")).toMatchObject({ reason: { code: "FOCUS_OVERLAP" } });
  });

  it("refuses a period that ended in the past and an unknown property", async () => {
    await expect(createFocusPeriod(admin, { ...wardrobes, startDate: "2020-01-01", endDate: "2020-01-07" })).rejects.toMatchObject({ code: "DATE_IN_PAST" });
    await expect(createFocusPeriod(admin, { ...wardrobes, allProperties: false, propertyIds: ["nope"] })).rejects.toMatchObject({ code: "PROPERTY_NOT_FOUND" });
  });

  it("pilot off: no focus, no gate, Got it refused; on: focus, Got it once, gate until proof", async () => {
    const focus = await createFocusPeriod(admin, wardrobes);
    const job = await makeJob("job-1");
    await setPilot("OFF");
    expect(await cleanerFocusView(subject(job.id))).toEqual({ status: "none" });
    expect(await missingFocusProof(subject(job.id))).toBeNull();
    await expect(markFocusSeen(subject(job.id), focus.id)).rejects.toMatchObject({ code: "FOCUS_NOT_CURRENT" });

    await setPilot("ON");
    const view = await cleanerFocusView(subject(job.id));
    expect(view).toMatchObject({ status: "active", seen: false, gate: true, focus: { id: focus.id, title: "Inside wardrobes", heading: "This fortnight's focus", proofRequired: true } });
    expect(await missingFocusProof(subject(job.id))).toMatchObject({ id: focus.id, title: "Inside wardrobes" });

    const first = await markFocusSeen(subject(job.id), focus.id);
    const again = await markFocusSeen(subject(job.id), focus.id);
    expect(again.seenAt).toBe(first.seenAt);
    expect(await m.client.cleaningFocusSeen.count({ where: { jobId: job.id } })).toBe(1);
    expect(await cleanerFocusView(subject(job.id))).toMatchObject({ seen: true });
    // Per cleaner: the partner has not read it yet.
    expect(await cleanerFocusView(subject(job.id, id("partner")))).toMatchObject({ seen: false });

    // A not-possible reason satisfies the gate; the office sees it on the job.
    await changeFocusProof(subject(job.id), focus.id, "IN_PROGRESS", { action: "notPossible", reason: "There are no wardrobes at this property" });
    expect(await missingFocusProof(subject(job.id))).toBeNull();
    const office = await officeJobFocus({ id: job.id, propertyId: id("property-a"), scheduledDate: job.scheduledDate, jobType: "AIRBNB_TURNOVER" });
    expect(office).toMatchObject({ status: "found", appliesNow: true, proof: { notPossibleReason: "There are no wardrobes at this property", recordedBy: "Casey Cleaner" }, seen: [{ name: "Casey Cleaner" }] });
  });

  it("scoped pilot: only the chosen cleaner or property", async () => {
    await createFocusPeriod(admin, wardrobes);
    const job = await makeJob("job-scoped");
    await setPilot("SCOPED", { userIds: [id("partner")] });
    expect(await cleanerFocusView(subject(job.id))).toEqual({ status: "none" });
    expect(await cleanerFocusView(subject(job.id, id("partner")))).toMatchObject({ status: "active" });
    await setPilot("SCOPED", { propertyIds: [id("property-a")] });
    expect(await cleanerFocusView(subject(job.id))).toMatchObject({ status: "active" });
  });

  it("photos: only this job's focus folder by someone on the job; removing keeps a tombstone", async () => {
    const focus = await createFocusPeriod(admin, wardrobes);
    const job = await makeJob("job-photo");
    await setPilot("ON");
    const own = `jobs/${job.id}/cleaning-focus/${id("cleaner")}/a.jpg`;
    const partner = `jobs/${job.id}/cleaning-focus/${id("partner")}/b.jpg`;
    await expect(changeFocusProof(subject(job.id), focus.id, "IN_PROGRESS", { action: "addPhotos", keys: [`jobs/other/cleaning-focus/${id("cleaner")}/a.jpg`] })).rejects.toMatchObject({ code: "INVALID_PHOTO" });
    await expect(changeFocusProof(subject(job.id), focus.id, "IN_PROGRESS", { action: "addPhotos", keys: [`jobs/${job.id}/cleaning-focus/stranger-id/c.jpg`] })).rejects.toMatchObject({ code: "FOREIGN_UPLOAD" });
    await changeFocusProof(subject(job.id), focus.id, "IN_PROGRESS", { action: "addPhotos", keys: [own, partner] });
    await changeFocusProof(subject(job.id), focus.id, "IN_PROGRESS", { action: "addPhotos", keys: [own] });
    expect(await missingFocusProof(subject(job.id))).toBeNull();
    const view = await cleanerFocusView(subject(job.id, id("partner")));
    expect(view.status === "active" ? view.proof.photos.map((photo) => photo.key) : null).toEqual([own, partner]);
    await changeFocusProof(subject(job.id), focus.id, "IN_PROGRESS", { action: "removePhoto", key: own });
    const proof = await m.client.cleaningFocusProof.findFirstOrThrow({ where: { jobId: job.id } });
    expect(proof.photoKeys).toEqual([partner]);
    expect(proof.removedPhotoKeys).toEqual([own]);
    await expect(changeFocusProof(subject(job.id), focus.id, "SUBMITTED", { action: "removePhoto", key: partner })).rejects.toMatchObject({ code: "JOB_FINISHED" });
  });

  it("no gate once the focus is ended mid-job, or when the focus was added after the job started, or proof is not required", async () => {
    await setPilot("ON");
    const focus = await createFocusPeriod(admin, wardrobes);
    const job = await makeJob("job-ended");
    await m.client.timeLog.create({ data: { jobId: job.id, userId: id("cleaner"), startedAt: new Date() } });
    expect(await missingFocusProof(subject(job.id))).not.toBeNull();
    const row = await m.client.cleaningFocus.findUniqueOrThrow({ where: { id: focus.id } });
    await patchFocusPeriod(admin, focus.id, { action: "end", expectedUpdatedAt: row.updatedAt.toISOString() });
    expect(await missingFocusProof(subject(job.id))).toBeNull();
    expect(await cleanerFocusView(subject(job.id))).toEqual({ status: "none" });

    const late = await makeJob("job-late", { day: "2031-03-20" });
    await m.client.timeLog.create({ data: { jobId: late.id, userId: id("cleaner"), startedAt: new Date(Date.now() - 60_000) } });
    await createFocusPeriod(admin, { ...wardrobes, title: "Ovens", startDate: "2031-03-18", endDate: "2031-03-24" });
    expect(await cleanerFocusView(subject(late.id, id("cleaner"), id("property-a"), "2031-03-20"))).toMatchObject({ status: "active", gate: false });
    expect(await missingFocusProof(subject(late.id, id("cleaner"), id("property-a"), "2031-03-20"))).toBeNull();

    const optional = await makeJob("job-optional", { day: "2031-03-28" });
    await createFocusPeriod(admin, { ...wardrobes, title: "Skirting", startDate: "2031-03-26", endDate: "2031-03-30", proofRequired: false });
    expect(await missingFocusProof(subject(optional.id, id("cleaner"), id("property-a"), "2031-03-28"))).toBeNull();
  });

  it("an edit that takes the job's property out of scope removes the gate", async () => {
    await setPilot("ON");
    const focus = await createFocusPeriod(admin, wardrobes);
    const job = await makeJob("job-edit");
    expect(await missingFocusProof(subject(job.id))).not.toBeNull();
    const row = await m.client.cleaningFocus.findUniqueOrThrow({ where: { id: focus.id } });
    await patchFocusPeriod(admin, focus.id, { action: "edit", expectedUpdatedAt: row.updatedAt.toISOString(), focus: { ...wardrobes, allProperties: false, propertyIds: [id("property-b")] } });
    expect(await missingFocusProof(subject(job.id))).toBeNull();
  });

  it("per period: jobs by outcome, unknown open jobs never counted as done", async () => {
    await setPilot("ON");
    const focus = await createFocusPeriod(admin, wardrobes);
    const withPhoto = await makeJob("p-photo");
    const notPossible = await makeJob("p-np", { propertyId: id("property-b") });
    await makeJob("p-missing", { status: "SUBMITTED" });
    await makeJob("p-open", { status: "ASSIGNED" });
    await makeJob("p-outside", { day: "2031-04-20" });
    await changeFocusProof(subject(withPhoto.id), focus.id, "IN_PROGRESS", { action: "addPhotos", keys: [`jobs/${withPhoto.id}/cleaning-focus/${id("cleaner")}/a.jpg`] });
    await changeFocusProof(subject(notPossible.id, id("cleaner"), id("property-b")), focus.id, "IN_PROGRESS", { action: "notPossible", reason: "No wardrobes" });
    const list = await listFocusJobs(focus.id);
    const mine = list.jobs.filter((job) => job.jobId.startsWith(tag));
    expect(Object.fromEntries(mine.map((job) => [job.jobId.replace(`${tag}-`, ""), job.outcome]))).toEqual({ "p-photo": "PHOTOS", "p-np": "NOT_POSSIBLE", "p-missing": "MISSING", "p-open": "NOT_FINISHED" });
    expect(mine.find((job) => job.outcome === "NOT_POSSIBLE")).toMatchObject({ notPossibleReason: "No wardrobes", recordedBy: "Casey Cleaner" });
    const period = (await listFocusPeriods()).periods.find((entry) => entry.id === focus.id)!;
    expect(period.counts).toMatchObject({ PHOTOS: 1, NOT_POSSIBLE: 1 });
    expect(period.counts!.MISSING).toBeGreaterThanOrEqual(1);
    expect(period.counts!.NOT_FINISHED).toBeGreaterThanOrEqual(1);
  });

  it("Today's card: lists today's matching jobs with the pilot on; nothing for other job types, when off or with no focus today", async () => {
    const todayKey = await organisationTodayKey();
    const end = new Date(`${todayKey}T00:00:00.000Z`);
    end.setUTCDate(end.getUTCDate() + 6);
    const today = [{ jobId: "today-job", propertyId: id("property-a"), propertyName: "Property A", jobType: "AIRBNB_TURNOVER", time: "10:00" }];
    await setPilot("ON");
    expect(await cleanerDashboardFocus(id("cleaner"), todayKey, today)).toEqual({ status: "none" });
    await createFocusPeriod(admin, { ...wardrobes, startDate: todayKey, endDate: end.toISOString().slice(0, 10) });
    expect(await cleanerDashboardFocus(id("cleaner"), todayKey, today)).toMatchObject({ status: "active", items: [{ heading: "This week's focus", title: "Inside wardrobes", jobs: [{ jobId: "today-job", propertyName: "Property A" }] }] });
    expect(await cleanerDashboardFocus(id("cleaner"), todayKey, [{ ...today[0], jobType: "GENERAL_CLEAN" }])).toEqual({ status: "none" });
    expect(await cleanerDashboardFocus(id("cleaner"), todayKey, [])).toEqual({ status: "none" });
    await setPilot("SCOPED", { userIds: [id("partner")] });
    expect(await cleanerDashboardFocus(id("cleaner"), todayKey, today)).toEqual({ status: "none" });
    await setPilot("OFF");
    expect(await cleanerDashboardFocus(id("partner"), todayKey, today)).toEqual({ status: "none" });
  });
});

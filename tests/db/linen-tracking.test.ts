// @vitest-environment node
import { randomUUID } from "node:crypto";
import { PrismaClient, Role } from "@prisma/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyCatalogAction } from "@/lib/linen/catalog";
import { applyPropertyAction, loadBeds, loadLinenOverview, loadPropertyLinen } from "@/lib/linen/property";
import { loadRunLinen, pieceCountExceptionKey, recordLinenReport, recordPieceCount } from "@/lib/linen/run";

const m = vi.hoisted(() => ({ client: null as any, mime: "image/jpeg", pilot: true }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: new Proxy({}, { get(_target, key) { const value = m.client[key]; return typeof value === "function" ? value.bind(m.client) : value; } }) }));
vi.mock("@/lib/s3", () => ({ publicUrl: (key: string) => `https://example.invalid/${key}`, resolveS3: async () => ({ client: { headObject: () => ({ promise: async () => ({ ContentType: m.mime, ContentLength: 10 }) }) }, bucket: "fixture" }) }));
vi.mock("@/lib/pilots/state", () => ({ isPilotOn: async () => m.pilot }));

const url = process.env.SNEEK_TEST_DATABASE_URL;
let id = "";
let cleaner = "";
let laundry = "";
let other = "";
let sheet = "";
let pillowcase = "";
let kit = "";
let bed = "";

const admin = () => ({ id, role: Role.ADMIN });
const photo = (userId: string) => `laundry/linen/${userId}/${randomUUID()}.jpg`;
const count = (stage: "CLEANER_PACKED" | "LAUNDRY_RECEIVED" | "LAUNDRY_RETURNED", sheets: number, cases: number, extra: Record<string, unknown> = {}) => ({
  requestId: randomUUID(),
  taskId: id,
  stage,
  lines: [{ pieceTypeId: sheet, count: sheets }, { pieceTypeId: pillowcase, count: cases }],
  reason: null,
  photoKey: null,
  ...extra,
});

describe.skipIf(!url)("linen tracking", () => {
  beforeAll(async () => {
    const parsed = new URL(url!);
    if (!["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname) || parsed.port !== "55439") throw new Error("Loopback test database on port 55439 required");
    m.client = new PrismaClient({ datasources: { db: { url } } });
    await m.client.$connect();
  });

  beforeEach(async () => {
    id = `qa-linen-${randomUUID()}`;
    cleaner = `${id}-cleaner`;
    laundry = `${id}-laundry`;
    other = `${id}-other`;
    m.mime = "image/jpeg";
    m.pilot = true;
    await m.client.client.create({ data: { id, name: "Linen fixture" } });
    await m.client.user.createMany({
      data: [
        { id, email: `${id}@example.invalid`, role: "ADMIN" },
        { id: cleaner, email: `${cleaner}@example.invalid`, role: "CLEANER" },
        { id: laundry, email: `${laundry}@example.invalid`, role: "LAUNDRY" },
        { id: other, email: `${other}@example.invalid`, role: "CLEANER" },
      ],
    });
    await m.client.property.create({ data: { id, clientId: id, name: "Linen fixture", address: "1 Test Street", suburb: "Sydney", laundryEnabled: true, linenMethod: "PIECE_COUNT", accessInfo: { laundryTeamUserIds: [laundry] } } });
    await m.client.job.create({ data: { id, jobNumber: id, propertyId: id, jobType: "AIRBNB_TURNOVER", scheduledDate: new Date("2026-12-22T00:00:00Z") } });
    await m.client.jobAssignment.create({ data: { jobId: id, userId: cleaner, responseStatus: "ACCEPTED" } });
    await m.client.laundryTask.create({ data: { id, jobId: id, propertyId: id, status: "CONFIRMED", pickupDate: new Date("2026-12-22T00:00:00Z"), dropoffDate: new Date("2026-12-24T00:00:00Z") } });
    await applyCatalogAction(id, { action: "savePiece", id: null, name: `Sheet ${id}`, sizes: null, replacementCostCents: 2500, isActive: true });
    await applyCatalogAction(id, { action: "savePiece", id: null, name: `Pillowcase ${id}`, sizes: null, replacementCostCents: null, isActive: true });
    sheet = (await m.client.linenPieceType.findUnique({ where: { name: `Sheet ${id}` } })).id;
    pillowcase = (await m.client.linenPieceType.findUnique({ where: { name: `Pillowcase ${id}` } })).id;
    await applyCatalogAction(id, { action: "saveKit", id: null, name: `Queen ${id}`, isActive: true, items: [{ pieceTypeId: sheet, quantity: 1 }, { pieceTypeId: pillowcase, quantity: 4 }] });
    kit = (await m.client.linenKit.findUnique({ where: { name: `Queen ${id}` } })).id;
    await applyPropertyAction(id, id, { action: "saveBed", id: null, name: "Bed 1", kitId: kit, targetSets: 3, setsHeld: 3, recount: true, isActive: true }, new Date("2026-12-01T00:00:00Z"));
    bed = (await m.client.propertyLinenBed.findFirst({ where: { propertyId: id } })).id;
  });

  afterEach(async () => {
    await m.client.appSetting.deleteMany({ where: { key: { startsWith: `linen_bag_v1:bag:${id}` } } });
    await m.client.auditLog.deleteMany({ where: { userId: { in: [id, cleaner, laundry, other] } } });
    await m.client.laundryQuantityException.deleteMany({ where: { originalTaskId: id } });
    await m.client.linenWriteOff.deleteMany({ where: { propertyId: id } });
    await m.client.linenReport.deleteMany({ where: { propertyId: id } });
    await m.client.linenPieceCount.deleteMany({ where: { propertyId: id } });
    await m.client.propertyLinenBed.deleteMany({ where: { propertyId: id } });
    await m.client.linenKit.deleteMany({ where: { id: kit } });
    await m.client.linenPieceType.deleteMany({ where: { id: { in: [sheet, pillowcase] } } });
    await m.client.laundryTask.deleteMany({ where: { id } });
    await m.client.jobAssignment.deleteMany({ where: { jobId: id } });
    await m.client.job.deleteMany({ where: { id } });
    await m.client.property.deleteMany({ where: { id } });
    await m.client.user.deleteMany({ where: { id: { in: [id, cleaner, laundry, other] } } });
    await m.client.client.deleteMany({ where: { id } });
  });

  afterAll(async () => {
    await m.client?.$disconnect();
  });

  it("saves a matching count without opening an exception", async () => {
    await recordPieceCount({ id: cleaner, role: Role.CLEANER }, count("CLEANER_PACKED", 2, 7));
    const result = await recordPieceCount({ id: laundry, role: Role.LAUNDRY }, count("LAUNDRY_RECEIVED", 2, 7));
    expect(result).toMatchObject({ compared: true, differences: [], exceptionId: null });
    expect(await m.client.laundryQuantityException.count({ where: { originalTaskId: id } })).toBe(0);
  });

  it("opens a bag exception in pieces the moment the laundry's count differs", async () => {
    await recordPieceCount({ id: cleaner, role: Role.CLEANER }, count("CLEANER_PACKED", 2, 7));
    const result = await recordPieceCount({ id: laundry, role: Role.LAUNDRY }, count("LAUNDRY_RECEIVED", 2, 6, { reason: "One fewer in the bag", photoKey: photo(laundry) }));
    expect(result.differences).toEqual([{ pieceTypeId: pillowcase, name: `Pillowcase ${id}`, expected: 7, actual: 6 }]);
    const exception = await m.client.laundryQuantityException.findUnique({ where: { pickupConfirmationId: pieceCountExceptionKey(result.id) } });
    expect(exception).toMatchObject({ unit: "pieces", expectedCount: 9, actualCount: 8, resolvedAt: null, reportedById: laundry, propertyId: id });
    const overview = await loadLinenOverview(90, new Date("2026-12-20T00:00:00Z"));
    expect(overview.pieceExceptions.find((row) => row.id === exception.id)?.differences).toEqual([{ name: `Pillowcase ${id}`, expected: 7, actual: 6 }]);
  });

  it("refuses a differing count that has no reason or no photo of the counter's own, and saves nothing", async () => {
    await recordPieceCount({ id: cleaner, role: Role.CLEANER }, count("CLEANER_PACKED", 2, 7));
    const actor = { id: laundry, role: Role.LAUNDRY };
    await expect(recordPieceCount(actor, count("LAUNDRY_RECEIVED", 2, 6, { photoKey: photo(laundry) }))).rejects.toThrow("Say why");
    await expect(recordPieceCount(actor, count("LAUNDRY_RECEIVED", 2, 6, { reason: "One fewer" }))).rejects.toThrow("photo");
    await expect(recordPieceCount(actor, count("LAUNDRY_RECEIVED", 2, 6, { reason: "One fewer", photoKey: photo(cleaner) }))).rejects.toThrow("photo");
    m.mime = "application/pdf";
    await expect(recordPieceCount(actor, count("LAUNDRY_RECEIVED", 2, 6, { reason: "One fewer", photoKey: photo(laundry) }))).rejects.toThrow("image");
    expect(await m.client.linenPieceCount.count({ where: { laundryTaskId: id, stage: "LAUNDRY_RECEIVED" } })).toBe(0);
  });

  it("marks a count with nothing before it as not compared instead of a match", async () => {
    const result = await recordPieceCount({ id: laundry, role: Role.LAUNDRY }, count("LAUNDRY_RECEIVED", 2, 6));
    expect(result).toMatchObject({ compared: false, differences: [], exceptionId: null });
  });

  it("returns the saved count when the same request is sent twice", async () => {
    const input = count("CLEANER_PACKED", 2, 7);
    const first = await recordPieceCount({ id: cleaner, role: Role.CLEANER }, input);
    const again = await recordPieceCount({ id: cleaner, role: Role.CLEANER }, input);
    expect(again.id).toBe(first.id);
    expect(await m.client.linenPieceCount.count({ where: { laundryTaskId: id } })).toBe(1);
    await expect(recordPieceCount(admin(), { ...input, stage: "LAUNDRY_RECEIVED" })).rejects.toThrow("already used");
  });

  it("keeps each role to its own stage and scope", async () => {
    await expect(recordPieceCount({ id: cleaner, role: Role.CLEANER }, count("LAUNDRY_RECEIVED", 2, 7))).rejects.toThrow("laundry team");
    await expect(recordPieceCount({ id: laundry, role: Role.LAUNDRY }, count("CLEANER_PACKED", 2, 7))).rejects.toThrow("cleaner");
    await expect(recordPieceCount({ id: other, role: Role.CLEANER }, count("CLEANER_PACKED", 2, 7))).rejects.toThrow("not assigned");
    await m.client.property.update({ where: { id }, data: { accessInfo: { laundryTeamUserIds: [other] } } });
    await expect(loadRunLinen({ id: laundry, role: Role.LAUNDRY }, { id })).rejects.toThrow("not available");
    await expect(loadRunLinen({ id: other, role: Role.CLEANER }, { jobId: id })).rejects.toThrow("not assigned");
  });

  it("refuses an empty count with nothing to differ from, and treats an empty bag after a count as a difference", async () => {
    await expect(recordPieceCount({ id: cleaner, role: Role.CLEANER }, count("CLEANER_PACKED", 0, 0))).rejects.toThrow("Nothing was counted");
    await expect(recordPieceCount({ id: laundry, role: Role.LAUNDRY }, count("LAUNDRY_RECEIVED", 0, 0))).rejects.toThrow("Nothing was counted");
    expect(await m.client.linenPieceCount.count({ where: { propertyId: id } })).toBe(0);
    await recordPieceCount({ id: cleaner, role: Role.CLEANER }, count("CLEANER_PACKED", 2, 7));
    await expect(recordPieceCount({ id: laundry, role: Role.LAUNDRY }, count("LAUNDRY_RECEIVED", 0, 0))).rejects.toThrow("Say why");
    const empty = await recordPieceCount({ id: laundry, role: Role.LAUNDRY }, count("LAUNDRY_RECEIVED", 0, 0, { reason: "The bag was empty", photoKey: photo(laundry) }));
    expect(empty.exceptionId).toBeTruthy();
  });

  it("refuses counts and reports while the pilot is off, and shows nothing", async () => {
    m.pilot = false;
    expect(await loadRunLinen({ id: cleaner, role: Role.CLEANER }, { jobId: id })).toEqual({ pilotOn: false });
    await expect(recordPieceCount({ id: cleaner, role: Role.CLEANER }, count("CLEANER_PACKED", 2, 7))).rejects.toThrow("switched off");
    await expect(recordLinenReport({ id: cleaner, role: Role.CLEANER }, { requestId: randomUUID(), jobId: id, bedId: bed, pieceTypeId: sheet, quantity: 1, reason: "NOT_THERE", photoKey: null, note: null })).rejects.toThrow("switched off");
  });

  it("refuses piece counts at a kit property", async () => {
    await applyPropertyAction(id, id, { action: "setMethod", method: "KIT" });
    await expect(recordPieceCount({ id: cleaner, role: Role.CLEANER }, count("CLEANER_PACKED", 2, 7))).rejects.toThrow("uses kits");
    const view = await loadRunLinen({ id: cleaner, role: Role.CLEANER }, { jobId: id });
    expect(view).toMatchObject({ pilotOn: true, method: "KIT" });
  });

  it("follows the client, then the default, when the property has no method of its own", async () => {
    await applyPropertyAction(id, id, { action: "setMethod", method: null });
    expect((await loadPropertyLinen(id)).resolved.source).toBe("DEFAULT");
    await applyCatalogAction(id, { action: "setClientMethod", clientId: id, method: "PIECE_COUNT" });
    expect((await loadPropertyLinen(id)).resolved).toEqual({ method: "PIECE_COUNT", source: "CLIENT" });
  });

  it("treats a cleaner report as a claim: nothing is written off until the office decides", async () => {
    const actor = { id: cleaner, role: Role.CLEANER };
    await expect(recordLinenReport(actor, { requestId: randomUUID(), jobId: id, bedId: bed, pieceTypeId: sheet, quantity: 1, reason: "STAINED", photoKey: null, note: null })).rejects.toThrow("photo");
    const request = { requestId: randomUUID(), jobId: id, bedId: bed, pieceTypeId: pillowcase, quantity: 2, reason: "NOT_THERE" as const, photoKey: null, note: "Two missing from the bag" };
    const report = await recordLinenReport(actor, request);
    expect((await recordLinenReport(actor, request)).id).toBe(report.id);
    expect(await m.client.linenWriteOff.count({ where: { propertyId: id } })).toBe(0);
    expect((await loadBeds(id))[0].standing).toMatchObject({ setsNow: 3, level: "ENOUGH" });
    expect((await loadPropertyLinen(id)).reports).toHaveLength(1);
    await applyPropertyAction(id, id, { action: "dismissReport", reportId: report.id, note: "Found in the cupboard" });
    expect((await loadPropertyLinen(id)).reports).toHaveLength(0);
    await expect(applyPropertyAction(id, id, { action: "dismissReport", reportId: report.id, note: "Again" })).rejects.toThrow("already answered");
  });

  it("writes off with a photo, copies the price, and keeps an unpriced piece as not known", async () => {
    const base = { action: "writeOff" as const, bedId: bed, reason: "TORN" as const, note: null, sourceReportId: null, sourceExceptionId: null };
    await expect(applyPropertyAction(id, id, { ...base, requestId: randomUUID(), pieceTypeId: sheet, quantity: 1, photoKey: null })).rejects.toThrow("photo");
    const request = { ...base, requestId: randomUUID(), pieceTypeId: sheet, quantity: 1, photoKey: photo(id) };
    await applyPropertyAction(id, id, request);
    await applyPropertyAction(id, id, request);
    await applyPropertyAction(id, id, { ...base, requestId: randomUUID(), pieceTypeId: pillowcase, quantity: 2, photoKey: photo(id) });
    await applyCatalogAction(id, { action: "savePiece", id: sheet, name: `Sheet ${id}`, sizes: null, replacementCostCents: 9900, isActive: true });
    const view = await loadPropertyLinen(id);
    expect(view.writeOffs).toHaveLength(2);
    expect(view.lossTotal).toEqual({ knownCents: 2500, unknownPieces: 2, pieces: 3 });
    expect(view.beds[0].standing).toMatchObject({ setsNow: 2, level: "LOW" });
    const overview = await loadLinenOverview(90, new Date("2026-12-20T00:00:00Z"));
    expect(overview.losses.find((row) => row.propertyId === id)).toMatchObject({ torn: 3, stained: 0, lost: 0, method: "PIECE_COUNT" });
    expect(overview.warnings.find((row) => row.propertyId === id)).toMatchObject({ bedName: "Bed 1", level: "LOW", nextCleanDate: "2026-12-22" });
  });

  it("answers a report with a write-off using the cleaner's photo, once", async () => {
    const report = await recordLinenReport({ id: cleaner, role: Role.CLEANER }, { requestId: randomUUID(), jobId: id, bedId: bed, pieceTypeId: sheet, quantity: 1, reason: "STAINED", photoKey: photo(cleaner), note: null });
    const answer = { action: "writeOff" as const, bedId: bed, pieceTypeId: sheet, quantity: 1, reason: "STAINED" as const, photoKey: null, note: null, sourceReportId: report.id, sourceExceptionId: null };
    await applyPropertyAction(id, id, { ...answer, requestId: randomUUID() });
    expect(await m.client.linenReport.findUnique({ where: { id: report.id } })).toMatchObject({ status: "WRITTEN_OFF", resolvedById: id });
    await expect(applyPropertyAction(id, id, { ...answer, requestId: randomUUID() })).rejects.toThrow("already answered");
    expect(await m.client.linenWriteOff.count({ where: { propertyId: id } })).toBe(1);
  });

  it("counts a bag that is out against the bed and a recount resets earlier write-offs", async () => {
    const record = { bagId: `${id}-1`, propertyId: id, taskId: id, jobId: id, version: 1, status: "PICKED_UP", observedAt: new Date().toISOString(), recordedAt: new Date().toISOString(), location: "Van", contents: null, itemCount: null, note: "fixture", actorId: laundry, source: "LAUNDRY_RECORDED", bedId: bed };
    await m.client.appSetting.create({ data: { key: `linen_bag_v1:bag:${id}`, value: record } });
    expect((await loadBeds(id))[0].standing).toMatchObject({ atLaundry: 1, cleanOnSite: 1, level: "ENOUGH" });
    await m.client.appSetting.update({ where: { key: `linen_bag_v1:bag:${id}` }, data: { value: { ...record, status: "RETURNED" } } });
    expect((await loadBeds(id))[0].standing).toMatchObject({ atLaundry: 0, cleanOnSite: 2 });
    await applyPropertyAction(id, id, { action: "writeOff", requestId: randomUUID(), bedId: bed, pieceTypeId: sheet, quantity: 1, reason: "LOST", photoKey: photo(id), note: null, sourceReportId: null, sourceExceptionId: null }, new Date("2026-12-10T00:00:00Z"));
    expect((await loadBeds(id))[0].standing.setsNow).toBe(2);
    await applyPropertyAction(id, id, { action: "saveBed", id: bed, name: "Bed 1", kitId: kit, targetSets: 3, setsHeld: 3, recount: true, isActive: true }, new Date("2026-12-15T00:00:00Z"));
    expect((await loadBeds(id))[0].standing.setsNow).toBe(3);
    await applyPropertyAction(id, id, { action: "saveBed", id: bed, name: "Bed 1", kitId: kit, targetSets: 3, setsHeld: null, recount: true, isActive: true });
    expect((await loadBeds(id))[0].standing.level).toBe("NOT_COUNTED");
  });

  it("refuses a name that is already used and a kit with a piece that is gone", async () => {
    await expect(applyCatalogAction(id, { action: "savePiece", id: null, name: `Sheet ${id}`, sizes: null, replacementCostCents: null, isActive: true })).rejects.toThrow("already used");
    await expect(applyCatalogAction(id, { action: "saveKit", id: null, name: `King ${id}`, isActive: true, items: [{ pieceTypeId: "missing", quantity: 1 }] })).rejects.toThrow("no longer exists");
    await expect(applyPropertyAction(id, `${id}-nope`, { action: "setMethod", method: "KIT" })).rejects.toThrow("no longer exists");
  });
});

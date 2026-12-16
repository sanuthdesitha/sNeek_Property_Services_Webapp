// @vitest-environment node
/**
 * The property › What's here on PostgreSQL (2026-12-16): office saves merge
 * one after the other and mark an approved checklist for review; cleaners'
 * suggestions are records only, sent once per request key, told to the
 * office through the inbox intent pipeline (never email or SMS), and decided
 * once; accepting changes the answer, declining changes nothing.
 * Run with SNEEK_TEST_DATABASE_URL pointing at a migrated disposable database.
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

import {
  AmenityError,
  decideAmenitySuggestion,
  loadAmenityOverview,
  loadCleanerAmenityView,
  saveAmenityAnswers,
  suggestAmenity,
} from "@/lib/properties/amenities-server";

const url = process.env.SNEEK_TEST_DATABASE_URL;
const tag = `pam-${randomUUID().slice(0, 8)}`;
const id = (name: string) => `${tag}-${name}`;
const USERS = ["admin", "ops", "cleaner", "partner"].map(id);
const admin = { id: id("admin"), role: "ADMIN" as const };
const ops = { id: id("ops"), role: "OPS_MANAGER" as const };
const cleaner = { id: id("cleaner"), name: "Casey Cleaner" };
const partner = { id: id("partner"), name: "Pat Partner" };
const key = (name: string) => `${tag}-${name}`.replace(/[^A-Za-z0-9_-]/g, "");
const PROPERTY = id("property");

const OPS_POLICY_KEY = "ops_feature_permissions_v1";
let savedOpsPolicy: Prisma.JsonValue | undefined;

async function errorCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (err) {
    if (err instanceof AmenityError) return err.code;
    throw err;
  }
  return "NO_ERROR";
}

async function property() {
  return m.client.property.findUniqueOrThrow({ where: { id: PROPERTY }, select: { features: true, hasBalcony: true, amenitiesConfirmed: true, amenitiesConfirmedById: true } });
}

describe.skipIf(!url)("Property What's here (PostgreSQL)", () => {
  beforeAll(async () => {
    const parsed = new URL(url!);
    if (parsed.hostname !== "127.0.0.1" || parsed.port !== "55439") throw new Error("Dedicated loopback fixture database required");
    m.client = new PrismaClient({ datasources: { db: { url } } });
    await m.client.$connect();
    savedOpsPolicy = (await m.client.appSetting.findUnique({ where: { key: OPS_POLICY_KEY } }))?.value;
    const opsPolicy = { revision: 1, presets: [], assignments: { [id("ops")]: { presetId: "existing", overrides: { jobs: "manage" } } } };
    await m.client.appSetting.upsert({ where: { key: OPS_POLICY_KEY }, create: { key: OPS_POLICY_KEY, value: opsPolicy }, update: { value: opsPolicy } });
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
    await m.client.property.create({
      data: { id: PROPERTY, clientId: id("client"), name: `${tag} Unit 4`, address: "1 Fixture Street", suburb: "Sydney", features: { bbq: true }, hasBalcony: true },
    });
    await m.client.job.create({
      data: {
        id: id("job"),
        jobNumber: id("job"),
        propertyId: PROPERTY,
        jobType: "AIRBNB_TURNOVER",
        status: "IN_PROGRESS",
        fixedPrice: 120,
        scheduledDate: new Date("2026-12-16T00:00:00Z"),
        startTime: "10:00",
        assignments: { create: [{ userId: id("cleaner"), responseStatus: "ACCEPTED" }, { userId: id("partner"), responseStatus: "ACCEPTED" }] },
      },
    });
  });

  afterEach(async () => {
    await m.client.notificationAttempt.deleteMany({ where: { intent: { recipientId: { in: USERS } } } });
    await m.client.notificationIntent.deleteMany({ where: { recipientId: { in: USERS } } });
    await m.client.notification.deleteMany({ where: { userId: { in: USERS } } });
    await m.client.auditLog.deleteMany({ where: { userId: { in: USERS } } });
    await m.client.propertyAmenitySuggestion.deleteMany({ where: { propertyId: PROPERTY } });
    await m.client.propertyChecklistProfile.deleteMany({ where: { propertyId: PROPERTY } });
    await m.client.jobAssignment.deleteMany({ where: { jobId: { startsWith: tag } } });
    await m.client.job.deleteMany({ where: { id: { startsWith: tag } } });
    await m.client.property.deleteMany({ where: { id: PROPERTY } });
    await m.client.client.deleteMany({ where: { id: id("client") } });
    await m.client.user.deleteMany({ where: { id: { in: USERS } } });
  });

  afterAll(async () => {
    if (!m.client) return;
    if (savedOpsPolicy === undefined) await m.client.appSetting.deleteMany({ where: { key: OPS_POLICY_KEY } });
    else await m.client.appSetting.update({ where: { key: OPS_POLICY_KEY }, data: { value: savedOpsPolicy as Prisma.InputJsonValue } });
    await m.client.$disconnect();
  });

  it("starts with older values stored but every line Not answered", async () => {
    const overview = await loadAmenityOverview(PROPERTY);
    expect(overview).not.toBeNull();
    const bbq = overview!.answers.find((row) => row.key === "bbq")!;
    expect(bbq).toEqual({ key: "bbq", answer: null, stored: true });
    expect(overview!.answers.every((row) => row.answer === null)).toBe(true);
    expect(overview!.confirmedAt).toBeNull();
  });

  it("saves only the lines sent, records who answered, and marks an approved checklist for review", async () => {
    await m.client.propertyChecklistProfile.create({ data: { propertyId: PROPERTY, status: "APPROVED", selections: {} } as Prisma.PropertyChecklistProfileUncheckedCreateInput });
    const first = await saveAmenityAnswers(PROPERTY, { bbq: false, balcony: true }, admin);
    expect(first.changed).toEqual(["bbq"]);
    let row = await property();
    expect(row.features).toEqual({ bbq: false });
    expect(row.hasBalcony).toBe(true);
    expect(row.amenitiesConfirmed.sort()).toEqual(["balcony", "bbq"]);
    expect(row.amenitiesConfirmedById).toBe(id("admin"));
    expect((await m.client.propertyChecklistProfile.findFirstOrThrow({ where: { propertyId: PROPERTY } })).status).toBe("STALE");

    // Two offices saving different lines at once: both answers survive.
    await Promise.all([saveAmenityAnswers(PROPERTY, { pool: true }, admin), saveAmenityAnswers(PROPERTY, { spa: false }, ops)]);
    row = await property();
    expect(row.features).toEqual({ bbq: false, pool: true, spa: false });
    expect(row.amenitiesConfirmed.sort()).toEqual(["balcony", "bbq", "pool", "spa"]);
    const audits = await m.client.auditLog.count({ where: { entityId: PROPERTY, action: "PROPERTY_AMENITIES_SAVE" } });
    expect(audits).toBe(3);
  });

  it("confirming what is stored changes nothing and leaves an approved checklist approved", async () => {
    await m.client.propertyChecklistProfile.create({ data: { propertyId: PROPERTY, status: "APPROVED", selections: {} } as Prisma.PropertyChecklistProfileUncheckedCreateInput });
    const result = await saveAmenityAnswers(PROPERTY, { bbq: true }, admin);
    expect(result.changed).toEqual([]);
    expect((await m.client.propertyChecklistProfile.findFirstOrThrow({ where: { propertyId: PROPERTY } })).status).toBe("APPROVED");
  });

  it("refuses an unknown line without writing anything", async () => {
    expect(await errorCode(saveAmenityAnswers(PROPERTY, { helipad: true }, admin))).toBe("UNKNOWN_AMENITY");
    expect((await property()).amenitiesConfirmed).toEqual([]);
  });

  it("a suggestion is a record only, told to the office by inbox, and a retry with the same key sends nothing new", async () => {
    const sent = await suggestAmenity(id("job"), cleaner, { amenityKey: "bbq", value: false, note: "Only the bench is left", requestKey: key("s1") });
    expect(sent.outcome).toBe("CREATED");
    expect((await property()).features).toEqual({ bbq: true });

    const intents = await m.client.notificationIntent.findMany({ where: { id: { in: sent.intentIds } } });
    expect(intents.map((row) => row.recipientId).sort()).toEqual([id("admin"), id("ops")].sort());
    expect(new Set(intents.map((row) => row.transport))).toEqual(new Set(["INBOX"]));
    for (const intent of intents) {
      const envelope = intent.envelope as { eventKey: string; body: string; url?: string };
      expect(envelope.eventKey).toBe("property_amenity_suggestion.suggested");
      expect(envelope.body).toContain("Casey Cleaner");
      expect(envelope.body).toContain("Only the bench is left");
      expect(envelope.url).toBe(`/v2/admin/properties/${PROPERTY}?tab=here`);
    }

    const replay = await suggestAmenity(id("job"), cleaner, { amenityKey: "bbq", value: false, requestKey: key("s1") });
    expect(replay.outcome).toBe("REPLAYED");
    expect(replay.suggestion.id).toBe(sent.suggestion.id);
    expect(replay.intentIds).toEqual([]);

    // The same key reused for a different line is refused, not merged.
    expect(await errorCode(suggestAmenity(id("job"), cleaner, { amenityKey: "pool", value: true, requestKey: key("s1") }))).toBe("KEY_REUSED");

    // Another cleaner saying the same thing joins the open question.
    const same = await suggestAmenity(id("job"), partner, { amenityKey: "bbq", value: false, requestKey: key("p1") });
    expect(same.outcome).toBe("ALREADY_OPEN");
    expect(await m.client.propertyAmenitySuggestion.count({ where: { propertyId: PROPERTY } })).toBe(1);
  });

  it("two taps racing with one key make one suggestion", async () => {
    const input = { amenityKey: "pool", value: true, requestKey: key("race") };
    const results = await Promise.all([suggestAmenity(id("job"), cleaner, input), suggestAmenity(id("job"), cleaner, input)]);
    expect(results.map((row) => row.suggestion.id)[0]).toBe(results[1].suggestion.id);
    expect(await m.client.propertyAmenitySuggestion.count({ where: { propertyId: PROPERTY } })).toBe(1);
  });

  it("refuses a suggestion the office already has", async () => {
    await saveAmenityAnswers(PROPERTY, { pool: true }, admin);
    expect(await errorCode(suggestAmenity(id("job"), cleaner, { amenityKey: "pool", value: true, requestKey: key("dup") }))).toBe("ALREADY_SO");
  });

  it("accept answers the line once and closes matching suggestions; a second decision is refused", async () => {
    const sent = await suggestAmenity(id("job"), cleaner, { amenityKey: "balcony", value: false, requestKey: key("b1") });
    const decisions = await Promise.allSettled([
      decideAmenitySuggestion(PROPERTY, sent.suggestion.id, "ACCEPT", admin),
      decideAmenitySuggestion(PROPERTY, sent.suggestion.id, "DECLINE", ops),
    ]);
    const fulfilled = decisions.filter((row) => row.status === "fulfilled");
    const rejected = decisions.filter((row): row is PromiseRejectedResult => row.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0].reason as AmenityError).code).toBe("ALREADY_DECIDED");

    const decided = await m.client.propertyAmenitySuggestion.findUniqueOrThrow({ where: { id: sent.suggestion.id } });
    const row = await property();
    if (decided.status === "ACCEPTED") {
      expect(decided.decidedById).toBe(id("admin"));
      expect(row.hasBalcony).toBe(false);
      expect(row.amenitiesConfirmed).toEqual(["balcony"]);
    } else {
      expect(decided.decidedByRole).toBe("OPS_MANAGER");
      expect(row.hasBalcony).toBe(true);
      expect(row.amenitiesConfirmed).toEqual([]);
    }
  });

  it("decline changes nothing on the property and the cleaner sees the outcome", async () => {
    const sent = await suggestAmenity(id("job"), cleaner, { amenityKey: "bbq", value: false, requestKey: key("d1") });
    await decideAmenitySuggestion(PROPERTY, sent.suggestion.id, "DECLINE", ops);
    expect(await property()).toMatchObject({ features: { bbq: true }, hasBalcony: true, amenitiesConfirmed: [] });
    const view = await loadCleanerAmenityView(id("job"), id("cleaner"));
    expect(view.sent).toEqual([expect.objectContaining({ id: sent.suggestion.id, status: "DECLINED", amenityKey: "bbq" })]);
    expect(view.lines.find((line) => line.key === "bbq")?.office).toBeNull();
    // A suggestion from another property cannot be decided through this one.
    expect(await errorCode(decideAmenitySuggestion(id("elsewhere"), sent.suggestion.id, "ACCEPT", admin))).toBe("NOT_FOUND");
  });
});

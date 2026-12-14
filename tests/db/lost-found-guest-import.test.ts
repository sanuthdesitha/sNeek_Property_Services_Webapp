// @vitest-environment node
/**
 * Lost and found guest details through the REAL path (owner report
 * 2026-12-03): a feed is parsed and synced by lib/ical/sync.ts, an item is
 * logged with lib/lost-found/create.ts, and the item's guest fields are read
 * back. `guestName` is never seeded by hand on a booking here.
 *
 * The feed shapes are INFERRED (no real feed sample is in the repository):
 * a Hospitable-style DESCRIPTION with Reservation Code / Phone / Email /
 * Profile / Adults lines and a guest-name SUMMARY; a direct Airbnb export
 * ("Reserved", "Reservation URL", "Phone Number (Last 4 Digits)"); Booking.com
 * "CLOSED - Not available"; a blocked "Airbnb (Not available)".
 */
import { randomUUID } from "node:crypto";
import { PrismaClient, Role } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ client: null as any, feed: "", settingKeys: [] as string[], ruleVersionIds: [] as string[] }));
vi.mock("@/lib/db", () => ({ db: new Proxy({}, { get(_target, key) { const value = m.client[key]; return typeof value === "function" ? value.bind(m.client) : value; } }) }));
vi.mock("@/lib/settings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/settings")>();
  return { ...actual, getAppSettings: async () => ({ ...(await actual.getAppSettings()), timezone: "Australia/Sydney" }) };
});

// The feed host is a test name with no DNS record and fetch is stubbed; the public-host rule
// (security review 2026-12-14) has its own tests, so only the address check is replaced here.
vi.mock("@/lib/security/ssrf", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/security/ssrf")>()),
  assertSafePublicUrl: vi.fn(async (address: string) => new URL(address)),
}));
import { syncPropertyIcal } from "@/lib/ical/sync";
import { createLostFoundItem } from "@/lib/lost-found/create";
import { applyLostFoundChange, applyGuestSubmission, LostFoundRuleError } from "@/lib/lost-found/mutations";
import { checkoutDaySuggestion, latestGuestSubmission, listPickerBookings } from "@/lib/lost-found/booking-picker";
import { backfillName } from "../../scripts/backfill/backfill-reservation-guest-names";

const url = process.env.SNEEK_TEST_DATABASE_URL;
const [officeId, clientId, propertyId, integrationId] = Array.from({ length: 4 }, () => randomUUID());

function day(offset: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10).replace(/-/g, "");
}
function event(uid: string, start: number, end: number, summary: string, description?: string): string {
  return [
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `DTSTART;VALUE=DATE:${day(start)}`,
    `DTEND;VALUE=DATE:${day(end)}`,
    `SUMMARY:${summary}`,
    ...(description ? [`DESCRIPTION:${description}`] : []),
    "END:VEVENT",
  ].join("\r\n");
}
const HOSPITABLE = event("hosp-1@fixture", 1, 4, "Priya Patel",
  "Reservation Code: HMXYZ98765\\nPhone: 0412 345 678\\nEmail: priya.patel@guest.airbnb.com\\nProfile: https://www.airbnb.com/users/show/123\\nAdults: 2\\nChildren: 1");
const AIRBNB_DIRECT = event("airbnb-1@fixture", 5, 8, "Reserved",
  "Reservation URL: https://www.airbnb.com/hosting/reservations/details/HMABCD1234\\nPhone Number (Last 4 Digits): 1234");
const BOOKING_CLOSED = event("bcom-1@fixture", 9, 11, "CLOSED - Not available");
const AIRBNB_BLOCKED = event("block-1@fixture", 12, 14, "Airbnb (Not available)");
const NAME_LINE = event("hosp-2@fixture", 15, 17, "Reserved - Tom Nguyen (HMTOM12345)",
  "Guest name: Tom Nguyen\\nConfirmation code: HMTOM12345\\nGuest phone: +44 7700 900123\\nEmail: (no email alias available)");
const FEED = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//fixture//EN", HOSPITABLE, AIRBNB_DIRECT, BOOKING_CLOSED, AIRBNB_BLOCKED, NAME_LINE, "END:VCALENDAR"].join("\r\n");

describe.skipIf(!url)("lost and found guest details from the real sync (database)", () => {
  beforeAll(async () => {
    if (new URL(url!).hostname !== "127.0.0.1" || new URL(url!).port !== "55439") throw Error("Dedicated loopback fixture database required");
    m.client = new PrismaClient({ datasources: { db: { url } } });
    // The sync writes a laundry draft setting and may seed the scheduling rule book: removed afterwards.
    m.settingKeys = (await m.client.appSetting.findMany({ select: { key: true } })).map((row: { key: string }) => row.key);
    m.ruleVersionIds = (await m.client.schedulingRuleVersion.findMany({ select: { id: true } })).map((row: { id: string }) => row.id);
    await m.client.user.create({ data: { id: officeId, email: `${officeId}@example.invalid`, role: Role.ADMIN, name: "Office" } });
    await m.client.client.create({ data: { id: clientId, name: "Guest import fixture" } });
    await m.client.property.create({ data: { id: propertyId, name: "Guest import Bondi", clientId, address: "1 Fixture St", suburb: "Bondi" } });
    await m.client.integration.create({ data: { id: integrationId, propertyId, isEnabled: true, icalUrl: "https://feed.invalid/fixture.ics" } });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(m.feed, { status: 200, headers: { "content-type": "text/calendar" } })));
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    if (!m.client) return;
    const itemIds = (await m.client.lostFoundItem.findMany({ where: { propertyId }, select: { id: true } })).map((row: { id: string }) => row.id);
    await m.client.lostFoundReturnRequest.deleteMany({ where: { itemId: { in: itemIds } } });
    await m.client.lostFoundEvent.deleteMany({ where: { itemId: { in: itemIds } } });
    await m.client.lostFoundItem.deleteMany({ where: { propertyId } });
    const jobIds = (await m.client.job.findMany({ where: { propertyId }, select: { id: true } })).map((row: { id: string }) => row.id);
    await m.client.jobTask.deleteMany({ where: { jobId: { in: jobIds } } });
    await m.client.laundryTask.deleteMany({ where: { jobId: { in: jobIds } } });
    await m.client.auditLog.deleteMany({ where: { jobId: { in: jobIds } } });
    await m.client.notification.deleteMany({ where: { jobId: { in: jobIds } } });
    await m.client.job.deleteMany({ where: { propertyId } });
    await m.client.reservation.deleteMany({ where: { propertyId } });
    await m.client.icalSyncRun.deleteMany({ where: { propertyId } });
    await m.client.integration.deleteMany({ where: { propertyId } });
    await m.client.property.deleteMany({ where: { id: propertyId } });
    await m.client.client.deleteMany({ where: { id: clientId } });
    await m.client.auditLog.deleteMany({ where: { userId: officeId } });
    await m.client.appSetting.deleteMany({ where: { key: { notIn: m.settingKeys } } });
    await m.client.schedulingRuleVersion.deleteMany({ where: { id: { notIn: m.ruleVersionIds } } });
    await m.client.user.deleteMany({ where: { id: officeId } });
    await m.client.$disconnect();
  });

  const booking = (uid: string) => m.client.reservation.findFirst({ where: { propertyId, uid } });
  const jobFor = async (uid: string) => {
    const row = await booking(uid);
    return m.client.job.findFirst({ where: { reservationId: row!.id } });
  };

  it("writes the guest's name and the broadened DESCRIPTION fields at sync; blocked dates get no guest", async () => {
    m.feed = FEED;
    const first = await syncPropertyIcal(integrationId, { mode: "MANUAL", triggeredById: officeId });
    expect(first.summary.reservationsCreated).toBe(5);

    expect(await booking("hosp-1@fixture")).toMatchObject({
      guestName: "Priya Patel", reservationCode: "HMXYZ98765", guestPhone: "0412 345 678",
      guestEmail: "priya.patel@guest.airbnb.com", guestProfileUrl: "https://www.airbnb.com/users/show/123", adults: 2, children: 1,
    });
    // "Reserved" is not a name; the code comes from the reservation link; last 4 digits are not a phone.
    expect(await booking("airbnb-1@fixture")).toMatchObject({ guestName: null, reservationCode: "HMABCD1234", guestPhone: null });
    expect(await booking("bcom-1@fixture")).toMatchObject({ guestName: null, reservationCode: null });
    expect(await booking("block-1@fixture")).toMatchObject({ guestName: null });
    expect(await booking("hosp-2@fixture")).toMatchObject({ guestName: "Tom Nguyen", reservationCode: "HMTOM12345", guestPhone: "+44 7700 900123", guestEmail: null });

    // The same feed again changes nothing.
    const second = await syncPropertyIcal(integrationId, { mode: "MANUAL", triggeredById: officeId });
    expect(second.summary).toMatchObject({ reservationsCreated: 0, reservationsUpdated: 0, reservationsUnchanged: 5 });
  });

  it("copies the synced guest onto an item logged against the job; a blocked date copies nothing", async () => {
    const job = await jobFor("hosp-1@fixture");
    const item = await createLostFoundItem({ actorId: officeId, propertyId, jobId: job!.id, itemName: "Phone charger", location: null, notes: null, photos: [], loggedBy: "OFFICE" });
    expect(item).toMatchObject({ guestName: "Priya Patel", guestContact: "0412 345 678", guestEmail: "priya.patel@guest.airbnb.com", guestSource: "BOOKING" });
    const imported = await m.client.lostFoundEvent.findFirst({ where: { itemId: item.id, action: "GUEST_IMPORTED" } });
    expect(imported.note).toBe("Guest details added from booking HMXYZ98765.");

    const blockedJob = await jobFor("block-1@fixture");
    if (blockedJob) {
      const blockedItem = await createLostFoundItem({ actorId: officeId, propertyId, jobId: blockedJob.id, itemName: "Umbrella", location: null, notes: null, photos: [], loggedBy: "OFFICE" });
      expect(blockedItem).toMatchObject({ guestName: null, guestSource: null, reservationId: null });
      expect(await m.client.lostFoundEvent.count({ where: { itemId: blockedItem.id, action: "GUEST_IMPORTED" } })).toBe(0);
    }
  });

  it("the picker excludes blocked dates, orders by closeness to the job, and keeps the current booking marked", async () => {
    const job = await jobFor("airbnb-1@fixture");
    const item = await createLostFoundItem({ actorId: officeId, propertyId, jobId: job!.id, itemName: "Sunglasses", location: null, notes: null, photos: [], loggedBy: "OFFICE" });
    const picker = await listPickerBookings(item);
    const codes = picker.bookings.map((row) => row.reservationCode ?? row.guestName ?? "?");
    expect(codes[0]).toBe("HMABCD1234");
    expect(codes).not.toContain(null);
    const blocked = [await booking("bcom-1@fixture"), await booking("block-1@fixture")].map((row) => row!.id);
    expect(picker.bookings.some((row) => blocked.includes(row.id))).toBe(false);
    expect(picker.currentId).toBe(item.reservationId);
    expect(picker.bookings.some((row) => row.id === item.reservationId)).toBe(true);
    // Choosing a blocked date is refused.
    await expect(applyLostFoundChange(item.id, officeId, { details: { reservationId: blocked[1] } })).rejects.toBeInstanceOf(LostFoundRuleError);
  });

  it("suggests the one booking that checked out that day for an item with no job; never between two", async () => {
    const hosp = await booking("hosp-1@fixture");
    const loggedAt = new Date(`${hosp!.endDate.toISOString().slice(0, 10)}T02:00:00.000Z`); // 1 pm Sydney that day
    const item = await createLostFoundItem({ actorId: officeId, propertyId, jobId: null, itemName: "Hat", location: null, notes: null, photos: [], loggedBy: "OFFICE" });
    const logged = await m.client.lostFoundItem.update({ where: { id: item.id }, data: { createdAt: loggedAt } });
    expect(logged.guestName).toBeNull();
    const suggestion = await checkoutDaySuggestion(logged, "Australia/Sydney");
    expect(suggestion).toMatchObject({ id: hosp!.id, guestName: "Priya Patel" });
    // Nothing was copied by suggesting.
    expect((await m.client.lostFoundItem.findUnique({ where: { id: item.id } })).guestName).toBeNull();

    const second = await m.client.reservation.create({ data: { propertyId, uid: "manual-second@fixture", startDate: hosp!.startDate, endDate: hosp!.endDate, summary: "Another Guest" } });
    expect(await checkoutDaySuggestion(logged, "Australia/Sydney")).toBeNull();
    await m.client.reservation.delete({ where: { id: second.id } });
  });

  it("offers the guest's own return-page details and saves them as entered by the office only when chosen", async () => {
    const item = await createLostFoundItem({ actorId: officeId, propertyId, jobId: null, itemName: "Necklace", location: null, notes: null, photos: [], loggedBy: "OFFICE" });
    const request = await m.client.lostFoundReturnRequest.create({ data: { itemId: item.id, submissionKey: randomUUID(), method: "POST", contactName: "Ana Ruiz", contactEmail: "ana@example.invalid", contactPhone: "0298765432" } });
    expect(await latestGuestSubmission(item.id)).toMatchObject({ requestId: request.id, name: "Ana Ruiz", email: "ana@example.invalid", phone: "0298765432" });
    expect((await m.client.lostFoundItem.findUnique({ where: { id: item.id } })).guestName).toBeNull();
    const updated = await applyGuestSubmission(item.id, officeId, request.id);
    expect(updated).toMatchObject({ guestName: "Ana Ruiz", guestEmail: "ana@example.invalid", guestContact: "0298765432", guestSource: "MANUAL" });
    const entry = await m.client.lostFoundEvent.findFirst({ where: { itemId: item.id, userId: officeId }, orderBy: { createdAt: "desc" } });
    expect(entry.meta).toMatchObject({ source: "RETURN_REQUEST", returnRequestId: request.id });
  });

  it("fills a stored booking's missing name quietly on the next sync (no feed change counted) and never replaces a name", async () => {
    const hosp = await booking("hosp-1@fixture");
    await m.client.reservation.update({ where: { id: hosp!.id }, data: { guestName: null } });
    const run = await syncPropertyIcal(integrationId, { mode: "MANUAL", triggeredById: officeId });
    expect(run.summary.reservationsUpdated).toBe(0);
    expect((await booking("hosp-1@fixture"))!.guestName).toBe("Priya Patel");
    // A feed that stops naming the guest ("Reserved") keeps the stored name; a blocked date clears it.
    m.feed = FEED.replace("SUMMARY:Priya Patel", "SUMMARY:Reserved");
    await syncPropertyIcal(integrationId, { mode: "MANUAL", triggeredById: officeId });
    expect((await booking("hosp-1@fixture"))!.guestName).toBe("Priya Patel");
    m.feed = FEED;
  });

  it("the backfill derives the same name from a stored SUMMARY and refuses placeholders", () => {
    expect(backfillName({ id: "r", summary: "Priya Patel", reservationCode: null, guestPhone: null, guestEmail: null })).toBe("Priya Patel");
    expect(backfillName({ id: "r", summary: "Reserved", reservationCode: "HM1", guestPhone: null, guestEmail: null })).toBeNull();
    expect(backfillName({ id: "r", summary: "Airbnb (Not available)", reservationCode: null, guestPhone: null, guestEmail: null })).toBeNull();
  });
});

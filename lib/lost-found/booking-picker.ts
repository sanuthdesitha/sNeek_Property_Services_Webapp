/**
 * Lost and found: which bookings the office may take a guest from (2026-12-03).
 *
 * - The picker lists the property's bookings that ended between 21 days before
 *   and 3 days after the target date — the job's date when the item has a job,
 *   else the date the item was logged — ordered IN THE DATABASE by how close
 *   the checkout is to that date, the limit applied after ordering. Blocked
 *   dates and unavailable holds (lib/ical/guest-details isBlockedBooking) are
 *   never offered. The item's current booking is always listed and marked.
 * - A no-job item gets ONE suggestion only when exactly one real booking at its
 *   property checked out on the day it was logged (organisation timezone,
 *   date-only). Zero or several: nothing — never a guess between two.
 * - The guest's own details from their return page are offered, never copied.
 */
import { Prisma, type LostFoundItem } from "@prisma/client";
import { formatInTimeZone } from "date-fns-tz";
import { db } from "@/lib/db";
import { isBlockedBooking } from "@/lib/ical/guest-details";
import { bookingSummary, type BookingRecord, type BookingSummary } from "./guest";

export const PICKER_BEFORE_DAYS = 21;
export const PICKER_AFTER_DAYS = 3;
export const PICKER_LIMIT = 40;
/** Rows read before blocked ones are dropped, so the limit still fills. */
const PICKER_READ = 120;
const DAY_MS = 86_400_000;

export const PICKER_BOOKING_SELECT = {
  id: true, summary: true, guestName: true, guestPhone: true, guestEmail: true, reservationCode: true, source: true,
  startDate: true, endDate: true, adults: true, children: true, infants: true,
} as const;

type PickerRow = BookingRecord & { summary: string | null };

type PickerItem = Pick<LostFoundItem, "id" | "propertyId" | "jobId" | "createdAt" | "reservationId" | "guestSource">;

/** The date the picker is ordered around: the job's date, else when the item was logged. */
export async function pickerTargetDate(item: PickerItem): Promise<Date> {
  if (item.jobId) {
    const job = await db.job.findUnique({ where: { id: item.jobId }, select: { scheduledDate: true } });
    if (job?.scheduledDate) return job.scheduledDate;
  }
  return item.createdAt;
}

/** Ids of the property's bookings in the window, nearest checkout first (database order). */
async function nearestBookingIds(propertyId: string, target: Date): Promise<string[]> {
  const from = new Date(target.getTime() - PICKER_BEFORE_DAYS * DAY_MS);
  const to = new Date(target.getTime() + PICKER_AFTER_DAYS * DAY_MS);
  const rows = await db.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT "id" FROM "Reservation"
    WHERE "propertyId" = ${propertyId} AND "endDate" >= ${from} AND "endDate" <= ${to}
    ORDER BY ABS(EXTRACT(EPOCH FROM ("endDate" - ${target}::timestamp))) ASC, "endDate" DESC, "id" ASC
    LIMIT ${PICKER_READ}
  `);
  return rows.map((row) => row.id);
}

export type PickerResult = { bookings: BookingSummary[]; currentId: string | null };

export async function listPickerBookings(item: PickerItem): Promise<PickerResult> {
  if (!item.propertyId) return { bookings: [], currentId: item.reservationId };
  const target = await pickerTargetDate(item);
  const ids = await nearestBookingIds(item.propertyId, target);
  const rows = ids.length
    ? ((await db.reservation.findMany({ where: { id: { in: ids } }, select: PICKER_BOOKING_SELECT })) as PickerRow[])
    : [];
  const byId = new Map(rows.map((row) => [row.id, row]));
  const ordered = ids.map((id) => byId.get(id)).filter((row): row is PickerRow => Boolean(row) && !isBlockedBooking(row!));
  const limited = ordered.slice(0, PICKER_LIMIT);
  // The item's current booking stays listed and marked, even outside the window.
  if (item.reservationId && !limited.some((row) => row.id === item.reservationId)) {
    const current = (await db.reservation.findUnique({ where: { id: item.reservationId }, select: PICKER_BOOKING_SELECT })) as PickerRow | null;
    if (current && !isBlockedBooking(current)) limited.unshift(current);
  }
  return { bookings: limited.map(bookingSummary), currentId: item.reservationId };
}

/** Calendar day (yyyy-MM-dd) a stored checkout falls on: stored as UTC midnight of that date. */
export function checkoutDayKey(endDate: Date): string {
  return endDate.toISOString().slice(0, 10);
}

/**
 * The one booking to suggest for an item with no job: exactly one real booking
 * at its property checked out on the day the item was logged (organisation
 * timezone). Only while the item has no guest yet.
 */
export async function checkoutDaySuggestion(item: PickerItem, timeZone: string): Promise<BookingSummary | null> {
  if (item.jobId || !item.propertyId || item.reservationId || item.guestSource) return null;
  const dayKey = formatInTimeZone(item.createdAt, timeZone, "yyyy-MM-dd");
  const day = new Date(`${dayKey}T00:00:00.000Z`);
  const rows = (await db.reservation.findMany({
    where: { propertyId: item.propertyId, endDate: { gte: day, lt: new Date(day.getTime() + DAY_MS) } },
    select: PICKER_BOOKING_SELECT,
    take: 5,
  })) as PickerRow[];
  const real = rows.filter((row) => checkoutDayKey(row.endDate) === dayKey && !isBlockedBooking(row));
  return real.length === 1 ? bookingSummary(real[0]) : null;
}

export type GuestSubmission = {
  requestId: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  submittedAt: string;
};

function clean(value: string | null | undefined): string | null {
  const text = value?.trim();
  return text ? text : null;
}

/** The latest details the guest typed on their return page (any status), or null. */
export async function latestGuestSubmission(itemId: string): Promise<GuestSubmission | null> {
  const request = await db.lostFoundReturnRequest.findFirst({
    where: { itemId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, contactName: true, contactEmail: true, contactPhone: true, createdAt: true },
  });
  if (!request) return null;
  const submission = { name: clean(request.contactName), email: clean(request.contactEmail), phone: clean(request.contactPhone) };
  if (!submission.name && !submission.email && !submission.phone) return null;
  return { requestId: request.id, ...submission, submittedAt: request.createdAt.toISOString() };
}

/** Whether the guest's submission says anything the item does not already hold. */
export function submissionDiffers(
  submission: GuestSubmission,
  item: Pick<LostFoundItem, "guestName" | "guestContact" | "guestEmail">,
): boolean {
  const same = (a: string | null, b: string | null) => (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();
  return !(same(submission.name, item.guestName) && same(submission.email, item.guestEmail) && same(submission.phone, item.guestContact));
}

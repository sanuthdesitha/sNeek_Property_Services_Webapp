/**
 * ONE-OFF, IDEMPOTENT BACKFILL — "lost and found does not take any guest
 * details" (owner report, 2026-12-03).
 *
 * Bug being repaired
 * ------------------
 * The iCal sync never wrote `Reservation.guestName`. Lost and found, the job
 * page's departing guest and the property "coming up" list read that column,
 * so every booking showed no guest name. The sync now derives the name from
 * the feed (lib/ical/guest-details.ts) and fills it on its next run; this
 * script fills the rows already stored, from their stored SUMMARY, with the
 * SAME function, so the office does not wait for the next sync.
 *
 * What it does
 * ------------
 * Reservations (always):
 *   - only rows whose guestName is empty; a name already there is never
 *     replaced;
 *   - blocked dates and unavailable holds (isBlockedBooking) get no name;
 *   - otherwise guestName = deriveGuestName({ summary }). The DESCRIPTION is
 *     not stored, so a name that only appears in a DESCRIPTION line arrives
 *     with the next sync instead. Placeholders ("Reserved", "Not available",
 *     channel names) stay empty: unknown stays unknown.
 * Lost and found items (only with --items):
 *   - only items whose guest came from a booking (guestSource BOOKING), whose
 *     guest name is empty, and whose linked booking is not blocked and now has
 *     a name: that name is copied, with a system timeline entry. Items with
 *     office-entered guests (guestSource MANUAL) and items with no booking are
 *     never touched. Phone and email are not changed.
 *
 * Nothing is sent to anyone. No schema change.
 *
 * Usage (dry run is the DEFAULT — nothing is written without --apply). The
 * scripts tsconfig is required: it stubs `server-only`, which lib/db imports.
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/backfill/backfill-reservation-guest-names.ts
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/backfill/backfill-reservation-guest-names.ts --items
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/backfill/backfill-reservation-guest-names.ts --apply [--items]
 *
 * Production: run the dry run first and read the samples, then --apply, ideally
 * before the next automatic sync (a sync after this finds the names equal and
 * changes nothing). Safe to re-run: a second run reports zero work.
 */
import { db } from "../../lib/db";
import { deriveGuestName, isBlockedBooking } from "../../lib/ical/guest-details";

const APPLY = process.argv.includes("--apply");
const ITEMS = process.argv.includes("--items");
const BATCH = 500;
const SAMPLE = 15;

type ReservationRow = { id: string; summary: string | null; reservationCode: string | null; guestPhone: string | null; guestEmail: string | null };

export type ReservationFill = { id: string; summary: string | null; guestName: string };

/** The name to write on a stored booking with no name, or null to leave it empty. */
export function backfillName(row: ReservationRow): string | null {
  if (isBlockedBooking(row)) return null;
  return deriveGuestName({ summary: row.summary });
}

async function backfillReservations() {
  let cursor: string | undefined;
  let scanned = 0;
  let blocked = 0;
  let unknown = 0;
  const fills: ReservationFill[] = [];
  for (;;) {
    const rows = await db.reservation.findMany({
      where: { OR: [{ guestName: null }, { guestName: "" }] },
      select: { id: true, summary: true, reservationCode: true, guestPhone: true, guestEmail: true },
      orderBy: { id: "asc" },
      take: BATCH,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (rows.length === 0) break;
    for (const row of rows) {
      scanned += 1;
      if (isBlockedBooking(row)) { blocked += 1; continue; }
      const guestName = backfillName(row);
      if (!guestName) { unknown += 1; continue; }
      fills.push({ id: row.id, summary: row.summary, guestName });
    }
    cursor = rows[rows.length - 1].id;
  }
  console.log(`Reservations without a guest name: ${scanned}. Name found in SUMMARY: ${fills.length}. Blocked dates: ${blocked}. No name in SUMMARY (left empty): ${unknown}.`);
  for (const fill of fills.slice(0, SAMPLE)) console.log(`  ${fill.id}: ${JSON.stringify(fill.summary)} -> ${JSON.stringify(fill.guestName)}`);
  if (APPLY) {
    let written = 0;
    for (const fill of fills) {
      // Re-checked in the write: a sync that named the booking meanwhile wins.
      const result = await db.reservation.updateMany({ where: { id: fill.id, OR: [{ guestName: null }, { guestName: "" }] }, data: { guestName: fill.guestName } });
      written += result.count;
    }
    console.log(`Reservations updated: ${written}.`);
  }
}

async function backfillItems() {
  const items = await db.lostFoundItem.findMany({
    where: { guestSource: "BOOKING", reservationId: { not: null }, OR: [{ guestName: null }, { guestName: "" }] },
    select: { id: true, reservationId: true, reservation: { select: { id: true, summary: true, guestName: true, reservationCode: true, guestPhone: true, guestEmail: true } } },
  });
  const fills = items.flatMap((item) => {
    const booking = item.reservation;
    if (!booking || isBlockedBooking(booking)) return [];
    const name = booking.guestName?.trim() || backfillName(booking);
    return name ? [{ id: item.id, reservationId: booking.id, code: booking.reservationCode?.trim() || null, guestName: name }] : [];
  });
  console.log(`Lost and found items from a booking with no guest name: ${items.length}. Name available from the booking: ${fills.length}.`);
  for (const fill of fills.slice(0, SAMPLE)) console.log(`  item ${fill.id} <- ${JSON.stringify(fill.guestName)} (booking ${fill.reservationId})`);
  if (!APPLY) return;
  let written = 0;
  for (const fill of fills) {
    await db.$transaction(async (tx) => {
      const result = await tx.lostFoundItem.updateMany({
        where: { id: fill.id, guestSource: "BOOKING", reservationId: fill.reservationId, OR: [{ guestName: null }, { guestName: "" }] },
        data: { guestName: fill.guestName },
      });
      if (result.count === 0) return;
      written += 1;
      await tx.lostFoundEvent.create({
        data: {
          itemId: fill.id,
          userId: null,
          action: "GUEST_IMPORTED",
          note: `Guest name added from booking${fill.code ? ` ${fill.code}` : ""} (the booking's name was missing until 2026-12-03).`,
          meta: { reservationId: fill.reservationId, reservationCode: fill.code, copied: ["guestName"], backfill: "2026-12-03" },
        },
      });
    });
  }
  console.log(`Items updated: ${written}.`);
}

async function main() {
  console.log(APPLY ? "APPLY: writing changes." : "DRY RUN: nothing is written (pass --apply to write).");
  await backfillReservations();
  if (ITEMS) await backfillItems();
  else console.log("Lost and found items: not checked (pass --items).");
}

if (require.main === module) {
  main()
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    })
    .finally(() => db.$disconnect());
}

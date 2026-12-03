import { NextRequest, NextResponse } from "next/server";
import { Role } from "@prisma/client";
import { requireRole } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { listPickerBookings } from "@/lib/lost-found/booking-picker";

/**
 * GET — "Pick another booking at this property": the property's real bookings
 * (blocked dates excluded) that ended between 21 days before and 3 days after
 * the job's date (or, with no job, the day the item was logged), nearest
 * checkout first — ordered and limited in the database (lib/lost-found/
 * booking-picker.ts). The item's current booking is listed and marked.
 */
export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  try {
    await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    const item = await db.lostFoundItem.findUnique({
      where: { id: params.id },
      select: { id: true, propertyId: true, jobId: true, createdAt: true, reservationId: true, guestSource: true },
    });
    if (!item) return NextResponse.json({ error: "Item not found." }, { status: 404 });
    return NextResponse.json(await listPickerBookings(item), { headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not load bookings.";
    const status = message === "UNAUTHORIZED" ? 401 : message === "FORBIDDEN" ? 403 : 400;
    return NextResponse.json({ error: message }, { status });
  }
}

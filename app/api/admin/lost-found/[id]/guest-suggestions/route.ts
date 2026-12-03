import { NextRequest, NextResponse } from "next/server";
import { Role } from "@prisma/client";
import { z, ZodError } from "zod";
import { requireRole } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { getAppSettings } from "@/lib/settings";
import { checkoutDaySuggestion, latestGuestSubmission, submissionDiffers } from "@/lib/lost-found/booking-picker";
import { applyGuestSubmission } from "@/lib/lost-found/mutations";
import { LostFoundRuleError } from "@/lib/lost-found/mutations";
import { hydrateItemWithEvents } from "@/lib/lost-found/service";

/**
 * Suggestions for the item's guest card (2026-12-03). Nothing here changes an
 * item on its own and nothing is sent to anyone.
 *
 * GET — `booking`: for an item with no job and no guest, the one real booking
 * that checked out at its property on the day it was logged (organisation
 * timezone), or null when there are none or several; `guestSubmission`: the
 * details the guest typed on their return page, when they differ from the
 * item's. ADMIN / OPS_MANAGER (live guard, lost-and-found pack).
 *
 * POST { requestId } — "Use these details": saves the guest's submitted name,
 * email and phone on the item as entered by the office (MANUAL), with a
 * timeline entry by the person who clicked. Refused while testing as someone.
 */
const headers = { "Cache-Control": "private, no-store", Vary: "Cookie" };

function failure(error: unknown) {
  if (error instanceof ZodError) return NextResponse.json({ error: error.issues[0]?.message ?? "Invalid request." }, { status: 400, headers });
  if (error instanceof LostFoundRuleError) return NextResponse.json({ error: error.message }, { status: 409, headers });
  const message = error instanceof Error ? error.message : "";
  const status = message === "UNAUTHORIZED" ? 401 : message === "FORBIDDEN" ? 403 : message === "NOT_FOUND" ? 404 : 500;
  return NextResponse.json({ error: status === 500 ? "Could not load the guest suggestions." : message }, { status, headers });
}

export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  try {
    await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    const item = await db.lostFoundItem.findUnique({ where: { id: params.id } });
    if (!item) throw new Error("NOT_FOUND");
    const settings = await getAppSettings();
    const [booking, submission] = await Promise.all([
      checkoutDaySuggestion(item, settings.timezone || "Australia/Sydney"),
      latestGuestSubmission(item.id),
    ]);
    return NextResponse.json({ booking, guestSubmission: submission && submissionDiffers(submission, item) ? submission : null }, { headers });
  } catch (error) {
    return failure(error);
  }
}

const postSchema = z.object({ requestId: z.string().trim().min(1).max(64) }).strict();

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const session = await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    if (session.impersonation) {
      return NextResponse.json({ error: "Stop testing as someone else before changing guest details." }, { status: 403, headers });
    }
    const body = postSchema.parse(await req.json().catch(() => ({})));
    const updated = await applyGuestSubmission(params.id, session.user.id, body.requestId);
    const events = await db.lostFoundEvent.findMany({ where: { itemId: updated.id }, orderBy: { createdAt: "asc" } });
    return NextResponse.json(await hydrateItemWithEvents(updated, events), { headers });
  } catch (error) {
    return failure(error);
  }
}

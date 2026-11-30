/**
 * Settings › Cleaners & quality › Cleaning focus (pilot "Cleaning focus",
 * 2026-11-30).
 *
 * GET  the focus periods (current, upcoming, and ended in the last 90 days)
 *      with their jobs by outcome, the properties to choose from and the pilot.
 * POST add a focus period.
 *
 * ADMIN, or OPS_MANAGER on the live session: requireRole re-reads the
 * operations policy for this path, so an operations manager needs the Quality
 * settings pack (read to view, manage to add or change). ADMIN has full
 * rights whatever the packs. Writes are refused while testing as someone, so
 * the audit names the actual actor. Works whatever the pilot state; cleaners
 * see a focus only while the pilot is on for them or the property.
 */
import { NextRequest, NextResponse } from "next/server";
import { Role } from "@prisma/client";
import { requireRole } from "@/lib/auth/session";
import { getOpsAccess } from "@/lib/rbac/ops-access";
import { createFocusPeriod, listFocusPeriods } from "@/lib/cleaning-focus/service";
import { focusErrorResponse, privateHeaders, refuse } from "@/lib/cleaning-focus/http";

export const dynamic = "force-dynamic";

/** Whether this viewer may add and change focus periods (the screen hides the controls otherwise). */
async function canManage(session: Awaited<ReturnType<typeof requireRole>>): Promise<boolean> {
  if (session.impersonation) return false;
  if (session.user.role === Role.ADMIN) return true;
  const levels = await getOpsAccess(session.user);
  return levels?.["quality-settings"] === "manage";
}

export async function GET() {
  try {
    const session = await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    const [view, manage] = await Promise.all([listFocusPeriods(), canManage(session)]);
    return NextResponse.json({ ...view, canManage: manage }, { headers: privateHeaders });
  } catch (error) {
    return focusErrorResponse(error, "Could not load the focus periods.");
  }
}

export async function POST(req: NextRequest) {
  try {
    const session = await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    if (session.impersonation) return refuse(403, "Stop testing as another person before you add a focus.", "IMPERSONATION_NOT_ALLOWED");
    const role = session.user.role === Role.ADMIN ? Role.ADMIN : Role.OPS_MANAGER;
    const created = await createFocusPeriod({ id: session.user.id, role }, await req.json());
    return NextResponse.json(created, { status: 201, headers: privateHeaders });
  } catch (error) {
    return focusErrorResponse(error, "Could not save the focus. Nothing was changed.");
  }
}

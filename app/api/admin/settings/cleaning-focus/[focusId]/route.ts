/**
 * GET   /api/admin/settings/cleaning-focus/[focusId] — the jobs of one focus
 *       period with their proof (with proof, not possible, missing, not
 *       finished yet).
 * PATCH { action: "edit", expectedUpdatedAt, focus } or { action: "end",
 *       expectedUpdatedAt } — a focus changed meanwhile is refused (409);
 *       ending keeps the row and its proof.
 *
 * Same guard as the list: ADMIN, or OPS_MANAGER with the Quality settings pack
 * (read to view, manage to change), checked live by requireRole; changes are
 * refused while testing as someone and audited with the actual actor.
 */
import { NextRequest, NextResponse } from "next/server";
import { Role } from "@prisma/client";
import { requireRole } from "@/lib/auth/session";
import { listFocusJobs, patchFocusPeriod } from "@/lib/cleaning-focus/service";
import { focusErrorResponse, privateHeaders, refuse } from "@/lib/cleaning-focus/http";

export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, { params }: { params: { focusId: string } }) {
  try {
    await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    return NextResponse.json(await listFocusJobs(params.focusId), { headers: privateHeaders });
  } catch (error) {
    return focusErrorResponse(error, "Could not load the jobs of this focus.");
  }
}

export async function PATCH(req: NextRequest, { params }: { params: { focusId: string } }) {
  try {
    const session = await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    if (session.impersonation) return refuse(403, "Stop testing as another person before you change a focus.", "IMPERSONATION_NOT_ALLOWED");
    const role = session.user.role === Role.ADMIN ? Role.ADMIN : Role.OPS_MANAGER;
    const result = await patchFocusPeriod({ id: session.user.id, role }, params.focusId, await req.json());
    return NextResponse.json(result, { headers: privateHeaders });
  } catch (error) {
    return focusErrorResponse(error, "Could not save the change. Nothing was changed.");
  }
}

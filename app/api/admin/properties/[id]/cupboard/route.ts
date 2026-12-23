/**
 * A property's cupboard (build brief feature 1): GET its cupboard type, the
 * drawing and the types to choose from; PUT the type and where each stocked
 * item sits. Office staff on the live session; both need the Cupboard view
 * pilot for this person or property. Counts are changed only through the
 * existing stock routes.
 */
import { NextRequest, NextResponse } from "next/server";
import { Role } from "@prisma/client";
import { requireRole } from "@/lib/auth/session";
import { isPilotOn } from "@/lib/pilots/state";
import { propertyCupboardInput } from "@/lib/inventory/cupboard";
import { CupboardError, cupboardTypeChoices, loadPropertyCupboard, savePropertyCupboard } from "@/lib/inventory/cupboard-service";
import { CUPBOARD_PILOT, cupboardFailure, privateHeaders, requireCupboardPilot } from "@/lib/inventory/cupboard-routes";

export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const session = await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    if (!(await isPilotOn(CUPBOARD_PILOT, { userId: session.user.id, propertyId: params.id }))) {
      return NextResponse.json({ pilotOn: false }, { headers: privateHeaders });
    }
    const cupboard = await loadPropertyCupboard(params.id);
    if (!cupboard) throw new CupboardError(404, "That property no longer exists.", "NOT_FOUND");
    const types = await cupboardTypeChoices(cupboard.cupboardTypeId);
    return NextResponse.json({ pilotOn: true, cupboard, types }, { headers: privateHeaders });
  } catch (err) {
    return cupboardFailure(err, "Could not load the cupboard.");
  }
}

export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const session = await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    await requireCupboardPilot(session.user.id, params.id);
    const input = propertyCupboardInput.parse(await req.json().catch(() => null));
    const cupboard = await savePropertyCupboard({ id: session.user.id, role: session.user.role as Role }, params.id, input);
    const types = await cupboardTypeChoices(cupboard.cupboardTypeId);
    return NextResponse.json({ pilotOn: true, cupboard, types }, { headers: privateHeaders });
  } catch (err) {
    return cupboardFailure(err, "The cupboard was not saved.");
  }
}

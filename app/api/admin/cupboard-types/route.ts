/**
 * Settings › Cupboard types (build brief feature 1, 2026-12-20). GET every
 * type; POST a new one. Office staff (ADMIN, or OPS_MANAGER with Inventory &
 * stock) on the live session; creating needs the Cupboard view pilot.
 */
import { NextRequest, NextResponse } from "next/server";
import { Role } from "@prisma/client";
import { requireRole } from "@/lib/auth/session";
import { isPilotOn } from "@/lib/pilots/state";
import { cupboardTypeInput } from "@/lib/inventory/cupboard";
import { createCupboardType, listCupboardTypes } from "@/lib/inventory/cupboard-service";
import { CUPBOARD_PILOT, cupboardFailure, privateHeaders, requireCupboardPilot } from "@/lib/inventory/cupboard-routes";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const session = await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    const [types, pilotOn] = await Promise.all([listCupboardTypes(), isPilotOn(CUPBOARD_PILOT, { userId: session.user.id })]);
    return NextResponse.json({ types, pilotOn }, { headers: privateHeaders });
  } catch (err) {
    return cupboardFailure(err, "Could not load cupboard types.");
  }
}

export async function POST(req: NextRequest) {
  try {
    const session = await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    await requireCupboardPilot(session.user.id);
    const input = cupboardTypeInput.parse(await req.json().catch(() => null));
    const type = await createCupboardType({ id: session.user.id, role: session.user.role as Role }, input);
    return NextResponse.json({ type }, { status: 201, headers: privateHeaders });
  } catch (err) {
    return cupboardFailure(err, "The cupboard type was not saved.");
  }
}

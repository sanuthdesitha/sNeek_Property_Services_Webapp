/**
 * One cupboard type (build brief feature 1): PATCH its name, size and levels
 * (with the time it was read, refused if someone else changed it since), or
 * `{ isActive }` to archive or bring it back. Needs the Cupboard view pilot.
 */
import { NextRequest, NextResponse } from "next/server";
import { Role } from "@prisma/client";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { cupboardTypeInput } from "@/lib/inventory/cupboard";
import { setCupboardTypeActive, updateCupboardType } from "@/lib/inventory/cupboard-service";
import { cupboardFailure, privateHeaders, requireCupboardPilot } from "@/lib/inventory/cupboard-routes";

export const dynamic = "force-dynamic";

const activeInput = z.object({ isActive: z.boolean() }).strict();
const editInput = z.object({ expectedUpdatedAt: z.string().min(1).max(40), type: cupboardTypeInput });

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const session = await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    await requireCupboardPilot(session.user.id);
    const actor = { id: session.user.id, role: session.user.role as Role };
    const body = await req.json().catch(() => null);
    const active = activeInput.safeParse(body);
    if (active.success) {
      const type = await setCupboardTypeActive(actor, params.id, active.data.isActive);
      return NextResponse.json({ type }, { headers: privateHeaders });
    }
    const edit = editInput.parse(body);
    const type = await updateCupboardType(actor, params.id, { ...edit.type, expectedUpdatedAt: edit.expectedUpdatedAt });
    return NextResponse.json({ type }, { headers: privateHeaders });
  } catch (err) {
    return cupboardFailure(err, "The cupboard type was not saved.");
  }
}

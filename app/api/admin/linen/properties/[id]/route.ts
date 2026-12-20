/**
 * Property › Laundry › Linen.
 *
 * GET   the property's method, beds with their standing, kits, write-offs
 *       and cleaner reports waiting. ADMIN, and OPS_MANAGER with Laundry
 *       at view or manage.
 * POST  one change ({ action: setMethod | saveBed | writeOff |
 *       dismissReport }). ADMIN, and OPS_MANAGER with Laundry at manage;
 *       refused while testing as another
 *       person and while the pilot is Off for this property.
 */
import { NextRequest } from "next/server";
import { Role } from "@prisma/client";
import { requireRole } from "@/lib/auth/session";
import { linenOfficeAccess } from "@/lib/linen/access";
import { linenFailure, linenJson } from "@/lib/linen/http";
import { applyPropertyAction, loadPropertyLinen, propertyAction } from "@/lib/linen/property";
import { isPilotOn } from "@/lib/pilots/state";

type Context = { params: { id: string } };

export async function GET(_req: NextRequest, { params }: Context) {
  try {
    const session = await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    const access = await linenOfficeAccess(session.user);
    if (!access.canRead) throw new Error("FORBIDDEN");
    if (!(await isPilotOn("linen-tracking", { userId: session.user.id, propertyId: params.id }))) return linenJson({ pilotOn: false });
    return linenJson({ pilotOn: true, canEdit: access.canChange && !session.impersonation, view: await loadPropertyLinen(params.id) });
  } catch (error) {
    return linenFailure(error, "Linen could not be loaded for this property.");
  }
}

export async function POST(req: NextRequest, { params }: Context) {
  try {
    const session = await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    if (session.impersonation) return linenJson({ error: "Stop testing as another person before you change linen." }, 403);
    if (!(await linenOfficeAccess(session.user)).canChange) return linenJson({ error: "Your account can view linen but not change it." }, 403);
    if (!(await isPilotOn("linen-tracking", { userId: session.user.id, propertyId: params.id }))) {
      return linenJson({ error: "Linen tracking is switched off for this property." }, 409);
    }
    await applyPropertyAction(session.user.id, params.id, propertyAction.parse(await req.json()));
    return linenJson({ view: await loadPropertyLinen(params.id) });
  } catch (error) {
    return linenFailure(error, "Could not save. Nothing was changed.");
  }
}

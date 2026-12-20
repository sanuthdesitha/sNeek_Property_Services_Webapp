/**
 * Settings › Laundry & locations › Linen.
 *
 * GET   kits, pieces with prices, the default method and clients set
 *       differently. ADMIN and OPS_MANAGER (view).
 * POST  one change ({ action: saveDefaults | savePiece | saveKit |
 *       setClientMethod }). ADMIN only, refused while testing as another
 *       person, and refused while the pilot is Off.
 */
import { NextRequest } from "next/server";
import { Role } from "@prisma/client";
import { requireRole } from "@/lib/auth/session";
import { applyCatalogAction, catalogAction, loadLinenCatalog } from "@/lib/linen/catalog";
import { linenOfficeAccess } from "@/lib/linen/access";
import { linenFailure, linenJson } from "@/lib/linen/http";
import { loadPilotState } from "@/lib/pilots/state";

async function pilotMode() {
  return (await loadPilotState()).pilots["linen-tracking"]?.mode ?? "OFF";
}

export async function GET() {
  try {
    const session = await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    if (!(await linenOfficeAccess(session.user)).canRead) throw new Error("FORBIDDEN");
    const mode = await pilotMode();
    return linenJson({
      pilotOn: mode !== "OFF",
      canEdit: session.user.role === Role.ADMIN && !session.impersonation && mode !== "OFF",
      catalog: await loadLinenCatalog(),
    });
  } catch (error) {
    return linenFailure(error, "Linen settings could not be loaded.");
  }
}

export async function POST(req: NextRequest) {
  try {
    const session = await requireRole([Role.ADMIN]);
    if (session.impersonation) return linenJson({ error: "Stop testing as another person before you change linen settings." }, 403);
    if ((await pilotMode()) === "OFF") return linenJson({ error: "Linen tracking is switched off in Pilot features." }, 409);
    await applyCatalogAction(session.user.id, catalogAction.parse(await req.json()));
    return linenJson({ catalog: await loadLinenCatalog() });
  } catch (error) {
    return linenFailure(error, "Could not save. Nothing was changed.");
  }
}

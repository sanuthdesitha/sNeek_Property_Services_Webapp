/**
 * Laundry › Linen tab: beds that are low before a coming clean, piece counts
 * that differ and are not answered, cleaner reports waiting, and losses and
 * cost per property. ADMIN and OPS_MANAGER; nothing while the pilot is Off.
 */
import { NextRequest } from "next/server";
import { Role } from "@prisma/client";
import { requireRole } from "@/lib/auth/session";
import { sydneyTodayUtcKey } from "@/lib/laundry/reminders";
import { linenFailure, linenJson } from "@/lib/linen/http";
import { OVERVIEW_PERIODS, loadLinenOverview } from "@/lib/linen/property";
import { loadPilotState } from "@/lib/pilots/state";

export async function GET(req: NextRequest) {
  try {
    await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    const mode = (await loadPilotState()).pilots["linen-tracking"]?.mode ?? "OFF";
    if (mode === "OFF") return linenJson({ pilotOn: false });
    const asked = Number(req.nextUrl.searchParams.get("days"));
    const days = (OVERVIEW_PERIODS as readonly number[]).includes(asked) ? asked : 90;
    return linenJson({ pilotOn: true, overview: await loadLinenOverview(days, sydneyTodayUtcKey()) });
  } catch (error) {
    return linenFailure(error, "Linen could not be loaded.");
  }
}

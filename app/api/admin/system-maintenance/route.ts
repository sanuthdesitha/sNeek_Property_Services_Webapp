/**
 * Settings › System › Maintenance mode (build brief feature 3, 2026-12-20).
 * GET the switch, its history and the work under way; PUT { enabled, message, expectedBackAt? }. ADMIN only, live
 * session and role on every call; an operations manager cannot change it.
 * The administrator's own requests pass the gate, so it can always be turned off.
 */
import { NextRequest, NextResponse } from "next/server";
import { Role } from "@prisma/client";
import { requireRole } from "@/lib/auth/session";
import {
  SystemMaintenanceError,
  loadSystemMaintenance,
  maintenanceActivity,
  maintenanceHistory,
  setSystemMaintenance,
  systemMaintenanceInput,
} from "@/lib/maintenance/system-maintenance";

export const dynamic = "force-dynamic";
const privateHeaders = { "Cache-Control": "private, no-store" };

function failure(err: unknown, fallback: string) {
  if (err instanceof SystemMaintenanceError) return NextResponse.json({ error: err.message, code: err.code }, { status: err.status, headers: privateHeaders });
  const message = err instanceof Error ? err.message : "";
  if (message === "UNAUTHORIZED") return NextResponse.json({ error: "Sign in again." }, { status: 401, headers: privateHeaders });
  if (message === "FORBIDDEN") return NextResponse.json({ error: "Only an administrator can change maintenance mode." }, { status: 403, headers: privateHeaders });
  return NextResponse.json({ error: fallback }, { status: 500, headers: privateHeaders });
}

export async function GET() {
  try {
    await requireRole([Role.ADMIN]);
    const [state, history, activity] = await Promise.all([loadSystemMaintenance(), maintenanceHistory(), maintenanceActivity()]);
    return NextResponse.json({ state, history, activity }, { headers: privateHeaders });
  } catch (err) {
    return failure(err, "Could not load maintenance mode.");
  }
}

export async function PUT(req: NextRequest) {
  try {
    const session = await requireRole([Role.ADMIN]);
    if (session.impersonation) {
      return NextResponse.json(
        { error: "Stop testing as another person before you change maintenance mode.", code: "IMPERSONATION_NOT_ALLOWED" },
        { status: 403, headers: privateHeaders },
      );
    }
    const parsed = systemMaintenanceInput.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Check the message.", code: "INVALID_INPUT" }, { status: 400, headers: privateHeaders });
    const state = await setSystemMaintenance({ id: session.user.id, role: session.user.role as Role }, parsed.data);
    const [history, activity] = await Promise.all([maintenanceHistory(), maintenanceActivity()]);
    return NextResponse.json({ state, history, activity }, { headers: privateHeaders });
  } catch (err) {
    return failure(err, "Maintenance mode was not changed.");
  }
}

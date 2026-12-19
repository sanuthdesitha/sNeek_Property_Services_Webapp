import { NextRequest, NextResponse } from "next/server";
import { Role } from "@prisma/client";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { sanitizeFeatures } from "@/lib/checklists/features";
import { loadSurveyLiveChecklist, saveSurveyLiveChecklist, SurveyChecklistError } from "@/lib/onboarding/approval/live-checklist-service";

export const dynamic = "force-dynamic";

function authStatus(err: unknown): number | null {
  const message = err instanceof Error ? err.message : "";
  return message === "UNAUTHORIZED" ? 401 : message === "FORBIDDEN" ? 403 : null;
}

/** "a,b" → { a: true, b: true, every other amenity: false }; absent → null (use saved). */
function draftFeatures(raw: string | null): Record<string, boolean> | null {
  if (raw === null) return null;
  const on = new Set(raw.split(",").map((key) => key.trim()).filter(Boolean));
  return sanitizeFeatures(Object.fromEntries(Array.from(on).map((key) => [key, true])));
}

/**
 * GET ?jobType=&features= — Onboarding › Checklist: the checklist this property
 * will get for a ticked job type, built live from the standard form, amenities
 * and special requests. `features` previews unsaved amenity choices.
 */
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    const search = req.nextUrl.searchParams;
    const view = await loadSurveyLiveChecklist(params.id, search.get("jobType"), draftFeatures(search.get("features")));
    if (!view) return NextResponse.json({ error: "This onboarding no longer exists." }, { status: 404 });
    return NextResponse.json(view, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    const status = authStatus(err);
    return NextResponse.json({ error: status ? (err as Error).message : "Could not build the checklist." }, { status: status ?? 500 });
  }
}

const saveSchema = z.object({
  revision: z.number().int().min(0),
  hiddenFieldIds: z.record(z.array(z.string().max(200)).max(500)),
  features: z.record(z.boolean()),
});

/** PUT — save items not done here and amenity choices. 409 when someone saved first. */
export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const session = await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    const parsed = saveSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Check the checklist choices and try again." }, { status: 400 });
    const saved = await saveSurveyLiveChecklist(params.id, parsed.data, session.user.id);
    return NextResponse.json(saved);
  } catch (err) {
    if (err instanceof SurveyChecklistError) return NextResponse.json({ error: err.message, ...(err.status === 409 ? { code: "STALE" } : {}) }, { status: err.status });
    const status = authStatus(err);
    if (status) return NextResponse.json({ error: (err as Error).message }, { status });
    return NextResponse.json({ error: "Could not save the checklist." }, { status: 500 });
  }
}

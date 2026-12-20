/**
 * Property › Forms › Checklist suggestions (step 5, 2026-12-20).
 *
 * GET  ?jobType=  records any new rule-based proposals for that job type, then
 *                 lists the pending ones (repeated N/A, QA failures, cleaners).
 * POST { action: "dismiss", id }  dismisses one (conditional on pending, audited).
 *
 * Using a suggestion is part of the checklist save (PUT ../route.ts with
 * acceptedSuggestionIds), so it is only accepted when the change is saved.
 * ADMIN and OPS_MANAGER, live session and role on every call.
 */
import { NextRequest, NextResponse } from "next/server";
import { Role } from "@prisma/client";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { logger } from "@/lib/logger";
import {
  ChecklistSuggestionError,
  dismissChecklistSuggestion,
  listChecklistSuggestions,
  refreshChecklistSuggestions,
} from "@/lib/checklists/suggestions-service";

export const dynamic = "force-dynamic";
const privateHeaders = { "Cache-Control": "private, no-store" };

function failure(err: unknown, fallback: string): NextResponse {
  if (err instanceof ChecklistSuggestionError) return NextResponse.json({ error: err.message, code: err.code }, { status: err.status, headers: privateHeaders });
  const message = err instanceof Error ? err.message : "";
  if (message === "UNAUTHORIZED") return NextResponse.json({ error: message }, { status: 401, headers: privateHeaders });
  if (message === "FORBIDDEN") return NextResponse.json({ error: message }, { status: 403, headers: privateHeaders });
  return NextResponse.json({ error: fallback }, { status: 500, headers: privateHeaders });
}

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    const jobType = req.nextUrl.searchParams.get("jobType") ?? "";
    // A failed refresh still shows what is already recorded, and says so.
    let refreshed = true;
    try {
      await refreshChecklistSuggestions(params.id, jobType);
    } catch (err) {
      refreshed = false;
      logger.warn({ err, propertyId: params.id, jobType }, "Checklist suggestions could not be refreshed");
    }
    const suggestions = await listChecklistSuggestions(params.id, jobType);
    return NextResponse.json({ propertyId: params.id, jobType, refreshed, suggestions }, { headers: privateHeaders });
  } catch (err) {
    return failure(err, "Could not load the suggestions.");
  }
}

const bodySchema = z.object({ action: z.literal("dismiss"), id: z.string().min(1).max(64) });

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const session = await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    const parsed = bodySchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Choose a suggestion." }, { status: 400, headers: privateHeaders });
    await dismissChecklistSuggestion(params.id, parsed.data.id, { id: session.user.id, role: session.user.role as Role });
    return NextResponse.json({ ok: true }, { headers: privateHeaders });
  } catch (err) {
    return failure(err, "The suggestion was not dismissed.");
  }
}

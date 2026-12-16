/**
 * Decide a cleaner's What's here suggestion (2026-12-16).
 *
 * POST { decision: "ACCEPT" | "DECLINE" }. Accepting saves that one answer as
 * the office's (and answers matching open suggestions); declining changes
 * nothing on the property. A suggestion is decided once.
 */
import { NextRequest, NextResponse } from "next/server";
import { Role } from "@prisma/client";
import { ZodError } from "zod";
import { requireRole } from "@/lib/auth/session";
import { AmenityError, decideAmenitySuggestion, decideSuggestionInput, loadAmenityOverview } from "@/lib/properties/amenities-server";

const privateHeaders = { "Cache-Control": "private, no-store" };

function refuse(status: number, error: string, code: string) {
  return NextResponse.json({ error, code }, { status, headers: privateHeaders });
}

export async function POST(req: NextRequest, { params }: { params: { id: string; suggestionId: string } }) {
  try {
    const session = await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    const body = decideSuggestionInput.parse(await req.json().catch(() => null));
    const result = await decideAmenitySuggestion(params.id, params.suggestionId, body.decision, { id: session.user.id, role: session.user.role });
    const overview = await loadAmenityOverview(params.id);
    return NextResponse.json({ status: result.status, overview }, { headers: privateHeaders });
  } catch (err) {
    if (err instanceof AmenityError) return refuse(err.status, err.message, err.code);
    if (err instanceof ZodError) return refuse(400, "Choose accept or decline.", "INVALID_INPUT");
    const message = err instanceof Error ? err.message : "";
    if (message === "UNAUTHORIZED") return refuse(401, "Sign in again.", "UNAUTHORIZED");
    if (message === "FORBIDDEN") return refuse(403, "You cannot do this.", "FORBIDDEN");
    return refuse(500, "Could not save the decision. Try again.", "FAILED");
  }
}

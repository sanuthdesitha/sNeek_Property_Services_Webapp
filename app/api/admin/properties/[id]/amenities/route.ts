/**
 * The property's What's here (2026-12-16).
 *
 * GET  every line with its answer ("Not answered" = null), what each switches
 *      on in forms and the checklist, what the forms show here, and cleaners'
 *      suggestions.
 * PUT  { answers: { [key]: boolean } } — saves only the lines sent, merged
 *      over what is stored, and marks them answered.
 *
 * Live session and role on every call (ADMIN, OPS_MANAGER), as the other
 * property routes.
 */
import { NextRequest, NextResponse } from "next/server";
import { Role } from "@prisma/client";
import { ZodError } from "zod";
import { requireRole } from "@/lib/auth/session";
import { AmenityError, loadAmenityOverview, saveAmenityAnswers, saveAmenityAnswersInput } from "@/lib/properties/amenities-server";

const privateHeaders = { "Cache-Control": "private, no-store" };

function refuse(status: number, error: string, code: string) {
  return NextResponse.json({ error, code }, { status, headers: privateHeaders });
}

function failure(err: unknown) {
  if (err instanceof AmenityError) return refuse(err.status, err.message, err.code);
  if (err instanceof ZodError) return refuse(400, err.issues[0]?.message ?? "Check the answers and try again.", "INVALID_INPUT");
  const message = err instanceof Error ? err.message : "";
  if (message === "UNAUTHORIZED") return refuse(401, "Sign in again.", "UNAUTHORIZED");
  if (message === "FORBIDDEN") return refuse(403, "You cannot do this.", "FORBIDDEN");
  return refuse(500, "Could not save. Your answers are kept; try again.", "FAILED");
}

export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  try {
    await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    const overview = await loadAmenityOverview(params.id);
    if (!overview) return refuse(404, "Property not found.", "NOT_FOUND");
    return NextResponse.json(overview, { headers: privateHeaders });
  } catch (err) {
    return failure(err);
  }
}

export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const session = await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    const body = saveAmenityAnswersInput.parse(await req.json().catch(() => null));
    const result = await saveAmenityAnswers(params.id, body.answers, { id: session.user.id, role: session.user.role });
    const overview = await loadAmenityOverview(params.id);
    return NextResponse.json({ changed: result.changed, overview }, { headers: privateHeaders });
  } catch (err) {
    return failure(err);
  }
}

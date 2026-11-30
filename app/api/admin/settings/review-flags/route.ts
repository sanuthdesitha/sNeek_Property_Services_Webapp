/**
 * Settings › Cleaners & quality › Review flags (pilot "Review flags and Needs
 * review list", 2026-11-28): the thresholds of the time check, the random
 * sample and the bedroom/bathroom estimate. (The photo window was removed on
 * 2026-11-30; a client still sending its two keys has them dropped.)
 *
 * GET   ADMIN, and OPS_MANAGER with the Quality settings pack (view only).
 * PATCH { settings } — ADMIN only (OPS_MANAGER is refused by the live role
 *       guard), never while testing as someone; audited with the actual actor.
 */
import { NextRequest, NextResponse } from "next/server";
import { Role } from "@prisma/client";
import { z, ZodError } from "zod";
import { requireRole } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { loadPilotState } from "@/lib/pilots/state";
import { reviewFlagSettingsSchema, DEFAULT_REVIEW_FLAG_SETTINGS, type ReviewFlagSettingsRead } from "@/lib/quality/review/settings";
import { loadReviewFlagSettings, saveReviewFlagSettings } from "@/lib/quality/review/settings-store";

export const dynamic = "force-dynamic";
const privateHeaders = { "Cache-Control": "private, no-store" };

function refuse(status: number, error: string, code: string) {
  return NextResponse.json({ error, code }, { status, headers: privateHeaders });
}

function failure(error: unknown) {
  if (error instanceof ZodError || error instanceof SyntaxError) return refuse(400, "Check the numbers: each must be a whole number within its range.", "INVALID_INPUT");
  const message = error instanceof Error ? error.message : "";
  if (message === "UNAUTHORIZED") return refuse(401, "Sign in again.", "UNAUTHORIZED");
  if (message === "FORBIDDEN") return refuse(403, "You cannot see or change the review flag settings.", "FORBIDDEN");
  console.error("[review-flags settings]", error);
  return refuse(500, "Could not load or save the review flag settings. Nothing was changed.", "FAILED");
}

async function payload(read: ReviewFlagSettingsRead, canEdit: boolean) {
  const [pilots, changedBy] = await Promise.all([
    loadPilotState(),
    read.changedById ? db.user.findUnique({ where: { id: read.changedById }, select: { name: true, email: true } }) : Promise.resolve(null),
  ]);
  return {
    readable: read.readable,
    settings: read.settings,
    defaults: DEFAULT_REVIEW_FLAG_SETTINGS,
    changedAt: read.changedAt,
    changedBy: read.changedById ? changedBy?.name || changedBy?.email || "Unknown person" : null,
    canEdit,
    pilot: !pilots.readable ? "UNREADABLE" : pilots.pilots["review-flags"].mode,
  };
}

export async function GET() {
  try {
    const session = await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    return NextResponse.json(await payload(await loadReviewFlagSettings(), session.user.role === Role.ADMIN && !session.impersonation), { headers: privateHeaders });
  } catch (error) {
    return failure(error);
  }
}

const patchInput = z.object({ settings: reviewFlagSettingsSchema }).strict();

export async function PATCH(req: NextRequest) {
  try {
    const session = await requireRole([Role.ADMIN]);
    if (session.impersonation) return refuse(403, "Stop testing as another person before you change these settings.", "IMPERSONATION_NOT_ALLOWED");
    const input = patchInput.parse(await req.json());
    const saved = await saveReviewFlagSettings({ id: session.user.id, role: Role.ADMIN }, input.settings);
    return NextResponse.json(await payload(saved, true), { headers: privateHeaders });
  } catch (error) {
    return failure(error);
  }
}

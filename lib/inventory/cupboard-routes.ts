import "server-only";
/** Shared answers for the cupboard routes (brief feature 1): private, never cached, clear refusals. */
import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { isPilotOn } from "@/lib/pilots/state";
import { CupboardError } from "@/lib/inventory/cupboard-service";

export const CUPBOARD_PILOT = "cupboard-view" as const;
export const privateHeaders = { "Cache-Control": "private, no-store" };

export function cupboardFailure(err: unknown, fallback: string) {
  if (err instanceof CupboardError) return NextResponse.json({ error: err.message, code: err.code }, { status: err.status, headers: privateHeaders });
  if (err instanceof ZodError) return NextResponse.json({ error: err.issues[0]?.message ?? "Check the details.", code: "INVALID_INPUT" }, { status: 400, headers: privateHeaders });
  const message = err instanceof Error ? err.message : "";
  if (message === "UNAUTHORIZED") return NextResponse.json({ error: "Sign in again." }, { status: 401, headers: privateHeaders });
  if (message === "FORBIDDEN") return NextResponse.json({ error: "You do not have access to this." }, { status: 403, headers: privateHeaders });
  return NextResponse.json({ error: fallback }, { status: 500, headers: privateHeaders });
}

/** Writes need the Cupboard view pilot on for this person (or this property). */
export async function requireCupboardPilot(userId: string, propertyId?: string): Promise<void> {
  if (!(await isPilotOn(CUPBOARD_PILOT, { userId, propertyId }))) {
    throw new CupboardError(409, "The Cupboard view pilot is off. Turn it on in Settings › System › Pilot features.", "PILOT_OFF");
  }
}

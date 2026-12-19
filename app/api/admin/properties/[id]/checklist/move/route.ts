import { NextRequest, NextResponse } from "next/server";
import { Role } from "@prisma/client";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { MoveToLiveError, loadMoveToLiveView, moveToLive, undoMoveToLive } from "@/lib/checklists/move-to-live-service";
import { ChecklistExtrasConflict } from "@/lib/checklists/live-build-service";

export const dynamic = "force-dynamic";

function failure(err: unknown, fallback: string): NextResponse {
  if (err instanceof MoveToLiveError) return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
  if (err instanceof ChecklistExtrasConflict) return NextResponse.json({ error: err.message, code: "STALE" }, { status: 409 });
  const message = err instanceof Error ? err.message : "";
  if (message === "UNAUTHORIZED") return NextResponse.json({ error: message }, { status: 401 });
  if (message === "FORBIDDEN") return NextResponse.json({ error: message }, { status: 403 });
  return NextResponse.json({ error: fallback }, { status: 500 });
}

/** GET ?jobType= — what changes if this job type moves from the property's own copy to standard + extras. */
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    const view = await loadMoveToLiveView(params.id, req.nextUrl.searchParams.get("jobType"));
    return NextResponse.json(view, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    return failure(err, "Could not compare the checklists.");
  }
}

const idList = z.array(z.string().trim().min(1).max(200)).max(500);
const bodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("switch"),
    jobType: z.string().min(1).max(64),
    ownTemplateId: z.string().min(1).max(64),
    revision: z.number().int().min(0).nullable(),
    keep: idList,
    notDoneHere: idList,
  }),
  z.object({ action: z.literal("undo"), jobType: z.string().min(1).max(64), ownTemplateId: z.string().min(1).max(64) }),
]);

/** POST { action: "switch", … } moves the job type; { action: "undo", … } points it back at the own copy. */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const session = await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    const parsed = bodySchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Check the choices and try again." }, { status: 400 });
    if (parsed.data.action === "undo") {
      await undoMoveToLive(params.id, parsed.data.jobType, parsed.data.ownTemplateId, session.user.id);
      return NextResponse.json({ ok: true, undone: true });
    }
    const result = await moveToLive(params.id, parsed.data, session.user.id);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return failure(err, "The checklist was not switched.");
  }
}

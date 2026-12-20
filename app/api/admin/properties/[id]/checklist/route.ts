import { NextRequest, NextResponse } from "next/server";
import { Role } from "@prisma/client";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { ChecklistExtrasConflict, loadPropertyChecklistView, savePropertyChecklistExtras } from "@/lib/checklists/live-build-service";
import { MAX_PROPERTY_TASKS } from "@/lib/checklists/live-build";

export const dynamic = "force-dynamic";

function authStatus(err: unknown): number | null {
  const message = err instanceof Error ? err.message : "";
  return message === "UNAUTHORIZED" ? 401 : message === "FORBIDDEN" ? 403 : null;
}

/** GET ?jobType= — which form this property's jobs of that type get, and what is in it. */
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    const view = await loadPropertyChecklistView(params.id, req.nextUrl.searchParams.get("jobType"));
    if (!view) return NextResponse.json({ error: "Property not found." }, { status: 404 });
    return NextResponse.json(view, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    const status = authStatus(err);
    return NextResponse.json({ error: status ? (err as Error).message : "Could not load the checklist." }, { status: status ?? 500 });
  }
}

const taskSchema = z.object({
  id: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/),
  label: z.string().trim().min(1, "Every task needs a name.").max(160),
  instructions: z.string().trim().max(2000).nullable().optional(),
  requiresPhoto: z.boolean().optional(),
  jobTypes: z.array(z.string()).max(17).optional(),
});
const saveSchema = z.object({
  revision: z.number().int().min(0).nullable(),
  tasks: z.array(taskSchema).max(MAX_PROPERTY_TASKS),
  hiddenFieldIds: z.record(z.array(z.string().max(200)).max(500)),
  acceptedSuggestionIds: z.array(z.string().min(1).max(64)).max(50).optional(),
});

/** PUT — save the property's own tasks and hidden items. 409 when someone saved first. */
export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const session = await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    const parsed = saveSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Check the tasks and try again." }, { status: 400 });
    const extras = await savePropertyChecklistExtras(params.id, parsed.data, session.user.id, { actorRole: session.user.role });
    return NextResponse.json({ extras });
  } catch (err) {
    if (err instanceof ChecklistExtrasConflict) return NextResponse.json({ error: err.message, code: "STALE" }, { status: 409 });
    const status = authStatus(err);
    if (status) return NextResponse.json({ error: (err as Error).message }, { status });
    const message = err instanceof Error ? err.message : "";
    if (message === "Property not found.") return NextResponse.json({ error: message }, { status: 404 });
    if (message.startsWith("A property can have")) return NextResponse.json({ error: message }, { status: 400 });
    return NextResponse.json({ error: "Could not save the checklist." }, { status: 500 });
  }
}

import { NextRequest, NextResponse } from "next/server";
import { Role } from "@prisma/client";
import { requireRole } from "@/lib/auth/session";
import { holdUnfinishedJobs, holdRequestSchema } from "@/lib/cleaner/invoice-amend";

/**
 * POST — "Hold job" (2026-12-20): take unfinished jobs off a submitted cleaner
 * invoice. The jobs go back to the payee for a later invoice. Stored as an
 * amendment (revision, audit row, payee notice). ADMIN and OPS_MANAGER while
 * the invoice is Submitted; idempotent by `requestKey`, refused when stale and
 * while testing as someone else.
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const session = await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    const parsed = holdRequestSchema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "The request could not be read." }, { status: 400 });
    const outcome = await holdUnfinishedJobs({
      id: params.id,
      actor: { userId: session.impersonation?.actorId ?? session.user.id, role: String(session.user.role), impersonating: Boolean(session.impersonation) },
      request: parsed.data,
    });
    if (!outcome.ok) return NextResponse.json({ error: outcome.reason }, { status: outcome.status });
    return NextResponse.json(outcome);
  } catch (err: unknown) {
    const message = err instanceof Error && err.message ? err.message : "";
    const status = message === "UNAUTHORIZED" ? 401 : message === "FORBIDDEN" ? 403 : 500;
    return NextResponse.json({ error: status === 500 ? "The job was not held. Nothing changed; try again." : message }, { status });
  }
}

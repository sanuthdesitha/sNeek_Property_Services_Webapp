/**
 * "Suggest a checklist change" for the assigned cleaner (step 5, 2026-12-20).
 *
 * GET   the items this cleaner can say are not needed here, and what they
 *       already sent from this job.
 * POST  { action: "ADD_TASK", text } or { action: "HIDE", fieldId }, with an
 *       optional note and a requestKey — a suggestion for the office. It
 *       changes nothing until the office uses it. The same requestKey returns
 *       the same row.
 *
 * Live session and role on every call; the cleaner must hold an assignment.
 * Refused while an administrator is testing as the cleaner.
 */
import { NextRequest, NextResponse } from "next/server";
import { Role } from "@prisma/client";
import { ZodError } from "zod";
import { requireRole } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { deliverInboxIntentsNow } from "@/lib/notifications/inline-dispatch";
import {
  ChecklistSuggestionError,
  loadCleanerChecklistSuggestView,
  suggestChecklistChange,
  suggestChecklistInput,
} from "@/lib/checklists/suggestions-service";

const privateHeaders = { "Cache-Control": "private, no-store" };

function refuse(status: number, error: string, code: string) {
  return NextResponse.json({ error, code }, { status, headers: privateHeaders });
}

function failure(err: unknown) {
  if (err instanceof ChecklistSuggestionError) return refuse(err.status, err.message, err.code);
  if (err instanceof ZodError) return refuse(400, err.issues[0]?.message ?? "Check what you wrote and try again.", "INVALID_INPUT");
  const message = err instanceof Error ? err.message : "";
  if (message === "UNAUTHORIZED") return refuse(401, "Sign in again.", "UNAUTHORIZED");
  if (message === "FORBIDDEN") return refuse(403, "You cannot do this.", "FORBIDDEN");
  return refuse(500, "Could not reach the office. Your suggestion is kept; try again.", "FAILED");
}

async function assigned(jobId: string, userId: string) {
  const assignment = await db.jobAssignment.findFirst({ where: { jobId, userId, removedAt: null }, select: { id: true } });
  return Boolean(assignment);
}

export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const session = await requireRole([Role.CLEANER]);
    if (!(await assigned(params.id, session.user.id))) return refuse(403, "You are not assigned to this job.", "NOT_ASSIGNED");
    const view = await loadCleanerChecklistSuggestView(params.id, session.user.id);
    return NextResponse.json({ jobId: params.id, ...view, canSend: !session.impersonation }, { headers: privateHeaders });
  } catch (err) {
    return failure(err);
  }
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const session = await requireRole([Role.CLEANER]);
    if (session.impersonation) return refuse(403, "Only the cleaner can send this to the office.", "IMPERSONATION_NOT_ALLOWED");
    if (!(await assigned(params.id, session.user.id))) return refuse(403, "You are not assigned to this job.", "NOT_ASSIGNED");
    const body = suggestChecklistInput.parse(await req.json().catch(() => null));
    const result = await suggestChecklistChange(params.id, { id: session.user.id, name: session.user.name }, body);
    // Office inboxes now, rather than at the next pipeline run. Queued is not delivered.
    const states = result.intentIds.length > 0 ? await deliverInboxIntentsNow(result.intentIds) : new Map();
    const inInbox = Array.from(states.values()).filter((state) => state.state === "inbox_available").length;
    const view = await loadCleanerChecklistSuggestView(params.id, session.user.id);
    return NextResponse.json(
      { outcome: result.outcome, suggestionId: result.suggestion.id, office: { queued: result.intentIds.length, inInbox }, jobId: params.id, ...view, canSend: true },
      { status: result.outcome === "CREATED" ? 201 : 200, headers: privateHeaders },
    );
  } catch (err) {
    return failure(err);
  }
}

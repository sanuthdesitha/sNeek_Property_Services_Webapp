/**
 * Quality › Needs review (pilot "Review flags and Needs review list",
 * 2026-11-28).
 *
 * GET  the listed submissions for the hub's period and filters: every flagged
 *      submission plus a stable random sample of unflagged ones, server-paged.
 * POST { action: "reviewed" | "raise", submissionId, requestKey, … } — mark the
 *      submission reviewed, or raise a QA issue for one of its cleaners.
 *
 * Live gate on every call (requireReviewViewer): ADMIN, or OPS_MANAGER with
 * the Quality pack (read to view, manage to decide); pilot off → 409 PILOT_OFF
 * and nothing is computed; deciding is refused while testing as someone.
 */
import { NextRequest, NextResponse } from "next/server";
import { ZodError } from "zod";
import { hubErrorResponse, readPeriod } from "@/lib/quality/http";
import { ReviewPilotOffError, requireReviewViewer } from "@/lib/quality/review/access";
import { ReviewDecisionError, decideReview, reviewDecisionInput } from "@/lib/quality/review/decide";
import { readNeedsReview, readReviewRow } from "@/lib/quality/review/load";
import { ReviewQueryError, parseReviewFilters } from "@/lib/quality/review/model";

export const dynamic = "force-dynamic";
const privateHeaders = { "Cache-Control": "private, no-store" };

function failure(error: unknown, fallback: string): NextResponse {
  if (error instanceof ReviewPilotOffError) {
    return NextResponse.json({ error: "The Needs review list is not switched on.", code: "PILOT_OFF" }, { status: 409, headers: privateHeaders });
  }
  if (error instanceof ReviewQueryError) return NextResponse.json({ error: error.message }, { status: 400, headers: privateHeaders });
  if (error instanceof ReviewDecisionError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.status, headers: privateHeaders });
  if (error instanceof ZodError || error instanceof SyntaxError) {
    return NextResponse.json({ error: "Check the submission, cleaner, category, severity and description." }, { status: 400, headers: privateHeaders });
  }
  return hubErrorResponse(error, fallback);
}

export async function GET(req: NextRequest) {
  try {
    const viewer = await requireReviewViewer();
    const params = req.nextUrl.searchParams;
    const page = Math.max(1, Math.floor(Number(params.get("page") ?? "1")) || 1);
    const body = await readNeedsReview({ setting: viewer.setting, period: readPeriod(params), filters: parseReviewFilters(params, true), page, canDecide: viewer.canDecide });
    return NextResponse.json(body, { headers: privateHeaders });
  } catch (error) {
    return failure(error, "The Needs review list could not be loaded.");
  }
}

export async function POST(req: NextRequest) {
  try {
    const viewer = await requireReviewViewer();
    if (viewer.session.impersonation) {
      return NextResponse.json({ error: "Stop testing as another person before you review a submission.", code: "IMPERSONATION_NOT_ALLOWED" }, { status: 403, headers: privateHeaders });
    }
    if (!viewer.canDecide) return NextResponse.json({ error: "Your quality permission is read-only.", code: "FORBIDDEN" }, { status: 403, headers: privateHeaders });
    const input = reviewDecisionInput.parse(await req.json());
    const row = await readReviewRow(viewer.setting, input.submissionId);
    if (!row) return NextResponse.json({ error: "Submission not found in the Needs review list.", code: "NOT_FOUND" }, { status: 404, headers: privateHeaders });
    const result = await decideReview({ id: viewer.session.user.id, role: viewer.session.user.role }, input, row);
    return NextResponse.json(result, { status: result.replayed ? 200 : 201, headers: privateHeaders });
  } catch (error) {
    return failure(error, "The decision could not be saved. Nothing was changed.");
  }
}

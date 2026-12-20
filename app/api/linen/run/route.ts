/**
 * Linen on one laundry run, for the cleaner on the job and the laundry team
 * at the stop.
 *
 * GET   ?jobId= or ?taskId=  the method, beds, bags and counts for the run,
 *       or { pilotOn: false } when linen tracking is Off for the property.
 * POST  { action: "report", ... }      a cleaner reports a short kit or a
 *                                      damaged piece (a claim for the office).
 *       { action: "pieceCount", ... }  one count of the pieces in the bag.
 *
 * The service rechecks the live role, the assignment or laundry team scope
 * and the pilot on every call.
 */
import { NextRequest } from "next/server";
import { Role } from "@prisma/client";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { linenFailure, linenJson } from "@/lib/linen/http";
import { linenReportInput, loadRunLinen, pieceCountInput, recordLinenReport, recordPieceCount } from "@/lib/linen/run";

const ROLES = [Role.CLEANER, Role.LAUNDRY, Role.ADMIN, Role.OPS_MANAGER];

const runAction = z.discriminatedUnion("action", [
  linenReportInput.extend({ action: z.literal("report") }),
  pieceCountInput.extend({ action: z.literal("pieceCount") }),
]);

export async function GET(req: NextRequest) {
  try {
    const session = await requireRole(ROLES);
    const jobId = req.nextUrl.searchParams.get("jobId");
    const taskId = req.nextUrl.searchParams.get("taskId");
    if (!jobId && !taskId) return linenJson({ error: "Say which job or run." }, 400);
    const actor = { id: session.user.id, role: session.user.role as Role };
    return linenJson(await loadRunLinen(actor, jobId ? { jobId } : { id: taskId! }));
  } catch (error) {
    return linenFailure(error, "Linen could not be loaded.");
  }
}

export async function POST(req: NextRequest) {
  try {
    const session = await requireRole(ROLES);
    if (session.impersonation) return linenJson({ error: "Stop testing as another person before you record linen." }, 403);
    const actor = { id: session.user.id, role: session.user.role as Role };
    const body = runAction.parse(await req.json());
    if (body.action === "report") {
      const { action: _action, ...input } = body;
      return linenJson({ report: await recordLinenReport(actor, input) });
    }
    const { action: _action, ...input } = body;
    return linenJson({ count: await recordPieceCount(actor, input) });
  } catch (error) {
    return linenFailure(error, "Could not save. Your numbers are still here; try again.");
  }
}

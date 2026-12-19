/**
 * GET /api/admin/jobs/[id]/cleaning-focus — the cleaning focus of one job on
 * the office's job page: the focus, the proof photos or the "not possible"
 * reason, who added it and when, and which cleaners read the popup.
 *
 * ADMIN, or OPS_MANAGER with the Jobs pack (checked live by requireRole for
 * this path). Read only. Shown whatever the pilot state, so the office sees
 * what was asked and recorded.
 */
import { NextRequest, NextResponse } from "next/server";
import { Role } from "@prisma/client";
import { requireRole } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { getAppSettings } from "@/lib/settings";
import { officeJobFocus } from "@/lib/cleaning-focus/job";
import { focusErrorResponse, privateHeaders, refuse } from "@/lib/cleaning-focus/http";

export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  try {
    await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    const job = await db.job.findUnique({ where: { id: params.id }, select: { id: true, propertyId: true, scheduledDate: true, jobType: true } });
    if (!job) return refuse(404, "Job not found.", "NOT_FOUND");
    const [view, settings] = await Promise.all([officeJobFocus(job), getAppSettings().catch(() => null)]);
    return NextResponse.json({ jobId: job.id, timeZone: settings?.timezone || "Australia/Sydney", ...view }, { headers: privateHeaders });
  } catch (error) {
    return focusErrorResponse(error, "The cleaning focus of this job could not be loaded.");
  }
}

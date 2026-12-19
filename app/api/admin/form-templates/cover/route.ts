import { NextResponse } from "next/server";
import { Role } from "@prisma/client";
import { requireRole } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { getAppSettings } from "@/lib/settings";
import { getChecklists } from "@/lib/checklists/store";
import { buildChecklistCover, type ChecklistCoverRow } from "@/lib/forms/checklist-cover";

export const dynamic = "force-dynamic";

/** Jobs counted for "jobs in the last 90 days" on each row. */
const COVER_RECENT_DAYS = 90;

export type ChecklistCoverResponse = { rows: ChecklistCoverRow[]; recentDays: number };

/**
 * GET: the checklist cover for all 17 job types (Forms › Job forms). Read-only.
 * The job count is supplementary: if it cannot be read the rows still load and
 * the count shows as not available, never as zero.
 */
export async function GET() {
  try {
    await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    const since = new Date(Date.now() - COVER_RECENT_DAYS * 24 * 60 * 60 * 1000);
    const [templates, settings, checklists, recentJobs] = await Promise.all([
      db.formTemplate.findMany({
        where: { archivedAt: null },
        select: { id: true, name: true, kind: true, serviceType: true, version: true, isActive: true, isJobScoped: true, publishedAt: true, updatedAt: true, createdAt: true, archivedAt: true },
      }),
      getAppSettings(),
      getChecklists(),
      db.job
        .groupBy({ by: ["jobType"], where: { scheduledDate: { gte: since } }, _count: { _all: true } })
        .then((groups) => Object.fromEntries(groups.map((group) => [group.jobType, group._count._all])))
        .catch(() => null),
    ]);
    const rows = buildChecklistCover({ templates, overrides: settings.propertyFormTemplateOverrides, checklists, recentJobs });
    return NextResponse.json({ rows, recentDays: COVER_RECENT_DAYS } satisfies ChecklistCoverResponse);
  } catch (err: any) {
    const status = err?.message === "UNAUTHORIZED" ? 401 : err?.message === "FORBIDDEN" ? 403 : 500;
    return NextResponse.json({ error: status === 500 ? "Could not load the checklist cover." : err.message }, { status });
  }
}

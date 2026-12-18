/**
 * One cleaner's job form permissions, from their profile (2026-12-18).
 * GET: ADMIN and OPS_MANAGER (as the account page). PATCH: ADMIN only, as
 * the same lists in Settings › Accountability.
 */
import { NextRequest, NextResponse } from "next/server";
import { Role } from "@prisma/client";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { CleanerJobPermissionError, readCleanerJobPermissions, setCleanerJobPermission } from "@/lib/accounts/cleaner-job-permissions";
import { CLEANER_JOB_PERMISSION_KEYS } from "@/lib/accounts/cleaner-job-permission-types";
import { resolveAccountsViewer } from "@/lib/accounts/viewer";

export const dynamic = "force-dynamic";

const patchSchema = z.object({
  permission: z.enum(CLEANER_JOB_PERMISSION_KEYS),
  allowed: z.boolean(),
}).strict();

function failure(error: unknown) {
  if (error instanceof CleanerJobPermissionError) return NextResponse.json({ error: error.message }, { status: error.status });
  if (error instanceof z.ZodError) return NextResponse.json({ error: "Choose a permission and whether it is on." }, { status: 400 });
  const message = error instanceof Error ? error.message : "";
  if (message === "UNAUTHORIZED") return NextResponse.json({ error: "Sign in again." }, { status: 401 });
  if (message === "FORBIDDEN") return NextResponse.json({ error: "Only an administrator can change these." }, { status: 403 });
  return NextResponse.json({ error: "Could not load or save the job form permissions." }, { status: 500 });
}

export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const session = await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    const viewer = await resolveAccountsViewer(session.user);
    const permissions = await readCleanerJobPermissions(params.id);
    return NextResponse.json({ permissions, canEdit: viewer.isAdmin });
  } catch (error) {
    return failure(error);
  }
}

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const session = await requireRole([Role.ADMIN]);
    const body = patchSchema.parse(await req.json().catch(() => ({})));
    const permissions = await setCleanerJobPermission({
      userId: params.id,
      permission: body.permission,
      allowed: body.allowed,
      actorUserId: session.user.id,
      ipAddress: req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || null,
    });
    return NextResponse.json({ permissions, canEdit: true });
  } catch (error) {
    return failure(error);
  }
}

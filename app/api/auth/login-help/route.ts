import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { Role } from "@prisma/client";
import { db } from "@/lib/db";
import { getAppSettings } from "@/lib/settings";
import { sharedRateLimit } from "@/lib/security/shared-rate-limit";
import { isAwaitingApproval } from "@/lib/auth/signup-approval";

/**
 * After a failed credential login, the login page calls this to turn the
 * generic "Invalid email or password" into an actionable reason.
 *
 * Security review 2026-12-14: a reason is given only when the password sent
 * is right for that account (inactive, or blocked by maintenance). Anyone
 * else gets "unknown", whether or not the account exists, so the answer no
 * longer tells a stranger which emails have accounts. Checks are limited per
 * email in a shared counter.
 */
const HELP_LIMIT = { limit: 10, windowMs: 15 * 60_000 };

type HelpReason = "unknown" | "maintenance" | "inactive" | "awaiting-approval";

function reply(reason: HelpReason) {
  return NextResponse.json({ reason });
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as { email?: unknown; password?: unknown };
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = typeof body.password === "string" ? body.password : "";
    if (!email || !password) return reply("unknown");

    const allowed = await sharedRateLimit(`login-help:${email}`, HELP_LIMIT);
    if (!allowed.ok) return reply("unknown");

    const user = await db.user.findUnique({
      where: { email },
      select: { id: true, isActive: true, passwordHash: true, role: true },
    });
    if (!user?.passwordHash || !(await bcrypt.compare(password, user.passwordHash))) return reply("unknown");

    const settings = await getAppSettings();
    const mm = settings.websiteContent.maintenanceMode;
    // Maintenance lockout only affects non-admin/ops roles.
    if (mm?.enabled === true && mm?.allowLogin === false && user.role !== Role.ADMIN && user.role !== Role.OPS_MANAGER) {
      return reply("maintenance");
    }
    if (!user.isActive) return reply((await isAwaitingApproval(user.id).catch(() => false)) ? "awaiting-approval" : "inactive");
    return reply("unknown");
  } catch {
    return reply("unknown");
  }
}

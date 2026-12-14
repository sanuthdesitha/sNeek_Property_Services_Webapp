import { NextRequest, NextResponse } from "next/server";
import { hashPassword } from "@/lib/auth/password-policy";
import { Role } from "@prisma/client";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { requireSession, requireRole } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { listMaintenanceWorkers, createMaintenanceWorker } from "@/lib/maintenance/workers";
import { upsertAuthUserState } from "@/lib/auth/account-state";
import { upsertUserExtendedProfile } from "@/lib/accounts/user-details";
import { buildInvitationUrl, createUserInvitation, sendInvitationEmail } from "@/lib/auth/invitations";
import { requireClientPortal } from "@/lib/auth/client-portal";
import { markAwaitingApproval } from "@/lib/auth/signup-approval";
import { listClientWorkers } from "@/lib/maintenance/client-workers";
import { notifyAdminsOfNewProfile } from "@/lib/notifications/profile-created";
import { loadNotificationWording } from "@/lib/notifications/wording/render";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

/**
 * Assignable maintenance workers, safe projection (id/name/trade/company only;
 * no contact details or internal notes).
 *
 * Who sees whom (owner decision 2026-12-14, lib/maintenance/client-workers.ts):
 *   - a client (or their VA with the maintenance permission) sees only the
 *     workers their own people added, each with its login state, so a worker
 *     waiting for office approval reads as such and cannot be picked;
 *   - ADMIN / OPS_MANAGER see every active worker;
 *   - everyone else is refused (it used to be any signed-in user).
 */
export async function GET() {
  try {
    const session = await requireSession();
    const role = session.user.role as Role;
    if (role === Role.CLIENT || role === Role.VA) {
      const portal = await requireClientPortal({ permission: "maintenance" });
      const workers = await listClientWorkers(portal.clientId);
      return NextResponse.json({ workers });
    }
    const office = (session.user.heldRoles ?? [role]).some((held) => held === Role.ADMIN || held === Role.OPS_MANAGER);
    if (!office) return NextResponse.json({ error: "FORBIDDEN" }, { status: 403 });
    const workers = await listMaintenanceWorkers({ activeOnly: true });
    const safe = workers.map((w) => ({
      id: w.id,
      name: w.name,
      trade: w.trade ?? null,
      company: w.company ?? null,
      isPermanent: Boolean(w.isPermanent),
    }));
    return NextResponse.json({ workers: safe });
  } catch (err: any) {
    const status = err.message === "UNAUTHORIZED" ? 401 : err.message === "FORBIDDEN" ? 403 : 400;
    return NextResponse.json({ error: err.message }, { status });
  }
}

const postSchema = z.object({
  name: z.string().trim().min(1).max(160),
  email: z.string().trim().email().optional().or(z.literal("")),
  phone: z.string().trim().max(40).optional(),
  trade: z.string().trim().max(80).optional(),
  company: z.string().trim().max(120).optional(),
  /** When true (and an email is given), also mint a MAINTENANCE portal login
   *  and email a set-password invite — same secure flow as the admin "promote". */
  invite: z.boolean().optional(),
});

/**
 * Create a maintenance person — clients (and admin/ops) can add one and, if
 * requested, give them a maintenance portal login. The login is created with a
 * random password; the worker sets their own via the emailed invite link (we
 * never set or handle their password), exactly like the admin promote flow.
 *
 * A login a CLIENT asks for waits for office approval (owner decision
 * 2026-12-14): it is created switched off and marked waiting, the office is
 * told through the "New profile created" notice, and no invitation is sent
 * until an administrator switches it on in People (lib/auth/approval-follow-up.ts).
 * Until then it cannot sign in or be assigned work. An office caller's login is
 * switched on and invited at once, as before.
 */
type WaitingWorkerLoginInput = {
  name: string;
  email: string;
  phone?: string;
  trade?: string;
  company?: string;
  workerId: string;
  requestedById: string;
  /** The administrator behind "test as", when the client session is impersonated. */
  actualActorId: string | null;
  clientId: string | null;
};

/**
 * The login a client asked for: switched off, marked waiting for office
 * approval, linked to the worker record, audited, and announced to the office.
 */
async function createWaitingWorkerLogin(input: WaitingWorkerLoginInput) {
  const passwordHash = await hashPassword(randomBytes(32).toString("hex"));
  const created = await db.user.create({
    data: {
      name: input.name,
      email: input.email,
      passwordHash,
      role: Role.MAINTENANCE,
      phone: input.phone || undefined,
      isActive: false,
      emailVerified: null,
    },
    select: { id: true, name: true, email: true, role: true },
  });
  await upsertUserExtendedProfile(created.id, {
    jobTitle: input.trade ?? null,
    businessName: input.company ?? null,
  });
  await upsertAuthUserState(created.id, {
    requiresOnboarding: true,
    tutorialSeen: false,
    requiresPasswordReset: false,
    welcomeEmailSent: false,
    profileCreationNotified: true,
  });
  await markAwaitingApproval(created.id, new Date(), {
    source: "CLIENT_MAINTENANCE_WORKER",
    clientId: input.clientId ?? undefined,
    requestedById: input.requestedById,
    workerId: input.workerId,
  });
  await db.maintenanceWorker.update({
    where: { id: input.workerId },
    data: { userId: created.id, isPermanent: true },
  });
  await db.auditLog.create({
    data: {
      userId: input.requestedById,
      action: "CREATE_USER",
      entity: "User",
      entityId: created.id,
      after: {
        email: created.email,
        role: created.role,
        isActive: false,
        awaitingApproval: true,
        clientId: input.clientId,
        actualActorId: input.actualActorId,
        source: "CLIENT_MAINTENANCE_WORKER_INVITE",
      } as any,
    },
  });

  // Tell the office through the existing "New profile created" notice. A
  // failed notice never undoes the request; the account still waits in People.
  try {
    const client = input.clientId
      ? await db.client.findUnique({ where: { id: input.clientId }, select: { name: true } })
      : null;
    const wording = await loadNotificationWording("office.new_profile");
    await notifyAdminsOfNewProfile({
      userId: created.id,
      userName: created.name ?? created.email,
      email: created.email,
      role: created.role,
      createdVia: wording.line("via-client-maintenance-awaiting", "INBOX", { clientName: client?.name ?? "a client" }),
      createdAt: new Date(),
    });
  } catch (err) {
    logger.error({ err, userId: created.id }, "Office notice for a client's maintenance login failed; the login still waits for approval");
  }
  return created;
}

export async function POST(req: NextRequest) {
  try {
    const session = await requireRole([Role.CLIENT, Role.ADMIN, Role.OPS_MANAGER]);
    const body = postSchema.parse(await req.json());
    const officeCaller = session.user.role === Role.ADMIN || session.user.role === Role.OPS_MANAGER;
    // A client's worker is linked to the client through its creator; resolve
    // the client now so a login request names the client the office approves for.
    const clientPortal = officeCaller ? null : await requireClientPortal({ permission: "maintenance" });
    const email = body.email?.trim().toLowerCase() || undefined;

    if (body.invite && !email) {
      return NextResponse.json({ error: "Add an email to invite them to the portal." }, { status: 400 });
    }
    if (body.invite && email) {
      const existing = await db.user.findUnique({ where: { email } });
      if (existing) return NextResponse.json({ error: "That email is already registered." }, { status: 409 });
    }

    const worker = await createMaintenanceWorker({
      name: body.name,
      email,
      phone: body.phone,
      trade: body.trade,
      company: body.company,
      createdById: session.user.id,
    });

    let invitationEmailSent = false;
    let invitationLink: string | undefined;
    let portalUserId: string | undefined;
    let awaitingApproval = false;

    if (body.invite && email && !officeCaller) {
      const pending = await createWaitingWorkerLogin({
        name: body.name,
        email,
        phone: body.phone,
        trade: body.trade,
        company: body.company,
        workerId: worker.id,
        requestedById: session.user.id,
        actualActorId: session.impersonation?.actorId ?? null,
        clientId: clientPortal?.clientId ?? null,
      });
      portalUserId = pending.id;
      awaitingApproval = true;
    } else if (body.invite && email) {
      const passwordHash = await hashPassword(randomBytes(32).toString("hex"));
      const created = await db.user.create({
        data: {
          name: body.name,
          email,
          passwordHash,
          role: Role.MAINTENANCE,
          phone: body.phone || undefined,
          isActive: true,
          emailVerified: null,
        },
        select: { id: true, name: true, email: true, role: true },
      });
      await upsertUserExtendedProfile(created.id, {
        jobTitle: body.trade ?? null,
        businessName: body.company ?? null,
      });
      await upsertAuthUserState(created.id, {
        requiresOnboarding: true,
        tutorialSeen: false,
        requiresPasswordReset: false,
        welcomeEmailSent: false,
      });
      await db.maintenanceWorker.update({
        where: { id: worker.id },
        data: { userId: created.id, isPermanent: true },
      });
      portalUserId = created.id;
      try {
        const invite = await createUserInvitation({ userId: created.id, createdById: session.user.id });
        invitationLink = buildInvitationUrl(invite.token);
        const emailResult = await sendInvitationEmail({
          to: created.email,
          name: created.name,
          role: created.role,
          url: invitationLink,
          expiresAt: invite.expiresAt,
        });
        invitationEmailSent = emailResult.ok;
      } catch {
        invitationEmailSent = false;
      }
      await db.auditLog.create({
        data: {
          userId: session.user.id,
          action: "CREATE_USER",
          entity: "User",
          entityId: created.id,
          after: { email: created.email, role: created.role, source: "CLIENT_MAINTENANCE_WORKER_INVITE" } as any,
        },
      });
    }

    // The link sets the new account's password, so only the office receives
    // it. A client's worker gets the emailed invitation once the office approves.
    return NextResponse.json({
      ok: true,
      workerId: worker.id,
      portalUserId,
      awaitingApproval,
      invitationEmailSent,
      invitationLink: officeCaller ? invitationLink : null,
    });
  } catch (err: any) {
    const status = err.message === "UNAUTHORIZED" ? 401 : err.message === "FORBIDDEN" ? 403 : 400;
    return NextResponse.json({ error: err.message }, { status });
  }
}

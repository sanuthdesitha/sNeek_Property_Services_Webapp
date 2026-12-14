import "server-only";
import type { Role } from "@prisma/client";
import { clearAwaitingApproval, readAwaitingApproval, type AwaitingApproval } from "@/lib/auth/signup-approval";
import { sendWelcomeEmailOnce } from "@/lib/auth/welcome-email";
import { buildInvitationUrl, createUserInvitation, sendInvitationEmail } from "@/lib/auth/invitations";
import { logger } from "@/lib/logger";

/**
 * What switching on a waiting account sent (People › switch on, PATCH
 * /api/admin/users/[id] with isActive true).
 *
 *   WELCOME_EMAIL — a self-registration: the person already has a password.
 *   INVITATION    — a maintenance worker a client added: no password yet, so
 *                   the set-password invitation goes out now (it was held back
 *                   while the account waited; an invitation link refuses a
 *                   switched-off account anyway).
 *   null          — nothing was sent: the account was not waiting, or why it
 *                   waited could not be read (never guessed — the office can
 *                   resend from People).
 *
 * `accepted` is the provider's acceptance, not delivery to the inbox.
 */
export type ApprovalFollowUp = {
  approved: boolean;
  sent: "WELCOME_EMAIL" | "INVITATION" | null;
  accepted: boolean;
};

type ApprovedUser = { id: string; email: string; name: string | null; role: Role | string };

async function readWaiting(userId: string): Promise<{ ok: true; waiting: AwaitingApproval | null } | { ok: false }> {
  try {
    return { ok: true, waiting: await readAwaitingApproval(userId) };
  } catch (err) {
    logger.error({ err, userId }, "Could not read why the account waited for approval");
    return { ok: false };
  }
}

async function sendWorkerInvitation(user: ApprovedUser, actorId: string): Promise<boolean> {
  try {
    const invite = await createUserInvitation({ userId: user.id, createdById: actorId });
    const result = await sendInvitationEmail({
      to: user.email,
      name: user.name,
      role: user.role as Role,
      url: buildInvitationUrl(invite.token),
      expiresAt: invite.expiresAt,
    });
    return result.ok;
  } catch (err) {
    logger.error({ err, userId: user.id }, "Approved maintenance worker invitation failed");
    return false;
  }
}

/** Ends the wait for an account the office just switched on and sends its one follow-up. */
export async function completeAccountApproval(user: ApprovedUser, actorId: string, req?: Request): Promise<ApprovalFollowUp> {
  const read = await readWaiting(user.id);
  const approved = await clearAwaitingApproval(user.id).catch(() => false);
  if (!approved) return { approved: false, sent: null, accepted: false };
  if (!read.ok) return { approved: true, sent: null, accepted: false };

  if (read.waiting?.source === "CLIENT_MAINTENANCE_WORKER") {
    return { approved: true, sent: "INVITATION", accepted: await sendWorkerInvitation(user, actorId) };
  }
  const accepted = await sendWelcomeEmailOnce({ id: user.id, email: user.email, name: user.name, role: String(user.role) }, req).catch(() => false);
  return { approved: true, sent: "WELCOME_EMAIL", accepted };
}

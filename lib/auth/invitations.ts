import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { Role } from "@prisma/client";
import { db } from "@/lib/db";
import { logger } from "@/lib/logger";
import { resolveAppUrl } from "@/lib/app-url";
import { sendEmailDetailed } from "@/lib/notifications/email";
import { getAppSettings } from "@/lib/settings";
import { buildDesignedEmail } from "@/lib/email-design/build-email";
import { requireServerSecret } from "@/lib/security/server-secret";

export const INVITATION_LIFETIME_DAYS = 7;

/**
 * Invitation links (security review 2026-12-14). The link carries
 * `<id>.<signature>`; the database keeps only `inv1:<id>`. The signature is an
 * HMAC with the server secret, so a copy of the database cannot be turned into
 * working links, while the office can still copy a pending link (it is
 * rebuilt from the id). Links issued before this change are stored as the raw
 * token and keep working until they expire. Changing NEXTAUTH_SECRET stops
 * every pending link; the office resends.
 */
const STORED_PREFIX = "inv1:";
// Older links: 24 random bytes as base64url, exactly 32 characters.
const LEGACY_TOKEN = /^[A-Za-z0-9_-]{32}$/;

function invitationSecret(): string {
  return requireServerSecret([process.env.NEXTAUTH_SECRET, process.env.AUTH_SECRET], "dev-secret", "Invitation links");
}

function signInvitationId(id: string): string {
  return createHmac("sha256", invitationSecret()).update(`invitation:${id}`).digest("base64url");
}

export type InvitationToken = { linkToken: string; storedToken: string };

export function generateInvitationToken(): InvitationToken {
  const id = randomBytes(18).toString("base64url");
  return { linkToken: `${id}.${signInvitationId(id)}`, storedToken: `${STORED_PREFIX}${id}` };
}

/** The value to look up for a token from a link, or null when it cannot be one of ours. */
export function storedInvitationToken(linkToken: string): string | null {
  const dot = linkToken.indexOf(".");
  if (dot < 0) return LEGACY_TOKEN.test(linkToken) ? linkToken : null;
  const id = linkToken.slice(0, dot);
  const signature = linkToken.slice(dot + 1);
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(id)) return null;
  const expected = Buffer.from(signInvitationId(id));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  return `${STORED_PREFIX}${id}`;
}

/** The link token for a stored value (new or legacy), to rebuild a pending link. */
export function invitationLinkToken(storedToken: string): string {
  if (!storedToken.startsWith(STORED_PREFIX)) return storedToken;
  const id = storedToken.slice(STORED_PREFIX.length);
  return `${id}.${signInvitationId(id)}`;
}

export function buildInvitationUrl(token: string): string {
  return resolveAppUrl(`/accept-invite/${token}`);
}

/**
 * Create a UserInvitation row for the given user. If one already exists,
 * the row is replaced with a fresh token + expiry — useful when admins want
 * to resend an invitation.
 */
export async function createUserInvitation(params: {
  userId: string;
  createdById: string | null;
}): Promise<{ token: string; expiresAt: Date }> {
  const { linkToken, storedToken: token } = generateInvitationToken();
  const expiresAt = new Date(Date.now() + INVITATION_LIFETIME_DAYS * 24 * 60 * 60 * 1000);

  await db.userInvitation.upsert({
    where: { userId: params.userId },
    create: {
      userId: params.userId,
      token,
      expiresAt,
      createdById: params.createdById,
    },
    update: {
      token,
      expiresAt,
      acceptedAt: null,
      createdById: params.createdById,
      // A fresh invitation after a revoke (owner decision 2026-11-13).
      revokedAt: null,
      revokedById: null,
    },
  });

  return { token: linkToken, expiresAt };
}

/** The provider's answer, kept truthful: accepted is not delivered, unknown is not success. */
export type InvitationEmailResult = {
  ok: boolean;
  error?: string;
  acceptance: "ACCEPTED" | "NOT_ACCEPTED" | "UNKNOWN";
  skipped: boolean;
  externalId: string | null;
};

export async function sendInvitationEmail(params: {
  to: string;
  name: string | null;
  role: Role;
  url: string;
  expiresAt: Date;
}): Promise<InvitationEmailResult> {
  try {
    const settings = await getAppSettings();
    const expiresLabel = new Intl.DateTimeFormat("en-AU", {
      timeZone: settings.timezone || "Australia/Sydney",
      day: "numeric",
      month: "long",
      year: "numeric",
    }).format(params.expiresAt);
    const roleLabel = params.role.replace(/_/g, " ").toLowerCase();
    // Fixed account email (design "accountInvitationLink"): link and expiry locked, values escaped.
    const { subject, html } = buildDesignedEmail(settings, "accountInvitationLink", {
      userName: params.name ?? "",
      roleLabel,
      inviteUrl: params.url,
      expiresLabel,
    });

    const sent = await sendEmailDetailed({ to: params.to, subject, html, transactional: true, critical: true });
    return { ok: sent.ok, error: sent.ok ? undefined : sent.error, acceptance: sent.acceptance ?? (sent.ok ? "ACCEPTED" : "NOT_ACCEPTED"), skipped: sent.skipped === true, externalId: sent.externalId ?? null };
  } catch (err: any) {
    logger.error({ err: { name: err?.name, message: err?.message } }, "Failed to send invitation email");
    return { ok: false, error: err?.message ?? "send_failed", acceptance: "UNKNOWN", skipped: false, externalId: null };
  }
}

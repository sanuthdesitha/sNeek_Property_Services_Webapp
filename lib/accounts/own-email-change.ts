import "server-only";
import { timingSafeEqual } from "crypto";
import { db } from "@/lib/db";
import { generateOtpCode, hashOtp } from "@/lib/auth/otp";
import { getAppSettings } from "@/lib/settings";
import { buildDesignedEmail } from "@/lib/email-design/build-email";
import { sendEmailDetailed } from "@/lib/notifications/email";
import { logger } from "@/lib/logger";

/**
 * Changing your own sign-in email (security review 2026-12-14).
 *
 * The profile form asks for the current password, then this module holds the
 * new address as pending (AppSetting `email-change:<userId>`) and emails a
 * 6-digit code to it. Only a confirmed code moves the account to the new
 * address; the old address is then told. Until then the person keeps signing
 * in with the old one. Five wrong codes end the request.
 */

export const EMAIL_CHANGE_MINUTES = 15;
const MAX_WRONG_CODES = 5;

type PendingEmailChange = { email: string; codeHash: string; expiresAt: string; wrong: number };

export type EmailChangeStart = { pendingEmail: string; sent: boolean };

export class EmailChangeError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

function pendingKey(userId: string): string {
  return `email-change:${userId}`;
}

function codeIdentifier(userId: string, email: string): string {
  return `email-change:${userId}:${email}`;
}

async function readPending(userId: string): Promise<PendingEmailChange | null> {
  const row = await db.appSetting.findUnique({ where: { key: pendingKey(userId) } });
  const value = row?.value as Partial<PendingEmailChange> | null | undefined;
  if (!value || typeof value.email !== "string" || typeof value.codeHash !== "string" || typeof value.expiresAt !== "string") return null;
  return { email: value.email, codeHash: value.codeHash, expiresAt: value.expiresAt, wrong: typeof value.wrong === "number" ? value.wrong : 0 };
}

async function clearPending(userId: string): Promise<void> {
  await db.appSetting.deleteMany({ where: { key: pendingKey(userId) } });
}

/** The pending new address, if a request is still open. */
export async function pendingEmailChange(userId: string, now = new Date()): Promise<string | null> {
  const pending = await readPending(userId);
  if (!pending || Date.parse(pending.expiresAt) <= now.getTime()) return null;
  return pending.email;
}

export async function startOwnEmailChange(userId: string, newEmail: string, now = new Date()): Promise<EmailChangeStart> {
  const email = newEmail.trim().toLowerCase();
  const taken = await db.user.findUnique({ where: { email }, select: { id: true } });
  if (taken && taken.id !== userId) throw new EmailChangeError(409, "Email is already in use.");
  const code = generateOtpCode();
  const value: PendingEmailChange = {
    email,
    codeHash: hashOtp(codeIdentifier(userId, email), code),
    expiresAt: new Date(now.getTime() + EMAIL_CHANGE_MINUTES * 60_000).toISOString(),
    wrong: 0,
  };
  await db.appSetting.upsert({ where: { key: pendingKey(userId) }, create: { key: pendingKey(userId), value }, update: { value } });
  const content = buildDesignedEmail(await getAppSettings(), "ownEmailChangeCode", { code, expiryMinutes: String(EMAIL_CHANGE_MINUTES) });
  const sent = await sendEmailDetailed({ to: email, subject: content.subject, html: content.html, transactional: true, critical: true });
  return { pendingEmail: email, sent: sent.ok };
}

function sameHash(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Apply the pending address when the code is right. Returns the new address. */
export async function confirmOwnEmailChange(userId: string, code: string, now = new Date()): Promise<string> {
  const pending = await readPending(userId);
  if (!pending || Date.parse(pending.expiresAt) <= now.getTime()) {
    await clearPending(userId);
    throw new EmailChangeError(410, "The code has expired. Change the email again to get a new one.");
  }
  if (!/^\d{6}$/.test(code.trim()) || !sameHash(hashOtp(codeIdentifier(userId, pending.email), code.trim()), pending.codeHash)) {
    const wrong = pending.wrong + 1;
    if (wrong >= MAX_WRONG_CODES) {
      await clearPending(userId);
      throw new EmailChangeError(429, "Too many wrong codes. Change the email again to get a new one.");
    }
    await db.appSetting.update({ where: { key: pendingKey(userId) }, data: { value: { ...pending, wrong } } });
    throw new EmailChangeError(400, "That code is not right.");
  }

  const before = await db.user.findUnique({ where: { id: userId }, select: { email: true, name: true } });
  if (!before) throw new EmailChangeError(404, "Account not found.");
  const taken = await db.user.findUnique({ where: { email: pending.email }, select: { id: true } });
  if (taken && taken.id !== userId) {
    await clearPending(userId);
    throw new EmailChangeError(409, "Email is already in use.");
  }
  await db.$transaction(async (tx) => {
    await tx.user.update({ where: { id: userId }, data: { email: pending.email, emailVerified: now } });
    await tx.appSetting.deleteMany({ where: { key: pendingKey(userId) } });
    await tx.auditLog.create({ data: { userId, action: "OWN_EMAIL_CHANGED", entity: "User", entityId: userId, before: { email: before.email }, after: { email: pending.email } } });
  });

  try {
    const content = buildDesignedEmail(await getAppSettings(), "ownEmailChangedNotice", { userName: before.name ?? "", newEmail: pending.email });
    await sendEmailDetailed({ to: before.email, subject: content.subject, html: content.html, transactional: true, critical: true });
  } catch (err) {
    // The change stands; the notice to the old address is best effort.
    logger.error({ err, userId }, "Email change notice to the old address failed");
  }
  return pending.email;
}

export async function cancelOwnEmailChange(userId: string): Promise<void> {
  await clearPending(userId);
}

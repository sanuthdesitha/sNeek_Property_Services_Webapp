import "server-only";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { decryptSecret, encryptSecret, isEncrypted } from "@/lib/security/encryption";
import { sharedRateLimit } from "@/lib/security/shared-rate-limit";
import { totpMatchStep } from "@/lib/auth/twofactor";

/**
 * Authenticator-app secrets (security review 2026-12-14).
 *
 * - A new secret is held as a candidate (AppSetting `totp-candidate:<userId>`)
 *   until a code from it is confirmed. Starting setup no longer replaces the
 *   working secret, so an abandoned or hostile setup cannot lock anyone out.
 * - Stored secrets are encrypted when ENCRYPTION_KEY is set. Older plaintext
 *   secrets still read.
 * - A code is accepted once: its 30-second step is recorded per person.
 */

const CANDIDATE_MINUTES = 15;
const TOTP_STEP_MS = 30_000;

type TotpCandidate = { secret: string; createdAt: string };

function candidateKey(userId: string): string {
  return `totp-candidate:${userId}`;
}

function hasEncryptionKey(): boolean {
  return Boolean(process.env.ENCRYPTION_KEY?.trim());
}

/** Encrypt when a key is configured; otherwise keep the existing plaintext behaviour. */
export function sealTotpSecret(secret: string): string {
  if (!hasEncryptionKey()) return secret;
  return encryptSecret(secret) ?? secret;
}

/** The usable secret, or null when it is missing or cannot be decrypted. */
export function openTotpSecret(stored: string | null | undefined): string | null {
  if (!stored) return null;
  if (!isEncrypted(stored)) return stored;
  if (!hasEncryptionKey()) return null;
  return decryptSecret(stored);
}

export async function saveTotpCandidate(userId: string, secret: string, now = new Date()): Promise<void> {
  const value: TotpCandidate = { secret: sealTotpSecret(secret), createdAt: now.toISOString() };
  await db.appSetting.upsert({
    where: { key: candidateKey(userId) },
    create: { key: candidateKey(userId), value },
    update: { value },
  });
}

/** The candidate secret if one was started in the last 15 minutes. */
export async function readTotpCandidate(userId: string, now = new Date()): Promise<string | null> {
  const row = await db.appSetting.findUnique({ where: { key: candidateKey(userId) } });
  const value = row?.value as Partial<TotpCandidate> | null | undefined;
  if (!value || typeof value.secret !== "string" || typeof value.createdAt !== "string") return null;
  const startedAt = Date.parse(value.createdAt);
  if (!Number.isFinite(startedAt) || now.getTime() - startedAt > CANDIDATE_MINUTES * 60_000) return null;
  return openTotpSecret(value.secret);
}

export async function clearTotpCandidate(userId: string, tx: Pick<Prisma.TransactionClient, "appSetting"> = db): Promise<void> {
  await tx.appSetting.deleteMany({ where: { key: candidateKey(userId) } });
}

/** True only for a right code whose time step has not been used before by this person. */
export async function claimTotpCode(userId: string, code: string, secret: string, now = Date.now()): Promise<boolean> {
  const step = totpMatchStep(code, secret, now);
  if (step === null) return false;
  const use = await sharedRateLimit(`totp-used:${userId}:${step}`, { limit: 1, windowMs: TOTP_STEP_MS }, new Date(step * TOTP_STEP_MS));
  return use.ok;
}

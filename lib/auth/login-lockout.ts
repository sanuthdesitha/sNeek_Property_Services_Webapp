import "server-only";
import { peekSharedRateLimit, resetSharedRateLimit, sharedRateLimit } from "@/lib/security/shared-rate-limit";

/**
 * Brute-force limits for password sign-in, the two-step first step and the
 * two-step code (security review 2026-12-14).
 *
 * - An attempt is counted BEFORE the password or code is checked, with an
 *   atomic database counter (RateLimitWindow), so parallel guesses cannot
 *   all pass a check made before any of them was recorded.
 * - Two limits apply together. Per account and address: LOGIN_MAX_ATTEMPTS
 *   in LOGIN_LOCK_MINUTES. Per account from anywhere: ACCOUNT_MAX_ATTEMPTS in
 *   the same window, so someone guessing from one address cannot lock the
 *   real owner out from theirs, and guessing from many addresses is still
 *   capped.
 * - A successful sign-in clears both counters for that surface.
 *
 * Use a distinct namespace per surface:
 *   loginKey(email)      → password sign-in
 *   twoFaBeginKey(email) → the password check in two-step step 1
 *   twoFaKey(email)      → two-step code / backup code
 */

export const LOGIN_MAX_ATTEMPTS = 8;
export const ACCOUNT_MAX_ATTEMPTS = 40;
export const LOGIN_LOCK_MINUTES = 15;
const WINDOW_MS = LOGIN_LOCK_MINUTES * 60 * 1000;

export function loginKey(email: string) {
  return `pw:${email.toLowerCase().trim()}`;
}
/**
 * The password check in step 1 of two-step sign-in. Counted on its own so one
 * wrong password, which is checked there and again at sign-in, is not counted
 * twice against the sign-in limit.
 */
export function twoFaBeginKey(email: string) {
  return `2fa-begin:${email.toLowerCase().trim()}`;
}

export function twoFaKey(email: string) {
  return `2fa:${email.toLowerCase().trim()}`;
}

function addressKey(identifier: string, ip: string) {
  return `login:${identifier}@${ip || "unknown"}`;
}
function accountKey(identifier: string) {
  return `login:${identifier}`;
}

export type AttemptClaim = { ok: true } | { ok: false; message: string; retryAfterSec: number };

function lockedMessage(retryAfterSec: number): string {
  const minutes = Math.max(1, Math.ceil(retryAfterSec / 60));
  return `Too many failed attempts. Try again in ${minutes} minute(s).`;
}

/**
 * Count one attempt for this account from this address, before checking it.
 * Refused once either limit is passed; the caller must then not check the
 * password or code at all.
 */
export async function claimAttempt(identifier: string, ip: string): Promise<AttemptClaim> {
  const [address, account] = await Promise.all([
    sharedRateLimit(addressKey(identifier, ip), { limit: LOGIN_MAX_ATTEMPTS, windowMs: WINDOW_MS }),
    sharedRateLimit(accountKey(identifier), { limit: ACCOUNT_MAX_ATTEMPTS, windowMs: WINDOW_MS }),
  ]);
  if (address.ok && account.ok) return { ok: true };
  const retryAfterSec = Math.max(address.retryAfterSec, account.retryAfterSec);
  return { ok: false, retryAfterSec, message: lockedMessage(retryAfterSec) };
}

/** Whether a further attempt would be refused, without counting one. */
export async function isLockedOut(identifier: string, ip: string): Promise<boolean> {
  const [address, account] = await Promise.all([
    peekSharedRateLimit(addressKey(identifier, ip), { limit: LOGIN_MAX_ATTEMPTS, windowMs: WINDOW_MS }),
    peekSharedRateLimit(accountKey(identifier), { limit: ACCOUNT_MAX_ATTEMPTS, windowMs: WINDOW_MS }),
  ]);
  return !address.ok || !account.ok;
}

/** Clear both counters after a successful sign-in on this surface. */
export async function clearFailedAttempts(identifier: string, ip: string): Promise<void> {
  await resetSharedRateLimit([addressKey(identifier, ip), accountKey(identifier)]);
}

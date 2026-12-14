/**
 * The server secret used to sign and hash short-lived proofs.
 *
 * Several signers used to fall back to a fixed word when the secret was not
 * set. In production that would make their proofs forgeable by anyone who
 * reads this file, so a missing secret is now an error there (security review
 * 2026-12-14). Development and tests keep the fixed fallback.
 *
 * Call this when a request is handled, never while a module loads: the
 * production build runs without the secret.
 */
export function requireServerSecret(candidates: Array<string | undefined>, devFallback: string, purpose: string): string {
  for (const candidate of candidates) {
    const value = candidate?.trim();
    if (value) return value;
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error(`${purpose} needs NEXTAUTH_SECRET on the server.`);
  }
  return devFallback;
}

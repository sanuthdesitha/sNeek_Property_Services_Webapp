import "server-only";
import { createHash } from "crypto";
import { sharedRateLimit } from "@/lib/security/shared-rate-limit";

/**
 * The "two-step passed" cookie signs in once (security review 2026-12-14).
 * Its signature is checked by verifyTwoFaOk; this records the cookie's hash so
 * a copied cookie cannot be replayed for another sign-in within its 10 minutes.
 */
const PROOF_WINDOW_MS = 15 * 60_000;

export async function claimTwoStepProof(cookieValue: string): Promise<boolean> {
  const digest = createHash("sha256").update(cookieValue).digest("hex");
  const use = await sharedRateLimit(`two-step-proof:${digest}`, { limit: 1, windowMs: PROOF_WINDOW_MS });
  return use.ok;
}

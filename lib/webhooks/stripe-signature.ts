import crypto from "crypto";

/** Stripe's own default: a signed event older or newer than this is refused (security review 2026-12-14). */
export const STRIPE_SIGNATURE_TOLERANCE_SECONDS = 300;

function safeEqual(left: string, right: string) {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  if (leftBuffer.length !== rightBuffer.length) return false;
  return crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

/**
 * Checks a `Stripe-Signature` header: `t=<unix seconds>` must be within the
 * tolerance of now, and one of its `v1=` signatures must match (Stripe sends
 * two while a signing secret is being rolled). Retries are signed afresh by
 * Stripe, so a real retry always passes.
 */
export function verifyStripeSignature(signatureHeader: string, body: string, secret: string, nowMs: number = Date.now()): boolean {
  const parts = signatureHeader.split(",").map((part) => part.trim());
  const timestamp = parts.find((part) => part.startsWith("t="))?.slice(2) ?? "";
  const signatures = parts.filter((part) => part.startsWith("v1=")).map((part) => part.slice(3));
  if (!/^\d{1,12}$/.test(timestamp) || signatures.length === 0) return false;
  if (Math.abs(nowMs / 1000 - Number(timestamp)) > STRIPE_SIGNATURE_TOLERANCE_SECONDS) return false;
  const expected = crypto.createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  return signatures.some((signature) => safeEqual(expected, signature));
}

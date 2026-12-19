/**
 * Manual-send overrides of the sending safeguards, shared by the gate, the
 * routes and the screens (no server imports).
 *
 * When a person in the office sends a message by hand and a safeguard stops
 * it, an ADMIN or OPS_MANAGER is asked "Send anyway?". Their answer is sent
 * back as `safeguardOverride: { reasons }`; the server checks their role
 * again and the gate lets that one message past the named safeguards only.
 * The override is recorded on the message's safeguard row and in the audit
 * log under the person's name.
 *
 * Some safeguards are never overridden from a send button: the emergency
 * stop (turned off in Settings › Notifications › Sending safeguards), a
 * disabled account, the alert-email limit, an oversized send, an expired
 * held message, and a gate that could not run.
 */
import { SUPPRESSION_REASON_LABEL, isSuppressionReason, type SuppressionReason } from "./config";

export const OVERRIDABLE_REASONS = [
  "QUIET_HOURS",
  "QUIET_HOURS_HELD",
  "DUPLICATE",
  "SAME_SUBJECT",
  "CAPPED_HOURLY",
  "CAPPED_DAILY",
  "PAUSED_TYPE",
  "PAUSED_RECIPIENT",
  "PAUSED_SUBJECT",
] as const satisfies readonly SuppressionReason[];

export type OverridableReason = (typeof OVERRIDABLE_REASONS)[number];

export function isOverridableReason(reason: unknown): reason is OverridableReason {
  return typeof reason === "string" && (OVERRIDABLE_REASONS as readonly string[]).includes(reason);
}

/** What a refused manual send tells the screen (HTTP 409, under `safeguard`). */
export type SafeguardBlock = {
  code: "SAFEGUARD_BLOCKED";
  reason: SuppressionReason;
  /** Plain words, e.g. "quiet hours (dropped; the inbox copy remains)". */
  label: string;
  /** True when an ADMIN or OPS_MANAGER may send it anyway. */
  overridable: boolean;
  /** What to do instead when it cannot be overridden here. */
  hint: string | null;
};

const NOT_OVERRIDABLE_HINT: Partial<Record<SuppressionReason, string>> = {
  EMERGENCY_STOP: "Turn the emergency stop off in Settings › Notifications › Sending safeguards first.",
  INACTIVE_ACCOUNT: "The recipient's account is disabled. Re-enable it or send to another address.",
  TOO_MANY_RECIPIENTS: "Send to fewer recipients at once.",
  SAFEGUARD_UNAVAILABLE: "Try again in a moment.",
};

export const NOT_YOURS_HINT = "An administrator or operations manager can send it anyway.";

export function safeguardBlockFor(reason: SuppressionReason): SafeguardBlock {
  const overridable = isOverridableReason(reason);
  return {
    code: "SAFEGUARD_BLOCKED",
    reason,
    label: SUPPRESSION_REASON_LABEL[reason],
    overridable,
    hint: overridable ? null : NOT_OVERRIDABLE_HINT[reason] ?? null,
  };
}

/** Reads a refused send's `safeguard` block from a response body; null otherwise. */
export function readSafeguardBlock(body: unknown): SafeguardBlock | null {
  if (!body || typeof body !== "object") return null;
  const block = (body as { safeguard?: unknown }).safeguard;
  if (!block || typeof block !== "object") return null;
  const candidate = block as Partial<SafeguardBlock>;
  if (candidate.code !== "SAFEGUARD_BLOCKED" || !isSuppressionReason(candidate.reason)) return null;
  const known = safeguardBlockFor(candidate.reason);
  // The server says whether this person may override; never more than the reason allows.
  if (candidate.overridable === true || !known.overridable) return known;
  return { ...known, overridable: false, hint: NOT_YOURS_HINT };
}

/** The request field a screen sends after the person confirmed "Send anyway". */
export type SafeguardOverrideRequest = { reasons: OverridableReason[] };

export function overrideRequestFor(block: SafeguardBlock): SafeguardOverrideRequest | null {
  return isOverridableReason(block.reason) ? { reasons: [block.reason] } : null;
}

/** The overridable reasons a request body names (anything else is ignored). */
export function overrideReasonsFrom(body: unknown): OverridableReason[] {
  if (!body || typeof body !== "object") return [];
  const field = (body as { safeguardOverride?: unknown }).safeguardOverride;
  if (!field || typeof field !== "object") return [];
  const reasons = (field as { reasons?: unknown }).reasons;
  if (!Array.isArray(reasons)) return [];
  return Array.from(new Set(reasons.filter(isOverridableReason)));
}

export const OVERRIDE_REASON_PREFIX = "OVERRIDDEN:";

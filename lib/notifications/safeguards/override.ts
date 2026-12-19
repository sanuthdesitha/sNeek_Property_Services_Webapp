import "server-only";
/**
 * Manual-send overrides, server side (see override-shared.ts for the rules).
 *
 * A route reads the override from its request body with the live session it
 * has just checked: only a signed-in ADMIN or OPS_MANAGER acting as
 * themselves may override (never while "viewing as" someone else, so the
 * override is recorded under the person who really pressed the button).
 * A refused send answers 409 with the reason and whether it can be
 * overridden, so the screen can ask "Send anyway?".
 */
import { Role } from "@prisma/client";
import { NextResponse } from "next/server";
import { notSentText, type SuppressionReason } from "./config";
import { NOT_YOURS_HINT, overrideReasonsFrom, safeguardBlockFor, type OverridableReason, type SafeguardBlock } from "./override-shared";

/** The override a producer passes to the gate in SafeguardMeta. */
export type SafeguardOverride = { actorUserId: string; reasons: readonly OverridableReason[] };

type OverrideSession = {
  user: { id: string; role?: string | null };
  impersonation?: unknown;
};

const OVERRIDE_ROLES: ReadonlySet<string> = new Set([Role.ADMIN, Role.OPS_MANAGER]);

/** May this session override a safeguard on a manual send? */
export function canOverrideSafeguards(session: OverrideSession): boolean {
  return Boolean(session.user.id) && OVERRIDE_ROLES.has(String(session.user.role ?? "")) && !session.impersonation;
}

/**
 * The override a request asks for, if the session may give it. Returns null
 * when nothing overridable was asked for or the session may not override.
 */
export function readSafeguardOverride(body: unknown, session: OverrideSession): SafeguardOverride | null {
  const reasons = overrideReasonsFrom(body);
  if (reasons.length === 0 || !canOverrideSafeguards(session)) return null;
  return { actorUserId: session.user.id, reasons };
}

export type SafeguardRefusalBody = { error: string; safeguard: SafeguardBlock };

/**
 * The body of a manual send a safeguard stopped. `canOverride`: whether the
 * person who pressed send could override (canOverrideSafeguards), so
 * "Send anyway" is only offered to someone who could actually give it.
 */
export function safeguardRefusalBody(reason: SuppressionReason, canOverride: boolean): SafeguardRefusalBody {
  const block = safeguardBlockFor(reason);
  if (!block.overridable || canOverride) return { error: notSentText(reason), safeguard: block };
  return { error: notSentText(reason), safeguard: { ...block, overridable: false, hint: NOT_YOURS_HINT } };
}

export function safeguardRefusalResponse(reason: SuppressionReason, session: OverrideSession): NextResponse {
  return NextResponse.json(safeguardRefusalBody(reason, canOverrideSafeguards(session)), { status: 409 });
}

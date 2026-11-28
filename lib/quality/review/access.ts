import "server-only";
/**
 * The live gate of the "Needs review" routes (pilot "Review flags and Needs
 * review list"): ADMIN or OPS_MANAGER through requireRole, which also checks
 * the operations manager's Quality pack for this path on every request
 * (enforceOpsRequest; ADMIN is independent of packs), and the pilot decided
 * now. Deciding needs the Quality pack at manage and is refused while testing
 * as someone.
 */
import { Role } from "@prisma/client";
import { requireRole } from "@/lib/auth/session";
import { loadPilotState } from "@/lib/pilots/state";
import type { PilotSetting } from "@/lib/pilots/registry";
import { getOpsAccess } from "@/lib/rbac/ops-access";
import { opsLevelAllows } from "@/lib/rbac/ops-catalog";

export class ReviewPilotOffError extends Error {}

/** The pilot's setting when it is on for anyone (readable and not Off); null otherwise, including when it cannot be read. */
export async function reviewFlagsSetting(): Promise<PilotSetting | null> {
  let state: Awaited<ReturnType<typeof loadPilotState>>;
  try {
    state = await loadPilotState();
  } catch (error) {
    console.error("[review-flags] pilot state could not be read; counts as off", error);
    return null;
  }
  if (!state.readable || state.unreadable.includes("review-flags")) return null;
  const setting = state.pilots["review-flags"];
  return setting.mode === "OFF" ? null : setting;
}

export type ReviewViewer = {
  session: Awaited<ReturnType<typeof requireRole>>;
  setting: PilotSetting;
  canDecide: boolean;
};

export async function requireReviewViewer(): Promise<ReviewViewer> {
  const session = await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
  const setting = await reviewFlagsSetting();
  if (!setting) throw new ReviewPilotOffError();
  const levels = await getOpsAccess(session.user);
  const canDecide = !session.impersonation && (!levels || opsLevelAllows(levels.quality, "POST"));
  return { session, setting, canDecide };
}

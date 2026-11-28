import { Role } from "@prisma/client";
import { requireRole } from "@/lib/auth/session";
import { getAppSettings } from "@/lib/settings";
import { getOpsAccess } from "@/lib/rbac/ops-access";
import { canUseOpsPath, opsLevelAllows } from "@/lib/rbac/ops-catalog";
import { qualityHubAccess } from "@/lib/quality/hub-access";
import { QualityHub } from "@/components/v2/admin/quality/hub/quality-hub";
import { isPilotOn } from "@/lib/pilots/state";
import { registerCanLog } from "@/lib/quality/register/access";
import { reviewFlagsSetting } from "@/lib/quality/review/access";

export const metadata = { title: "Quality · Estate admin" };
export const dynamic = "force-dynamic";

/**
 * Quality hub: review queue, issues, cleaners, inspectors, categories and
 * coaching on one page with one period and one filter set (URL state).
 * /quality/issues, /quality/accountability and /quality/qa-performance
 * redirect to their tabs; /quality/[assignmentId] (inspection) is unchanged.
 *
 * Access is what each old page allowed: ADMIN and OPS_MANAGER see every tab;
 * a QA inspector (who could read the QA issue register) sees the Issues tab
 * only, read-only. An operations manager whose quality pack is read-only
 * also sees no actions, since the action endpoints would refuse them. The
 * Coaching tab is hidden when its endpoints (coaching records, cleaner list)
 * would refuse the manager, and "Review bonus" / "Propose bonus" when
 * payroll would (the bonus proposal route re-checks on the server).
 * "Laundry team and suppliers" reads through the quality pack; its link to
 * Laundry statistics shows only when the laundry pack allows that page.
 * "All issues" (pilot "All issues register") shows for ADMIN and OPS_MANAGER
 * where the pilot is on for them; its route re-checks everything.
 * "Needs review" (pilot "Review flags and Needs review list") shows for ADMIN
 * and OPS_MANAGER (Quality pack) while that pilot is not Off; its route
 * re-checks the role, pack and pilot on every call.
 */
export default async function AdminQualityPage() {
  const session = await requireRole([Role.ADMIN, Role.OPS_MANAGER, Role.QA_INSPECTOR]);
  const role = session.user.role;
  const isManager = role === Role.ADMIN || role === Role.OPS_MANAGER;
  const levels = isManager ? await getOpsAccess(session.user) : null;
  const canManage = isManager && (!levels || opsLevelAllows(levels.quality, "PATCH"));
  const access = qualityHubAccess(levels ?? null, canManage);
  const settings = await getAppSettings().catch(() => null);
  const deduction = settings?.accountability.scoring.falseConfirmationExtraDeduction;
  // "All issues" (pilot "All issues register"): off = the hub exactly as before.
  const registerVisible = isManager && (await isPilotOn("issues-register", { userId: session.user.id }));
  // "Needs review" (pilot "Review flags and Needs review list"): off = no tab and nothing computed.
  const needsReviewVisible = isManager && (await reviewFlagsSetting()) !== null;

  return (
    <QualityHub
      context={{
        canManage,
        inspectorView: !isManager,
        coaching: isManager ? access.coaching : { visible: false, canManage: false, fullPageLink: false },
        canDecideBonus: isManager && access.canDecideBonus,
        canProposeBonus: isManager && access.canProposeBonus,
        timeZone: settings?.timezone || "Australia/Sydney",
        falseConfirmationDeduction: typeof deduction === "number" ? deduction : null,
        laundryStatsLink: isManager && (!levels || canUseOpsPath(levels, "/v2/admin/laundry/stats")),
        register: { visible: registerVisible, canLog: registerVisible && !session.impersonation && registerCanLog(levels) },
        needsReview: { visible: needsReviewVisible },
      }}
    />
  );
}

import Link from "next/link";
import { Role } from "@prisma/client";
import { requireRole } from "@/lib/auth/session";
import { getAppSettings } from "@/lib/settings";
import { EButton, EPageHeader } from "@/components/v2/ui/primitives";
import { ReviewFlagSettingsForm } from "@/components/v2/admin/settings/review-flag-settings";

export const metadata = { title: "Review flags · Estate admin" };
export const dynamic = "force-dynamic";

/**
 * Settings › Cleaners & quality › Review flags (pilot "Review flags and Needs
 * review list", 2026-11-28). Administrators change the thresholds; operations
 * managers with the Quality settings pack view them. The API re-checks.
 */
export default async function ReviewFlagsSettingsPage() {
  await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
  const settings = await getAppSettings().catch(() => null);
  return (
    <div className="min-w-0 space-y-5">
      <EPageHeader
        eyebrow="Settings › Cleaners & quality"
        title="Review flags"
        description="When a submitted job goes on Quality › Needs review. Flags only ask the office to look: they never block a job, change pay or status, or raise a QA issue, and cleaners do not see them."
        actions={<EButton asChild variant="outline" size="sm"><Link href="/v2/admin/settings">Back to settings</Link></EButton>}
      />
      <ReviewFlagSettingsForm timeZone={settings?.timezone ?? "Australia/Sydney"} />
    </div>
  );
}

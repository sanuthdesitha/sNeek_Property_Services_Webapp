import Link from "next/link";
import { Role } from "@prisma/client";
import { requireRole } from "@/lib/auth/session";
import { getAppSettings } from "@/lib/settings";
import { EButton, EPageHeader } from "@/components/v2/ui/primitives";
import { SystemMaintenanceSettings } from "@/components/v2/admin/settings/system-maintenance";

export const metadata = { title: "Maintenance mode · Estate admin" };
export const dynamic = "force-dynamic";

/**
 * Settings › System › Maintenance mode (build brief feature 3, 2026-12-20).
 * Administrators only; the API re-checks the live role on every change.
 */
export default async function MaintenanceModePage() {
  await requireRole([Role.ADMIN]);
  const settings = await getAppSettings().catch(() => null);
  return (
    <div className="min-w-0 space-y-5">
      <EPageHeader
        eyebrow="Settings › System"
        title="Maintenance mode"
        description="Close the whole system for everyone except administrators, with a message from the office. Work not yet sent from phones waits and sends once it is off."
        actions={<EButton asChild variant="outline" size="sm"><Link href="/v2/admin/settings?tab=audit">Back to settings</Link></EButton>}
      />
      <SystemMaintenanceSettings timezone={settings?.timezone ?? "Australia/Sydney"} />
    </div>
  );
}

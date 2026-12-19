import Link from "next/link";
import { Role } from "@prisma/client";
import { requireRole } from "@/lib/auth/session";
import { EButton, EPageHeader } from "@/components/v2/ui/primitives";
import { CleaningFocusWorkspace } from "@/components/v2/admin/settings/cleaning-focus-workspace";

export const metadata = { title: "Cleaning focus · Estate admin" };
export const dynamic = "force-dynamic";

/**
 * Settings › Cleaners & quality › Cleaning focus (pilot "Cleaning focus",
 * 2026-11-30). Placed in the shared settings catalog beside Review flags and
 * Property reminder rules: it is a standing instruction to cleaners that the
 * office plans ahead, not a review queue, so it is not a Quality hub tab.
 * ADMIN, and OPS_MANAGER with the Quality settings pack (read to view, manage
 * to add or change). The API re-checks.
 */
export default async function CleaningFocusSettingsPage() {
  await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
  return (
    <div className="min-w-0 space-y-5">
      <EPageHeader
        eyebrow="Settings › Cleaners & quality"
        title="Cleaning focus"
        description="One extra area to clean for a week or two at the properties and job types you choose (Airbnb turnovers by default), rotated so untouched areas get done in turn. Cleaners see it on Today as a priority beside their matching jobs and add proof in Wrap up. Nobody is emailed or texted, clients see nothing, and pay and job status do not change."
        actions={<EButton asChild variant="outline" size="sm"><Link href="/v2/admin/settings">Back to settings</Link></EButton>}
      />
      <CleaningFocusWorkspace />
    </div>
  );
}

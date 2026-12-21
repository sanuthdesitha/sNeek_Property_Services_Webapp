import Link from "next/link";
import { Role } from "@prisma/client";
import { requireRole } from "@/lib/auth/session";
import { EButton, EPageHeader } from "@/components/v2/ui/primitives";
import { CupboardTypesSettings } from "@/components/v2/admin/settings/cupboard-types";

export const metadata = { title: "Cupboard types · Estate admin" };
export const dynamic = "force-dynamic";

/**
 * Settings › Operations › Cupboard types (build brief feature 1, 2026-12-20).
 * Office staff; changes need the Cupboard view pilot (the API re-checks).
 */
export default async function CupboardTypesPage() {
  await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
  return (
    <div className="min-w-0 space-y-5">
      <EPageHeader
        eyebrow="Settings › Operations"
        title="Cupboard types"
        description="The stock cupboards used at properties: outside size and levels from the top. Each property picks one on its Stock tab and places its items on the levels."
        actions={<EButton asChild variant="outline" size="sm"><Link href="/v2/admin/settings">Back to settings</Link></EButton>}
      />
      <CupboardTypesSettings />
    </div>
  );
}

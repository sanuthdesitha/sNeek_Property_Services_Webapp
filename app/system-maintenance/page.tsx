import "@/app/v2/estate.css";
import { getSession } from "@/lib/auth/session";
import { getAppSettings } from "@/lib/settings";
import { maintenanceBanner } from "@/lib/maintenance/system-maintenance";
import { MaintenanceWaiting } from "@/components/shared/maintenance-waiting";

export const metadata = { title: "Maintenance", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

/**
 * What everyone except administrators sees while maintenance mode is on (build
 * brief feature 3; redesigned 2026-12-20). The request gate shows this page in
 * place of the page asked for, so the address stays the same and the page can
 * reopen it once maintenance is over. Visited directly while maintenance is
 * off, it says so. `?preview=1` shows an administrator the closed page with
 * the saved message, without checking or reopening anything.
 */
export default async function SystemMaintenancePage({ searchParams }: { searchParams?: { preview?: string } }) {
  const [banner, settings] = await Promise.all([maintenanceBanner(), getAppSettings().catch(() => null)]);
  const timezone = settings?.timezone ?? "Australia/Sydney";
  let preview = false;
  if (searchParams?.preview === "1" && !banner.enforcing) {
    const session = await getSession().catch(() => null);
    preview = session?.user?.role === "ADMIN";
  }
  const closed = banner.enforcing || preview;
  return (
    <MaintenanceWaiting
      key={preview ? "preview" : "live"}
      initial={{ closed, message: closed ? banner.message : null, expectedBackAt: banner.enforcing ? banner.expectedBackAt : null }}
      timezone={timezone}
      preview={preview}
    />
  );
}

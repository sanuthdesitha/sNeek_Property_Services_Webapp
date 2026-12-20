import "@/app/v2/estate.css";
import Link from "next/link";
import { maintenanceBanner } from "@/lib/maintenance/system-maintenance";
import { EButton } from "@/components/v2/ui/primitives";

export const metadata = { title: "Maintenance", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

/**
 * What everyone except administrators sees while maintenance mode is on (build
 * brief feature 3). The request gate shows this page in place of the page
 * asked for, so the address stays the same and reloading after maintenance
 * opens the right page. Visited directly while maintenance is off, it says so.
 */
export default async function SystemMaintenancePage() {
  const { enforcing, message } = await maintenanceBanner();
  return (
    <div data-skin="estate" className="min-h-screen bg-[hsl(var(--e-background))] text-[hsl(var(--e-foreground))]">
      <main className="mx-auto max-w-[36rem] space-y-4 px-4 py-16">
        <p className="text-[0.75rem] font-[600] uppercase tracking-[0.12em] text-[hsl(var(--e-muted-foreground))]">sNeek</p>
        {enforcing ? (
          <>
            <h1 className="text-[1.5rem] font-[650]">Down for maintenance</h1>
            <p className="whitespace-pre-line text-[0.9375rem] [overflow-wrap:anywhere]">{message}</p>
            <p className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">
              Photos and answers you have not sent yet stay on this device and send once we are back. Keep this page open or try again in a few minutes.
            </p>
          </>
        ) : (
          <>
            <h1 className="text-[1.5rem] font-[650]">sNeek is open</h1>
            <p className="text-[0.9375rem]">Maintenance has finished.</p>
          </>
        )}
        <div className="flex flex-wrap gap-2">
          <EButton asChild variant="outline" size="sm"><Link href="/login">Sign in</Link></EButton>
        </div>
      </main>
    </div>
  );
}

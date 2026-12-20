import Link from "next/link";

/**
 * Shown to administrators while maintenance mode is on (build brief feature 3):
 * everyone else is seeing the maintenance message, so they know it is still on.
 */
export function MaintenanceStrip() {
  return (
    <div role="note" aria-label="Maintenance mode is on" className="w-full bg-red-700 px-4 py-1.5 text-center text-[0.8125rem] font-[600] text-white">
      Maintenance mode is on: only administrators can use the system.{" "}
      <Link href="/v2/admin/settings/maintenance" className="underline">Turn it off</Link>
    </div>
  );
}

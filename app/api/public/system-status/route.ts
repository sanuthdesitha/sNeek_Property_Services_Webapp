/**
 * Whether sNeek is closed for maintenance (brief feature 3), for the
 * maintenance page's 30-second check. Always reachable: the request gate
 * lists it as open. Public: it says only what the maintenance page already
 * shows everyone (closed or not, the office's message, the expected-back time).
 */
import { NextResponse } from "next/server";
import { maintenanceBanner } from "@/lib/maintenance/system-maintenance";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const banner = await maintenanceBanner();
  return NextResponse.json(
    {
      closed: banner.enforcing,
      message: banner.enforcing ? banner.message : null,
      expectedBackAt: banner.enforcing ? banner.expectedBackAt : null,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireRole } from "@/lib/auth/session";
import { Role } from "@prisma/client";
import { getAppSettings } from "@/lib/settings";
import { isLaundryOfficeRole } from "@/lib/laundry/teams";

/** What a laundry or cleaner login may know about a supplier: who, not what it costs. */
type LaundryOptionSupplier = {
  id: string;
  name: string;
  avgTurnaround: number | null;
  /** Office roles only (security review 2026-12-14): supplier cost is not field information. */
  pricePerKg?: number | null;
};

export async function GET() {
  try {
    const session = await requireRole([Role.ADMIN, Role.OPS_MANAGER, Role.LAUNDRY, Role.CLEANER]);
    const settings = await getAppSettings();
    // Scoped by the role being ACTED AS (requireRole resolved it), so a
    // laundry driver who also holds another hat still gets no supplier cost.
    const includeCost = isLaundryOfficeRole(session.user.role);
    const rows = await db.laundrySupplier.findMany({
      where: { isActive: true },
      orderBy: [{ name: "asc" }],
      select: {
        id: true,
        name: true,
        avgTurnaround: true,
        pricePerKg: true,
      },
    });
    const suppliers: LaundryOptionSupplier[] = rows.map((row) => ({
      id: row.id,
      name: row.name,
      avgTurnaround: row.avgTurnaround ?? null,
      ...(includeCost ? { pricePerKg: row.pricePerKg ?? null } : {}),
    }));
    return NextResponse.json({
      bagLocationOptions: settings.laundryBagLocationOptions,
      dropoffLocationOptions: settings.laundryDropoffLocationOptions,
      portalVisibility: settings.laundryPortalVisibility,
      operations: settings.laundryOperations,
      branding: {
        companyName: settings.companyName,
        logoUrl: settings.logoUrl,
      },
      viewerName: session.user.name ?? session.user.email ?? "Laundry Team",
      timezone: settings.timezone || "Australia/Sydney",
      suppliers,
    });
  } catch (err: any) {
    const status = err.message === "UNAUTHORIZED" ? 401 : err.message === "FORBIDDEN" ? 403 : 400;
    return NextResponse.json({ error: err.message }, { status });
  }
}

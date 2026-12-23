import { NextRequest, NextResponse } from "next/server";
import { Role } from "@prisma/client";
import { requireRole } from "@/lib/auth/session";
import { listLaundryInvoicesForOffice, OFFICE_LAUNDRY_FILTERS, type OfficeLaundryFilter } from "@/lib/laundry/laundry-invoices";

/** The office's laundry invoice list (Invoices and payments › Laundry invoices). Finance pack for operations managers. */
export async function GET(req: NextRequest) {
  try {
    await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    const raw = new URL(req.url).searchParams.get("status") ?? "SUBMITTED";
    const filter = (OFFICE_LAUNDRY_FILTERS as readonly string[]).includes(raw) ? (raw as OfficeLaundryFilter) : "SUBMITTED";
    return NextResponse.json(await listLaundryInvoicesForOffice(filter));
  } catch (err: any) {
    const status = err?.message === "UNAUTHORIZED" ? 401 : err?.message === "FORBIDDEN" ? 403 : 500;
    return NextResponse.json({ error: status === 500 ? "Could not load laundry invoices." : "Not allowed." }, { status });
  }
}

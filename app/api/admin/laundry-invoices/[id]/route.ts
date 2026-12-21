import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { Role } from "@prisma/client";
import { requireRole } from "@/lib/auth/session";
import { decideLaundryInvoice, getLaundryInvoiceForOffice } from "@/lib/laundry/laundry-invoices";

function denied(err: any) {
  const status = err?.message === "UNAUTHORIZED" ? 401 : err?.message === "FORBIDDEN" ? 403 : 500;
  return NextResponse.json({ error: status === 500 ? "Could not update this invoice." : "Not allowed." }, { status });
}

/** One laundry invoice with each line checked against the run as recorded now. */
export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  try {
    await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    const detail = await getLaundryInvoiceForOffice(params.id);
    if (!detail) return NextResponse.json({ error: "Invoice not found." }, { status: 404 });
    return NextResponse.json(detail);
  } catch (err) {
    return denied(err);
  }
}

const decisionSchema = z.object({
  action: z.enum(["approve", "return", "pay"]),
  expectedStatus: z.enum(["SUBMITTED", "APPROVED", "RETURNED", "PAID"]),
  note: z.string().max(1000).optional(),
  confirmMismatch: z.boolean().optional(),
  paidDay: z.string().date().optional(),
  reference: z.string().max(120).optional(),
});

/** Approve and record payment: administrators. Send back: also operations managers with finance. */
export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const session = await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    const parsed = decisionSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Check the details and try again." }, { status: 400 });
    const result = await decideLaundryInvoice({
      id: params.id,
      ...parsed.data,
      actor: { id: session.user.id, isAdmin: session.user.role === Role.ADMIN },
    });
    if (!result.ok) {
      return NextResponse.json(
        { error: result.reason, ...("mismatchCount" in result ? { mismatchCount: result.mismatchCount } : {}) },
        { status: result.status },
      );
    }
    return NextResponse.json({ status: result.status });
  } catch (err) {
    return denied(err);
  }
}

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { Role } from "@prisma/client";
import { requireRole } from "@/lib/auth/session";
import { getAppSettings } from "@/lib/settings";
import { isLaundryModuleEnabled } from "@/lib/portal-access";
import { getLaundryInvoiceDraft, sendLaundryInvoice } from "@/lib/laundry/laundry-invoices";

/**
 * The laundry team's invoices to the office (2026-12-21). Only someone acting
 * as LAUNDRY sends one, never while an administrator is testing as them, and
 * only while the laundry "invoices" module is on.
 */
async function requireSender() {
  const session = await requireRole([Role.LAUNDRY]);
  if (session.user.role !== Role.LAUNDRY) throw new Error("FORBIDDEN");
  const settings = await getAppSettings();
  if (!isLaundryModuleEnabled(settings, "invoices")) throw new Error("MODULE_OFF");
  return session;
}

function failure(err: unknown) {
  const message = err instanceof Error ? err.message : "";
  if (message === "UNAUTHORIZED") return NextResponse.json({ error: "Sign in again." }, { status: 401 });
  if (message === "FORBIDDEN") return NextResponse.json({ error: "Only the laundry team sends laundry invoices." }, { status: 403 });
  if (message === "MODULE_OFF") return NextResponse.json({ error: "Invoices are not available for laundry users." }, { status: 403 });
  return NextResponse.json({ error: "Could not load laundry invoices." }, { status: 500 });
}

export async function GET(req: NextRequest) {
  try {
    const session = await requireSender();
    const { searchParams } = new URL(req.url);
    const draft = await getLaundryInvoiceDraft({
      senderId: session.user.id,
      startDay: searchParams.get("startDay") ?? undefined,
      endDay: searchParams.get("endDay") ?? undefined,
    });
    if ("ok" in draft) return NextResponse.json({ error: draft.reason }, { status: draft.status });
    return NextResponse.json(draft);
  } catch (err) {
    return failure(err);
  }
}

const sendSchema = z.object({
  startDay: z.string().date(),
  endDay: z.string().date(),
  taskIds: z.array(z.string().trim().min(1)).min(1).max(2000),
  expectedTotal: z.number().finite().nonnegative(),
  requestKey: z.string().trim().min(8).max(120),
});

export async function POST(req: NextRequest) {
  try {
    const session = await requireSender();
    if (session.impersonation) {
      return NextResponse.json({ error: "You are testing as this person. Invoices are sent only by them." }, { status: 403 });
    }
    const parsed = sendSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Check the invoice again before sending." }, { status: 400 });
    const result = await sendLaundryInvoice({
      sender: { id: session.user.id, name: session.user.name?.trim() || session.user.email || "Laundry" },
      ...parsed.data,
    });
    if (!result.ok) return NextResponse.json({ error: result.reason }, { status: result.status });
    return NextResponse.json({ invoice: result.invoice, replay: result.replay }, { status: result.replay ? 200 : 201 });
  } catch (err) {
    return failure(err);
  }
}

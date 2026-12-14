import { NextRequest, NextResponse } from "next/server";
import { NotificationChannel, NotificationStatus, Role } from "@prisma/client";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { db } from "@/lib/db";
import {
  buildShoppingRunClientReimbursementHtml,
  getShoppingRunBillingContextById,
  renderShoppingRunPdf,
  updateShoppingRunByAdmin,
} from "@/lib/inventory/shopping-runs";
import { getAppSettings } from "@/lib/settings";
import { sendEmailDetailed } from "@/lib/notifications/email";
import { loadNotificationWording } from "@/lib/notifications/wording/render";
import { loadAttachmentBytes, type AttachmentLimits } from "@/lib/uploads/stored-attachment";
import { SINGLE_UPLOAD_MAX_PHOTO_OR_DOCUMENT_BYTES } from "@/lib/uploads/video-limits";

/** One receipt photo or PDF: the upload limit for photos and documents. */
const RECEIPT_LIMITS: AttachmentLimits = {
  maxBytes: SINGLE_UPLOAD_MAX_PHOTO_OR_DOCUMENT_BYTES,
  timeoutMs: 15_000,
  acceptKinds: ["image", "file"],
};

const schema = z.object({
  to: z.union([z.string().trim().email(), z.array(z.string().trim().email()).min(1)]),
  clientId: z.string().optional().nullable(),
  subject: z.string().trim().max(200).optional(),
});

export async function POST(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    const body = schema.parse(await req.json().catch(() => ({})));
    const run = await getShoppingRunBillingContextById(params.id);
    if (!run) {
      return NextResponse.json({ error: "Shopping run not found." }, { status: 404 });
    }

    const allocation =
      run.clientAllocations.find((row) => row.clientId === (body.clientId ?? null)) ??
      (body.clientId ? null : run.clientAllocations[0] ?? null);
    if (!allocation) {
      return NextResponse.json({ error: "Client allocation not found." }, { status: 404 });
    }

    const settings = await getAppSettings();
    const html = buildShoppingRunClientReimbursementHtml({
      companyName: settings.companyName,
      logoUrl: settings.logoUrl,
      run,
      clientAllocation: allocation,
    });
    let pdf: Buffer;
    try {
      pdf = await renderShoppingRunPdf(html);
    } catch {
      return NextResponse.json(
        { error: "PDF generation failed. Ensure Playwright browsers are installed." },
        { status: 500 }
      );
    }

    // Receipts are read from storage by their upload key; the saved URL is
    // never requested (security review 2026-12-14). A receipt that cannot be
    // attached is reported back, not silently dropped.
    const receiptAttachments: Array<{ filename: string; content: Buffer }> = [];
    const skippedReceipts: Array<{ filename: string; reason: string }> = [];
    for (const receipt of run.payment.receipts) {
      const filename = receipt.name || receipt.key.split("/").pop() || "receipt";
      const loaded = await loadAttachmentBytes(receipt, RECEIPT_LIMITS);
      if (loaded.ok) receiptAttachments.push({ filename, content: loaded.bytes });
      else skippedReceipts.push({ filename, reason: loaded.reason });
    }

    const to = Array.isArray(body.to) ? body.to : [body.to];
    const reimbursementEmail = (await loadNotificationWording("stock.shopping_and_orders")).render("reimbursement", "EMAIL", {
      clientName: allocation.clientName,
      runName: run.name,
      amount: `$${allocation.actualAmount.toFixed(2)}`,
      receiptCount: run.payment.receipts.length,
    });
    const subject = body.subject?.trim() || reimbursementEmail.subject;
    const emailResult = await sendEmailDetailed({
      to,
      subject,
      html: reimbursementEmail.html,
      attachments: [
        {
          filename: `shopping-reimbursement-${run.id}.pdf`,
          content: pdf,
        },
        ...receiptAttachments,
      ],
    });

    await db.notification.create({
      data: {
        channel: NotificationChannel.EMAIL,
        subject,
        body: `Shopping reimbursement email for run ${run.id} sent to ${to.join(", ")}`,
        status: emailResult.ok ? NotificationStatus.SENT : NotificationStatus.FAILED,
        sentAt: emailResult.ok ? new Date() : undefined,
        errorMsg: emailResult.ok ? undefined : emailResult.error ?? "Email provider failed.",
      },
    });

    if (!emailResult.ok) {
      return NextResponse.json(
        { error: emailResult.error ?? "Email provider failed to send reimbursement pack." },
        { status: 502 }
      );
    }

    await updateShoppingRunByAdmin({
      id: run.id,
      clientChargeStatus: allocation.requiresClientCharge ? "SENT" : run.clientChargeStatus,
      clientChargeSentAt: new Date().toISOString(),
    });

    return NextResponse.json({ ok: true, receiptsAttached: receiptAttachments.length, skippedReceipts });
  } catch (err: any) {
    const status =
      err.message === "UNAUTHORIZED" ? 401 : err.message === "FORBIDDEN" ? 403 : 400;
    return NextResponse.json({ error: err.message ?? "Email failed." }, { status });
  }
}

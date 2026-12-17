import { mobilePendingMarker } from "@/lib/notifications/mobile-outbox-marker";
import { NextRequest, NextResponse } from "next/server";
import { JobStatus, NotificationChannel, NotificationStatus, PayAdjustmentType, Role } from "@prisma/client";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { loadNotificationWording } from "@/lib/notifications/wording/render";
import { findForeignUploadKeys } from "@/lib/uploads/ownership-server";

const schema = z.object({
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().max(6000).default(""),
  amount: z.number().min(0),
  currency: z.string().trim().max(8).optional(),
  /** Photos or receipts the cleaner uploaded with the request (their own uploads only). */
  attachmentKeys: z.array(z.string().trim().min(1).max(300)).max(8).optional(),
});

export async function POST(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const session = await requireRole([Role.CLEANER]);
    const body = schema.parse(await req.json().catch(() => ({})));
    const foreignKeys = await findForeignUploadKeys({ keys: body.attachmentKeys ?? [], callerId: session.user.id });
    if (foreignKeys.length > 0) {
      return NextResponse.json({ error: "One of the photos was not uploaded by you. Remove it and add it again." }, { status: 403 });
    }
    const job = await db.job.findUnique({
      where: { id: params.id },
      select: {
        id: true,
        jobNumber: true,
        status: true,
        propertyId: true,
        assignments: {
          select: { userId: true, removedAt: true },
        },
        property: {
          select: { clientId: true, name: true, client: { select: { name: true } } },
        },
      },
    });
    if (!job) return NextResponse.json({ error: "Job not found." }, { status: 404 });
    if (job.status === JobStatus.UNASSIGNED || job.status === JobStatus.OFFERED) {
      return NextResponse.json(
        { error: "Extra payment requests are available only after the job is assigned." },
        { status: 400 }
      );
    }
    // Once the job is closed out its pay is settled through pay requests.
    if (job.status === JobStatus.COMPLETED || job.status === JobStatus.INVOICED) {
      return NextResponse.json(
        { error: "This job is already completed. Use a pay request for anything still owed." },
        { status: 409 }
      );
    }
    const activeAssignment = job.assignments.some(
      (assignment) => assignment.userId === session.user.id && !assignment.removedAt
    );
    if (!activeAssignment) {
      return NextResponse.json({ error: "You are not assigned to this job." }, { status: 403 });
    }

    const requestedAmount = Number(body.amount ?? 0);
    if (!Number.isFinite(requestedAmount) || requestedAmount <= 0) {
      return NextResponse.json({ error: "Requested amount must be greater than 0." }, { status: 400 });
    }

    // The title is stored on its own; the note is the cleaner's explanation
    // (2026-12-17: the title was repeated in the note).
    const cleanerNote = body.description.trim();
    const created = await db.cleanerPayAdjustment.create({
      data: {
        // Linked to the job it was raised from, and to that job's property, so
        // the request folds into the job's pay line and can follow the job onto
        // the client's invoice (2026-11-18: the property link was missing here).
        jobId: job.id,
        propertyId: job.propertyId,
        scope: "JOB",
        title: body.title,
        cleanerId: session.user.id,
        type: PayAdjustmentType.FIXED,
        requestedAmount,
        cleanerNote: cleanerNote || undefined,
        category: "SERVICE",
        attachmentKeys: body.attachmentKeys?.length ? body.attachmentKeys : undefined,
      },
      select: { id: true, requestedAmount: true },
    });

    const admins = await db.user.findMany({
      where: { role: { in: [Role.ADMIN, Role.OPS_MANAGER] }, isActive: true },
      select: { id: true },
    });
    if (admins.length > 0) {
      const extraPay = (await loadNotificationWording("office.cleaner_requests")).render("job-extra-pay", "INBOX", {
        propertyName: job.property.name,
        requestTitle: body.title,
        currency: (body.currency ?? "AUD").toUpperCase(),
        amount: requestedAmount.toFixed(2),
      });
      await db.notification.createMany({
        data: admins.map((recipient) => ({
          userId: recipient.id,
          jobId: job.id,
          externalId: mobilePendingMarker("approvals"),
          channel: NotificationChannel.PUSH,
          subject: extraPay.title,
          body: extraPay.body,
          status: NotificationStatus.SENT,
          sentAt: new Date(),
        })),
      });
    }
    await db.auditLog.create({
      data: {
        userId: session.user.id,
        jobId: job.id,
        action: "CLEANER_PAY_REQUEST_CREATED",
        entity: "CleanerPayAdjustment",
        entityId: created.id,
        after: {
          title: body.title,
          description: body.description,
          amount: requestedAmount,
          currency: body.currency ?? "AUD",
          routedTo: "PAY_REQUESTS_QUEUE",
        } as any,
      },
    });

    return NextResponse.json(
      {
        ok: true,
        payRequestId: created.id,
        jobNumber: job.jobNumber,
        routedTo: "PAY_REQUESTS_QUEUE",
        message:
          "Pay request sent to the office, linked to this job. Clients are not contacted directly from cleaner actions.",
      },
      { status: 201 }
    );
  } catch (err: any) {
    const status =
      err.message === "UNAUTHORIZED" ? 401 : err.message === "FORBIDDEN" ? 403 : 400;
    return NextResponse.json({ error: err.message ?? "Could not create approval request." }, { status });
  }
}

/**
 * The calling cleaner's own extra pay requests on this job (2026-12-17), so
 * the + sheet shows what was sent and where it stands. Only the cleaner's
 * rows: never another cleaner's, never the office's note or client billing.
 */
export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const session = await requireRole([Role.CLEANER]);
    const rows = await db.cleanerPayAdjustment.findMany({
      where: { jobId: params.id, cleanerId: session.user.id },
      select: {
        id: true,
        title: true,
        status: true,
        requestedAmount: true,
        approvedAmount: true,
        decisionMessage: true,
        requestedAt: true,
        reviewedAt: true,
      },
      orderBy: { requestedAt: "desc" },
      take: 50,
    });
    return NextResponse.json({ requests: rows }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err: any) {
    const status = err.message === "UNAUTHORIZED" ? 401 : err.message === "FORBIDDEN" ? 403 : 400;
    return NextResponse.json({ error: err.message ?? "Could not load requests." }, { status });
  }
}

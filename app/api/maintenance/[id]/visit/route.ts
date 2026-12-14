import { findForeignUploadKeys } from "@/lib/uploads/ownership-server";
import { FOREIGN_UPLOAD_CODE, FOREIGN_UPLOAD_MESSAGE } from "@/lib/uploads/ownership";
import { mobilePendingMarker } from "@/lib/notifications/mobile-outbox-marker";
import { NextRequest, NextResponse } from "next/server";
import { Role, MaintenanceOutcome, NotificationChannel, NotificationStatus } from "@prisma/client";
import { normalizeOutcomeInput, outcomeLabel } from "@/lib/maintenance/visit-outcomes";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { syncCaseFromMaintenance } from "@/lib/cases/damage-maintenance-sync";
import { getWorkerForUser, setMaintenanceVisitState, userIsAssignedWorker } from "@/lib/maintenance/workers";
import { loadNotificationWording } from "@/lib/notifications/wording/render";

const schema = z.object({
  event: z.enum(["EN_ROUTE", "ARRIVED", "CLOCK_IN", "START", "CLOCK_OUT", "COMPLETE"]),
  lat: z.number().nullable().optional(),
  lng: z.number().nullable().optional(),
  accuracy: z.number().nullable().optional(),
  // One of the five current outcomes, or an earlier value from a screen that
  // has not reloaded since the 2026-11-13 merge (mapped, original kept).
  outcome: z.string().trim().max(40).nullable().optional(),
  workerNote: z.string().trim().max(4000).nullable().optional(),
  issuesNote: z.string().trim().max(4000).nullable().optional(),
  finishPhotoKeys: z.array(z.string().trim().min(1)).max(40).nullable().optional(),
});

/**
 * A maintenance worker advances their visit (en route → arrived → clock in →
 * complete). Admin/ops can also drive it. On each step the contact person +
 * admins are notified so everyone can follow the visit.
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const session = await requireRole([Role.MAINTENANCE, Role.ADMIN, Role.OPS_MANAGER]);
    const isAdmin = session.user.role === Role.ADMIN || session.user.role === Role.OPS_MANAGER;
    if (!isAdmin && !(await userIsAssignedWorker(session.user.id, params.id))) {
      return NextResponse.json({ error: "Not your maintenance job." }, { status: 403 });
    }
    const body = schema.parse(await req.json());
    const normalizedOutcome = body.outcome ? normalizeOutcomeInput(body.outcome) : null;
    if (body.outcome && !normalizedOutcome) {
      return NextResponse.json({ error: "Choose one of the listed outcomes." }, { status: 400 });
    }
    if (body.finishPhotoKeys?.length) {
      const stored = await db.propertyMaintenanceItem.findUnique({ where: { id: params.id }, select: { finishPhotoKeys: true } });
      const knownKeys = Array.isArray(stored?.finishPhotoKeys)
        ? stored.finishPhotoKeys.filter((key: unknown): key is string => typeof key === "string")
        : [];
      const foreignPhotos = await findForeignUploadKeys({ keys: body.finishPhotoKeys, callerId: session.user.id, knownKeys });
      if (foreignPhotos.length > 0) {
        return NextResponse.json({ error: FOREIGN_UPLOAD_MESSAGE, code: FOREIGN_UPLOAD_CODE }, { status: 403 });
      }
    }
    const worker = await getWorkerForUser(session.user.id);

    const item = await setMaintenanceVisitState({
      itemId: params.id,
      workerId: worker?.id ?? null,
      event: body.event,
      lat: body.lat ?? null,
      lng: body.lng ?? null,
      accuracy: body.accuracy ?? null,
      outcome: normalizedOutcome ? MaintenanceOutcome[normalizedOutcome.outcome] : null,
      originalOutcome: normalizedOutcome?.original ?? null,
      workerNote: body.workerNote ?? null,
      issuesNote: body.issuesNote ?? null,
      finishPhotoKeys: body.finishPhotoKeys ?? null,
      userId: session.user.id,
    });

    if (body.event === "COMPLETE" || body.event === "START" || body.event === "CLOCK_IN" || body.event === "EN_ROUTE") {
      await syncCaseFromMaintenance({ itemId: params.id, status: item.status });
    }

    // Keep the contact person + admins/ops in the loop on every transition.
    try {
      const detail = await db.propertyMaintenanceItem.findUnique({
        where: { id: params.id },
        select: {
          title: true,
          contactPersonUserId: true,
          property: { select: { name: true } },
          assignedWorker: { select: { name: true } },
        },
      });
      const recipients = new Set<string>();
      if (detail?.contactPersonUserId) recipients.add(detail.contactPersonUserId);
      const admins = await db.user.findMany({
        where: { role: { in: [Role.ADMIN, Role.OPS_MANAGER] }, isActive: true },
        select: { id: true },
      });
      admins.forEach((a) => recipients.add(a.id));
      const label = body.event.replace(/_/g, " ").toLowerCase();
      const wording = await loadNotificationWording("office.field_alerts");
      const visitOutcome =
        body.event === "COMPLETE" && normalizedOutcome ? outcomeLabel(normalizedOutcome.outcome).toLowerCase() : "";
      const visit = wording.render("maintenance-visit", "INBOX", {
        event: label,
        workerName: detail?.assignedWorker?.name ?? "Worker",
        propertyName: detail?.property?.name ?? "property",
        itemTitle: detail?.title ?? "job",
        outcomeSuffix: wording.line("outcome-suffix", "INBOX", { outcome: visitOutcome }, Boolean(visitOutcome)),
      });
      if (recipients.size > 0) {
        await db.notification.createMany({
          data: Array.from(recipients).map((userId) => ({
            userId,
            externalId: mobilePendingMarker("cases"),
            channel: NotificationChannel.PUSH,
            subject: visit.title,
            body: visit.body,
            status: NotificationStatus.SENT,
            sentAt: new Date(),
          })),
        });
      }
    } catch {
      // best-effort
    }

    return NextResponse.json({ ok: true, item });
  } catch (err: any) {
    const status = err.message === "UNAUTHORIZED" ? 401 : err.message === "FORBIDDEN" ? 403 : 400;
    return NextResponse.json({ error: err.message }, { status });
  }
}

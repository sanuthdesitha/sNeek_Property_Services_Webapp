import { NextRequest, NextResponse } from "next/server";
import { QaAssignmentStatus, Role } from "@prisma/client";
import { requireRole } from "@/lib/auth/session";
import { qaAssignmentClaimableWhere, qaAssignmentOwnerWhere } from "@/lib/qa/ownership";
import { QaJobAccessError, isQaOffice, qaJobAccessErrorBody, requireQaJobAccess } from "@/lib/qa/job-access";
import { db } from "@/lib/db";
import { haversineMeters } from "@/lib/jobs/gps";
import { classifyCheckInLocation, resolveOnSiteRadius } from "@/lib/gps/distance";
import { OFF_SITE_REASON_CODES, isValidOffSiteReason } from "@/lib/gps/off-site-reasons";
import { assertNotSelfInspection } from "@/lib/qa/self-review";

const QA_ROLES = [Role.QA_INSPECTOR, Role.OPS_MANAGER, Role.ADMIN] as const;

function toNumber(value: unknown) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

/**
 * POST /api/qa/jobs/[id]/checkin — QA ARRIVAL check-in.
 *
 * Mirrors the cleaner GPS check-in (app/api/cleaner/jobs/[id]/gps-checkin):
 * the arrival stamp is IMMUTABLE. Re-entering the inspection later must never
 * overwrite the original coordinates, so an existing `checkInAt` short-circuits
 * with `{ preserved: true }`.
 *
 * `skippedReason` records a REMOTE review — the inspector could not physically
 * check in (desk review, gate access refused, GPS dead) and the review is
 * flagged accordingly. Either path auto-starts the on-site timer.
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const session = await requireRole([...QA_ROLES]);
    // ASSIGNED JOBS ONLY (lib/qa/job-access.ts).
    const viewer = { id: session.user.id, role: session.user.role, heldRoles: session.user.heldRoles };
    const office = isQaOffice(viewer);
    if (!office) await requireQaJobAccess(viewer, params.id, { rejectForeignActive: true });
    const body = (await req.json().catch(() => ({}))) as {
      lat?: unknown;
      lng?: unknown;
      accuracy?: unknown;
      skippedReason?: unknown;
      /** Coded reason, required when the fix is beyond the on-site radius. */
      reasonCode?: unknown;
    };
    const lat = toNumber(body.lat);
    const lng = toNumber(body.lng);
    const accuracy = toNumber(body.accuracy);
    const reasonCode = typeof body.reasonCode === "string" ? body.reasonCode : null;
    const skippedReason =
      typeof body.skippedReason === "string" && body.skippedReason.trim()
        ? body.skippedReason.trim().slice(0, 1000)
        : null;

    if (!skippedReason && (lat == null || lng == null)) {
      return NextResponse.json(
        { error: "GPS coordinates are required — or give a reason for reviewing remotely." },
        { status: 400 }
      );
    }

    // NOBODY INSPECTS THEIR OWN CLEAN. Guarded here as well as on pickup,
    // because each of these paths can create or claim an assignment on its own
    // and a rule enforced at only one entrance is not enforced.
    try {
      await assertNotSelfInspection(db, {
        jobId: params.id,
        candidateUserId: session.user.id,
        isSelf: true,
      });
    } catch (guardErr: any) {
      return NextResponse.json({ error: guardErr.message }, { status: 409 });
    }

    const job = await db.job.findUnique({
      where: { id: params.id },
      select: { id: true, property: { select: { name: true, latitude: true, longitude: true } } },
    });
    if (!job) return NextResponse.json({ error: "QA job not found." }, { status: 404 });

    const assignment = await db.qaAssignment.findFirst({
      where: {
        jobId: params.id,
        status: { in: [QaAssignmentStatus.OPEN, QaAssignmentStatus.ASSIGNED, QaAssignmentStatus.IN_PROGRESS] },
        ...(office ? qaAssignmentClaimableWhere(session.user.id) : qaAssignmentOwnerWhere(session.user.id)),
      },
      orderBy: { createdAt: "desc" },
    });
    // No assignment (ad-hoc admin review) — nothing to stamp; the inspection is
    // allowed to proceed and the client keeps a local timer.
    if (!assignment) {
      return NextResponse.json({ ok: true, persisted: false, remote: Boolean(skippedReason) });
    }

    // ARRIVAL IS IMMUTABLE — never overwrite an existing check-in.
    if (assignment.checkInAt) {
      return NextResponse.json({
        ok: true,
        preserved: true,
        checkInAt: assignment.checkInAt,
        checkInLat: assignment.checkInLat,
        checkInLng: assignment.checkInLng,
        checkInAccuracyM: assignment.checkInAccuracyM,
        checkInSkippedReason: assignment.checkInSkippedReason,
        distanceMeters:
          assignment.checkInLat != null &&
          assignment.checkInLng != null &&
          job.property?.latitude != null &&
          job.property?.longitude != null
            ? haversineMeters(
                assignment.checkInLat,
                assignment.checkInLng,
                job.property.latitude,
                job.property.longitude
              )
            : null,
      });
    }

    const propertyLat = toNumber(job.property?.latitude);
    const propertyLng = toNumber(job.property?.longitude);
    const distanceMeters =
      lat != null && lng != null && propertyLat != null && propertyLng != null
        ? haversineMeters(lat, lng, propertyLat, propertyLng)
        : null;

    // Same gate as the cleaner's check-in. QA already required coordinates OR a
    // skip reason — better than the cleaner side had — but it never compared the
    // distance it computed, so an inspector could "check in" from anywhere and
    // the record would read as an on-site inspection.
    const verdict = classifyCheckInLocation({
      distanceM: distanceMeters,
      accuracyM: accuracy,
      radiusM: (job.property as any)?.geofenceRadiusM ?? null,
    });
    if (verdict === "OFF_SITE" && !isValidOffSiteReason(reasonCode)) {
      return NextResponse.json(
        {
          error: "OFF_SITE_REASON_REQUIRED",
          message: `You're about ${Math.round(distanceMeters ?? 0)} m from ${
            job.property?.name ?? "the property"
          }. Tell us why you're inspecting from here.`,
          distanceMeters: distanceMeters == null ? null : Math.round(distanceMeters),
          radiusM: resolveOnSiteRadius((job.property as any)?.geofenceRadiusM ?? null),
          reasons: OFF_SITE_REASON_CODES,
        },
        { status: 409 }
      );
    }

    const now = new Date();
    const updated = await db.qaAssignment.update({
      where: { id: assignment.id },
      data: {
        checkInAt: now,
        checkInLat: lat ?? null,
        checkInLng: lng ?? null,
        checkInAccuracyM: accuracy ?? null,
        checkInSkippedReason: skippedReason,
        checkInReasonCode: verdict === "OFF_SITE" ? reasonCode : null,
        // Arrival starts the on-site clock (same semantics as the timer route).
        status: QaAssignmentStatus.IN_PROGRESS,
        pickedUpById: assignment.pickedUpById ?? session.user.id,
        pickedUpAt: assignment.pickedUpAt ?? now,
        onSiteStartedAt: assignment.onSiteStartedAt ?? now,
        onSiteEndedAt: null,
      },
    });

    await db.auditLog
      .create({
        data: {
          userId: session.user.id,
          jobId: params.id,
          action: skippedReason ? "QA_CHECKIN_REMOTE" : "QA_CHECKIN",
          entity: "QaAssignment",
          entityId: assignment.id,
          after: { lat, lng, accuracy, distanceMeters, skippedReason } as any,
        },
      })
      .catch(() => undefined);

    const lowAccuracy = accuracy != null && accuracy > 200;
    return NextResponse.json({
      ok: true,
      persisted: true,
      remote: Boolean(skippedReason),
      checkInAt: updated.checkInAt,
      onSiteStartedAt: updated.onSiteStartedAt,
      onSiteMinutes: updated.onSiteMinutes ?? 0,
      distanceMeters,
      accuracy,
      lowAccuracy,
      message: skippedReason
        ? "Remote review recorded — the inspection is flagged as reviewed off-site."
        : lowAccuracy
          ? `Checked in, but the GPS fix is only accurate to ±${Math.round(accuracy!)}m.`
          : distanceMeters != null
            ? `Checked in ${distanceMeters}m from the property.`
            : "Checked in.",
    });
  } catch (err: any) {
    if (err instanceof QaJobAccessError) return NextResponse.json(qaJobAccessErrorBody(err), { status: 403 });
    const status = err?.message === "UNAUTHORIZED" ? 401 : err?.message === "FORBIDDEN" ? 403 : 400;
    return NextResponse.json({ error: err?.message ?? "Could not record the QA check-in." }, { status });
  }
}

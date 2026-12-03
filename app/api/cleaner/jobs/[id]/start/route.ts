import { hasUnacceptedOriginalReworkOffer } from "@/lib/cleaner/rework-offer-guard";
import { mobilePendingMarker } from "@/lib/notifications/mobile-outbox-marker";
import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/session";
import { ActionReceiptError, withCleanerAction } from "@/lib/cleaner/action-receipt";
import {
  Role,
  JobStatus,
  NotificationChannel,
  NotificationStatus,
  JobAssignmentResponseStatus,
} from "@prisma/client";
import { z } from "zod";
import { format } from "date-fns";
import { toZonedTime } from "date-fns-tz";
import { getAppSettings } from "@/lib/settings";
import { listContinuationRequests } from "@/lib/jobs/continuation-requests";
import { sendClientJobNotification } from "@/lib/notifications/client-job-notifications";
import { parseJobInternalNotes, serializeJobInternalNotes } from "@/lib/jobs/meta";
import { loadNotificationWording } from "@/lib/notifications/wording/render";
import { LOCATION_NOTICE_REQUIRED, hasAcknowledgedLocationNotice } from "@/lib/gps/notice-server";
import { evaluateStartLocation, startLocationSchema, type StartLocationRecord } from "@/lib/gps/start-location";
import { sendCleanerSharingNotice, sendStartWithoutFixNotice } from "@/lib/notifications/location-sharing";
import { NO_FIX_LABEL, noFixErrorLabel } from "@/lib/gps/start-location";
import { ingestCleanerBatch } from "@/lib/gps/ingest-service";
import {
  buildStartBriefingAck,
  resolveStartBriefingItems,
  validateStartBriefingAck,
  checkIncomingAckVersion,
} from "@/lib/forms/start-briefing";
import { loadStartBriefingItems } from "@/lib/forms/start-briefing-load";
import { reminderSource } from "@/lib/pilots/gates";
import { recordReminderStart } from "@/lib/properties/reminders/load";
import type { ReminderItem } from "@/lib/properties/reminders/model";
import { isPilotOn } from "@/lib/pilots/state";
import { db as prisma } from "@/lib/db";
import {
  ACTIVE_JOB_IN_PROGRESS_MESSAGE,
  findOtherOpenLogs,
  toActiveJobConflict,
} from "@/lib/cleaner/active-job-conflict";

const schema = z.object({
  verificationDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  confirmChecklist: z.boolean().optional(),
  confirmOnSite: z.boolean().optional(),
  allowFutureStart: z.boolean().optional(),
  // Job-start accountability gate (Phase 2b): the cleaner confirmed the property
  // code and the correct laundry bag before clocking in.
  propertyCodeConfirmed: z.boolean().optional(),
  laundryBagConfirmed: z.boolean().optional(),
  /**
   * Start briefing (R2): the cleaner tapped through every item they must have
   * READ before the clock starts. Sent only on the first clock-in.
   */
  startBriefingAck: z
    .array(z.object({ itemId: z.string().trim().min(1), at: z.string().optional() }))
    .max(60)
    .optional(),
  /**
   * Fingerprint (`startBriefingHash`) of the briefing the cleaner was shown,
   * so an acknowledgement given before an admin edit cannot cover the edit.
   */
  startBriefingHash: z.string().trim().min(1).max(64).optional(),
  /**
   * Where THIS cleaner is as THIS clock segment starts (live location
   * 2026-11). Required for every start and resume — teammates included —
   * unless this cleaner tapped the property's tag on this job today.
   */
  startLocation: startLocationSchema.optional(),
});

export async function POST(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const session = await requireRole([Role.CLEANER]);
    const rawBody = await req.json().catch(() => ({}));
    const body = schema.parse(rawBody);
    const afterCommit: Array<() => Promise<unknown>> = [];
    const result = await withCleanerAction({ session, jobId: params.id, action: "start", requestId: req.headers.get("X-Cleaner-Action-Id"), draftIdentity: req.headers.get("X-Cleaner-Draft-Identity"), body: rawBody }, async db => {
    const run = async () => {
    const settings = await getAppSettings();

    // Verify this cleaner is assigned
    const assignment = await db.jobAssignment.findFirst({
      where: {
        jobId: params.id,
        userId: session.user.id,
        removedAt: null,
      },
      select: {
        id: true,
        responseStatus: true,
      },
    });
    if (!assignment)
      return NextResponse.json({ error: "Not assigned to this job" }, { status: 403 });

    const job = await db.job.findUnique({
      where: { id: params.id },
      select: {
        id: true,
        status: true,
        cleanSkipStatus: true,
        scheduledDate: true,
        jobType: true,
        isRework: true,
        reworkOfJobId: true,
        internalNotes: true,
        jobNumber: true,
        propertyId: true,
        property: {
          select: {
            name: true,
            laundryEnabled: true,
            laundryBagLabel: true,
            requireNfcCheckIn: true,
            latitude: true,
            longitude: true,
            geofenceRadiusM: true,
            // Automatic property reminders in the start briefing (live plants).
            features: true,
            client: { select: { showCleanerLiveLocation: true } },
          },
        },
      },
    });
    if (!job) {
      return NextResponse.json({ error: "Job not found" }, { status: 404 });
    }
    if (await hasUnacceptedOriginalReworkOffer(db, job, session.user.id)) {
      return NextResponse.json({ error: "Answer the QA rework offer before starting or changing this assignment.", code: "REWORK_OFFER_RESPONSE_REQUIRED" }, { status: 409 });
    }
    if (parseJobInternalNotes(job.internalNotes).isDraft) {
      return NextResponse.json({ error: "This job is a draft. Admin must publish it before work can start." }, { status: 409 });
    }
    if (job.cleanSkipStatus === "SKIPPED") return NextResponse.json({ error: "This clean has been skipped." }, { status: 409 });

    const lockedStatuses: JobStatus[] = [
      JobStatus.SUBMITTED,
      JobStatus.QA_REVIEW,
      JobStatus.COMPLETED,
      JobStatus.INVOICED,
    ];
    if (lockedStatuses.includes(job.status)) {
      return NextResponse.json(
        { error: "Job is already finished. Admin must move it back to ASSIGNED before restarting." },
        { status: 400 }
      );
    }

    if (job.status === JobStatus.WAITING_CONTINUATION_APPROVAL) {
      return NextResponse.json(
        { error: "A continuation request is pending admin decision for this job." },
        { status: 409 }
      );
    }

    const pendingContinuation = await listContinuationRequests({ jobId: params.id, status: "PENDING" });
    if (pendingContinuation.length > 0) {
      return NextResponse.json(
        { error: "A continuation request is pending admin decision for this job." },
        { status: 409 }
      );
    }

    const timezone = settings.timezone || "Australia/Sydney";
    let scheduledLocalDate = "";
    let todayLocalDate = "";
    try {
      scheduledLocalDate = format(toZonedTime(job.scheduledDate, timezone), "yyyy-MM-dd");
      todayLocalDate = format(toZonedTime(new Date(), timezone), "yyyy-MM-dd");
    } catch {
      scheduledLocalDate = format(toZonedTime(job.scheduledDate, "Australia/Sydney"), "yyyy-MM-dd");
      todayLocalDate = format(toZonedTime(new Date(), "Australia/Sydney"), "yyyy-MM-dd");
    }

    const isFutureDate = scheduledLocalDate > todayLocalDate;
    const hasPriorTimeLog = await db.timeLog.findFirst({
      where: { jobId: params.id, userId: session.user.id },
      select: { id: true },
    });
    const isFirstStartForCleaner = !hasPriorTimeLog;

    if (isFirstStartForCleaner && isFutureDate && !body.allowFutureStart) {
      return NextResponse.json(
        {
          code: "FUTURE_START_CONFIRMATION_REQUIRED",
          error: `This job is scheduled for ${scheduledLocalDate}. Starting it on ${todayLocalDate} can cause dispatch and reporting issues.`,
          scheduledDate: scheduledLocalDate,
          todayDate: todayLocalDate,
          timezone,
        },
        { status: 409 }
      );
    }

    // ── Tag-only clock-in (per property) ─────────────────────────────────────
    // Some properties are set to require a tap on their NFC tag before work
    // can start, which is how an owner enforces that the cleaner is physically
    // on the premises. Checked FIRST: there is no point asking someone to
    // confirm a property code for a job they cannot start at all.
    //
    // The scan itself is the evidence — an ACCEPTED NfcScanEvent for THIS
    // cleaner on THIS job. A scan by somebody else, or on another job, proves
    // nothing about who is standing at this door now.
    if (job.property?.requireNfcCheckIn && isFirstStartForCleaner) {
      const tapped = await db.nfcScanEvent
        .findFirst({
          where: { jobId: job.id, userId: session.user.id, outcome: "ACCEPTED" },
          select: { id: true },
        })
        .catch(() => null);

      if (!tapped) {
        return NextResponse.json(
          {
            error: "NFC_TAG_REQUIRED",
            message:
              "This property is set to tag-only check-in. Tap the tag by the door to start.",
          },
          { status: 409 }
        );
      }
    }

    // ── Live location at the start of every clock segment (2026-11) ────────────
    // Mandatory (default pending owner confirmation): the current location
    // notice must be accepted and the phone must give a fix — or this cleaner
    // tapped the tag on this job today. The off-site gate is evaluated per
    // cleaner and per segment: a teammate's start and a resume after a pause
    // are judged on THEIR fix (the job-level check-in only ever judged the
    // first arrival). Nothing is recorded until a valid reason is given. An
    // administrator viewing as the cleaner records no location.
    let startLocation: StartLocationRecord | null = null;
    if (!session.impersonation) {
      if (!(await hasAcknowledgedLocationNotice(session.user.id, "CLEANER", db))) {
        return NextResponse.json(LOCATION_NOTICE_REQUIRED, { status: 409 });
      }
      const tagToday = await db.nfcScanEvent
        .findFirst({
          where: { jobId: job.id, userId: session.user.id, outcome: "ACCEPTED", createdAt: { gte: new Date(Date.now() - 16 * 60 * 60_000) } },
          select: { id: true },
        })
        .catch(() => null);
      const evaluated = evaluateStartLocation({
        location: body.startLocation ?? null,
        property: job.property ?? null,
        tagTapped: Boolean(tagToday),
        // Pilot "Check-in location", decided now for this cleaner and property:
        // location turned off may start with a reason (flagged for the office).
        allowPermissionDenied: await isPilotOn("checkin-location", { userId: session.user.id, propertyId: job.propertyId }),
      });
      if (!evaluated.ok) return NextResponse.json(evaluated.body, { status: 409 });
      startLocation = evaluated.record;
    }

    // ── Job-start accountability gate (Phase 2b) ──────────────────────────────
    // Before the FIRST clock-in for this cleaner, require confirmation that they
    // verified the property code and (for laundry properties) the correct laundry
    // bag. Server-side is authoritative; the UI is convenience. Read the settings
    // flag defensively — it defaults ON unless explicitly disabled.
    const requireStartConfirmation =
      (settings as unknown as {
        accountability?: { requireJobStartConfirmation?: boolean };
      }).accountability?.requireJobStartConfirmation !== false;
    // Laundry-bag confirmation only matters on Airbnb turnovers at
    // laundry-enabled properties WITH a labelled bag, and never on reworks
    // (reworks reuse the original clean's linen). Property-code is always
    // required when the flag is on. The bag-label check MUST match the UI
    // (job-workspace.tsx / v1 page only render the bag checkbox when a label
    // exists) — otherwise the server demands a confirmation the cleaner has no
    // control to give and clock-in is impossible.
    const laundryConfirmRequired =
      job.jobType === "AIRBNB_TURNOVER" &&
      job.property?.laundryEnabled !== false &&
      job.isRework !== true &&
      Boolean(job.property?.laundryBagLabel?.trim());
    if (requireStartConfirmation && isFirstStartForCleaner) {
      const propertyCodeOk = body.propertyCodeConfirmed === true;
      const laundryBagOk = !laundryConfirmRequired || body.laundryBagConfirmed === true;
      if (!propertyCodeOk || !laundryBagOk) {
        return NextResponse.json(
          {
            code: "JOB_START_CONFIRMATION_REQUIRED",
            error:
              "Before you clock in, confirm the property code" +
              (laundryConfirmRequired ? " and the correct laundry bag" : "") +
              ".",
            requireLaundryBag: laundryConfirmRequired,
          },
          { status: 400 }
        );
      }
    }

    let latestInternalNotes = job.internalNotes;
    /** Smart property reminders to record against this job once the start succeeds (pilot on only). */
    let reminderStart: { reminders: ReminderItem[]; acknowledgedBriefingIds: string[] } | null = null;

    // ── Start briefing gate (R2) ──────────────────────────────────────────────
    // What the cleaner must have READ before the clock starts: late-checkout /
    // early-checkin rules, admin and approved-client tasks, the job note. The
    // final-checkup dialog asks "did you do it?" at SUBMIT, which is too late
    // for any of these — a late-checkout rule is worthless once someone has
    // already walked in on the guests.
    //
    // Only on the FIRST start for this cleaner: a resume must never be blocked
    // mid-job, and re-arming the gate on a job already underway would strand
    // someone with a running clock.
    if (isFirstStartForCleaner) {
      const briefingMeta = parseJobInternalNotes(job.internalNotes);
      // One loader for the gate, the re-confirm route and the cleaner's job
      // payload (lib/forms/start-briefing-load.ts), so all three fingerprint
      // the same list. It applies the cleaner visibility rule: client/office
      // correspondence is never read out to the cleaner before a clean.
      // Pilot "Property reminders", decided now for this cleaner and property (off → the list from before).
      const briefingProperty = await reminderSource(job.property, { userId: session.user.id, propertyId: job.propertyId }, params.id).catch(() => null);
      const briefingItems = await loadStartBriefingItems(params.id, briefingMeta, briefingProperty, db).catch(() =>
        resolveStartBriefingItems({ meta: briefingMeta, jobTasks: [], property: briefingProperty })
      );

      // Accept the acknowledgement sent with THIS request, else fall back to
      // one already stored (the cleaner acked, then the POST failed for an
      // unrelated reason — they should not have to read it twice).
      const storedAck = (briefingMeta as any).startBriefingAcks?.[session.user.id] ?? null;
      const incomingAck = body.startBriefingAck
        ? buildStartBriefingAck(briefingItems, body.startBriefingAck)
        : null;
      const versionCheck = incomingAck
        ? checkIncomingAckVersion(briefingItems, body.startBriefingHash)
        : ({ ok: true } as const);
      const check = versionCheck.ok
        ? validateStartBriefingAck(briefingItems, incomingAck ?? storedAck)
        : versionCheck;
      if (!check.ok) {
        return NextResponse.json(
          {
            code: "START_BRIEFING_REQUIRED",
            error:
              check.reason === "STALE"
                ? "This job's instructions changed since you read them. Please read them again."
                : "Read the briefing for this job before you clock in.",
            reason: check.reason,
            items: briefingItems,
          },
          { status: 409 }
        );
      }

      if (briefingProperty?.reminders && briefingProperty.reminders.length > 0) {
        const ackItems = ((incomingAck ?? storedAck)?.items ?? []) as Array<{ itemId?: unknown }>;
        reminderStart = {
          reminders: briefingProperty.reminders,
          acknowledgedBriefingIds: ackItems.map((entry) => String(entry?.itemId ?? "")).filter(Boolean),
        };
      }

      // Persist the acknowledgement alongside the other start evidence.
      if (incomingAck) {
        latestInternalNotes = serializeJobInternalNotes({
          ...briefingMeta,
          startBriefingAcks: {
            ...((briefingMeta as any).startBriefingAcks ?? {}),
            [session.user.id]: incomingAck,
          },
        } as any) ?? null;
        await db.job
          .update({
            where: { id: params.id },
            data: {
              internalNotes: latestInternalNotes,
            },
          });
      }
    }

    const { blocking: activeOtherLog, stale: staleLogs } = await findOtherOpenLogs(db, {
      userId: session.user.id,
      jobId: params.id,
    });
    if (staleLogs.length > 0) {
      const now = new Date();
      await Promise.all(
        staleLogs.map((log) =>
          db.timeLog.update({
            where: { id: log.id },
            data: {
              stoppedAt: now,
              durationM: Math.max(0, Math.round((now.getTime() - log.startedAt.getTime()) / 60_000)),
              notes: "Auto-closed stale active log during job start.",
            },
          })
        )
      );
    }

    if (activeOtherLog?.job) {
      return NextResponse.json(
        {
          code: "ACTIVE_JOB_IN_PROGRESS",
          error: ACTIVE_JOB_IN_PROGRESS_MESSAGE,
          activeJob: toActiveJobConflict(activeOtherLog),
        },
        { status: 409 }
      );
    }

    const openLog = await db.timeLog.findFirst({
      where: { jobId: params.id, userId: session.user.id, stoppedAt: null },
      orderBy: { startedAt: "desc" },
    });

    if (!openLog) {
      // Request/actor/job locks serialize normal retries. A conflicting legacy
      // writer must roll this transaction back rather than swallow P2002 in an
      // already-aborted PostgreSQL transaction.
      const created = await db.timeLog.create({ data: { jobId: params.id, userId: session.user.id, startedAt: new Date(), ...(startLocation?.columns ?? {}) } });
      if (startLocation?.noFix) {
        await db.auditLog.create({
          data: {
            userId: session.user.id, jobId: params.id, action: "CLOCK_START_NO_FIX", entity: "TimeLog", entityId: created.id,
            after: { label: NO_FIX_LABEL, reason: startLocation.noFix.reason, deviceError: startLocation.noFix.error, firstStart: isFirstStartForCleaner } as any,
          },
        });
      }
      if (startLocation?.columns.startVerdict === "OFF_SITE") {
        await db.auditLog.create({
          data: {
            userId: session.user.id, jobId: params.id, action: "CLOCK_START_OFF_SITE", entity: "TimeLog", entityId: created.id,
            after: { distanceM: startLocation.columns.startDistanceM, accuracyM: startLocation.columns.startAccuracyM, reasonCode: startLocation.columns.startReasonCode, note: startLocation.columns.startNote, firstStart: isFirstStartForCleaner } as any,
          },
        });
      }
      if (!session.impersonation) {
        const fix = startLocation?.fix ?? null;
        // Tracking begins here unless the cleaner was already on the way.
        const startsTracking = job.status !== JobStatus.EN_ROUTE;
        const noFix = startLocation?.noFix ?? null;
        afterCommit.push(async () => {
          if (noFix) {
            await sendStartWithoutFixNotice({
              kind: "clock", scopeJobId: params.id,
              placeLabel: `${job.jobNumber || job.id}: ${job.property?.name ?? "the job"}`,
              personName: session.user.name ?? null, reason: noFix.reason, errorLabel: noFixErrorLabel(noFix.error),
              occurrenceId: created.id,
            });
          }
          if (fix) {
            await ingestCleanerBatch({ userId: session.user.id, impersonating: false, jobIdFromUrl: params.id, body: { pings: [{ lat: fix.lat, lng: fix.lng, accuracy: fix.accuracy }] } });
          }
          if (startsTracking) {
            await sendCleanerSharingNotice({
              kind: "started", userId: session.user.id, jobId: params.id,
              jobLabel: `${job.jobNumber || job.id}: ${job.property?.name ?? "the job"}`,
              clientSees: false, occurrenceId: created.id,
            });
          }
        });
      }
    }

    {
      const tx = db;
      if (assignment.responseStatus !== JobAssignmentResponseStatus.ACCEPTED) {
        await tx.jobAssignment.update({
          where: { id: assignment.id },
          data: {
            responseStatus: JobAssignmentResponseStatus.ACCEPTED,
            respondedAt: new Date(),
            responseNote: "Accepted on job start.",
          },
        });
      }

      await tx.job.update({
        where: { id: params.id },
        data: {
          status: JobStatus.IN_PROGRESS,
          // Clear the "in transit" en-route fields when work actually begins so
          // the client's live view and the stale-en-route sweep don't treat a
          // started job as still driving. arrivedAt is left intact as a record.
          enRouteStartedAt: null,
          enRouteEtaMinutes: null,
          enRouteEtaUpdatedAt: null,
        },
      });
    }

    // Persist the job-start confirmation into job meta + an audit row (only on the
    // first gated start for this cleaner, so a resume/re-clock-in doesn't overwrite
    // the original record).
    if (requireStartConfirmation && isFirstStartForCleaner) {
      const confirmedAt = new Date().toISOString();
      const meta = parseJobInternalNotes(latestInternalNotes);
      const nextNotes = serializeJobInternalNotes({
        ...meta,
        internalNoteText: meta.internalNoteText,
        startConfirmation: {
          propertyCode: true,
          laundryBag: laundryConfirmRequired ? body.laundryBagConfirmed === true : false,
          at: confirmedAt,
          byUserId: session.user.id,
        },
      });
      await db.job.update({
        where: { id: params.id },
        data: { internalNotes: nextNotes ?? null },
      });
      await db.auditLog.create({
        data: {
          userId: session.user.id,
          jobId: job.id,
          action: "JOB_START_CONFIRMATION",
          entity: "Job",
          entityId: job.id,
          after: {
            propertyCode: true,
            laundryBag: laundryConfirmRequired ? body.laundryBagConfirmed === true : false,
            laundryConfirmRequired,
            propertyCodeSurface: job.property?.name ?? null,
            laundryBagLabel: job.property?.laundryBagLabel ?? null,
            at: confirmedAt,
          } as any,
          ipAddress:
            req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
            req.headers.get("x-real-ip") ||
            null,
        },
      });
    }

    if (isFutureDate && body.allowFutureStart) {
      const actorName = session.user.name ?? session.user.email ?? "Cleaner";
      const propertyName = job.property?.name ?? "Unknown property";
      const adminUsers = await db.user.findMany({
        where: { role: Role.ADMIN, isActive: true },
        select: { id: true },
      });
      if (adminUsers.length > 0) {
        const startedEarly = (await loadNotificationWording("office.cleaner_requests")).render("started-early", "INBOX", {
          actorName,
          jobType: job.jobType.replace(/_/g, " "),
          propertyName,
          today: todayLocalDate,
          scheduledDate: scheduledLocalDate,
          timezone,
        });
        await db.notification.createMany({
          data: adminUsers.map((admin) => ({
            userId: admin.id,
            jobId: job.id,
            externalId: mobilePendingMarker("jobs"),
            channel: NotificationChannel.PUSH,
            subject: startedEarly.title,
            body: startedEarly.body,
            status: NotificationStatus.SENT,
            sentAt: new Date(),
          })),
        });
      }

      await db.auditLog.create({
        data: {
          userId: session.user.id,
          jobId: job.id,
          action: "CLEANER_FUTURE_START_CONFIRMED",
          entity: "Job",
          entityId: job.id,
          before: {
            status: job.status,
            scheduledDate: scheduledLocalDate,
          } as any,
          after: {
            status: JobStatus.IN_PROGRESS,
            startedOn: todayLocalDate,
            timezone,
            allowFutureStart: true,
          } as any,
          ipAddress:
            req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
            req.headers.get("x-real-ip") ||
            null,
        },
      });
    }

    // Notify client that cleaning has started (fire-and-forget)
    afterCommit.push(() => sendClientJobNotification({ jobId: params.id, type: "JOB_STARTED" }));
    // Smart property reminders: this job used them ("next N jobs"), and the
    // before-start ones were confirmed. A failure is logged; the start stands.
    const startedReminders = reminderStart;
    if (startedReminders) {
      afterCommit.push(() =>
        recordReminderStart({ jobId: params.id, propertyId: job.propertyId, userId: session.user.id, ...startedReminders }).catch((error) => {
          console.error("[property-reminders] could not record reminder use at clock-in", error);
        }),
      );
    }

    return NextResponse.json({ ok: true, alreadyRunning: Boolean(openLog) });
    };
    const response = await run();
    return { status: response.status, body: await response.json() };
    });
    for (const notify of afterCommit) void notify().catch(() => {});
    return NextResponse.json(result.body, { status: result.status });
  } catch (err: any) {
    const status = err instanceof ActionReceiptError ? err.status : err.message === "UNAUTHORIZED" ? 401 : err.message === "FORBIDDEN" ? 403 : 400;
    return NextResponse.json({ error: err.message }, { status });
  }
}

/**
 * Read-only start pre-flight: answers "would the start be refused because this
 * cleaner already has another job on the clock?" BEFORE the phone spends up to
 * 15 seconds on a location fix and before the start briefing. Uses the same
 * rule as POST (lib/cleaner/active-job-conflict); POST stays authoritative and
 * re-checks inside its transaction. Closes nothing — stale logs are left for
 * the POST to close.
 */
export async function GET(
  _req: NextRequest,
  { params }: { params: { id: string } }
) {
  const headers = { "Cache-Control": "private, no-store", Vary: "Cookie" };
  try {
    const session = await requireRole([Role.CLEANER]);
    const assignment = await prisma.jobAssignment.findFirst({
      where: { jobId: params.id, userId: session.user.id, removedAt: null },
      select: { id: true },
    });
    if (!assignment) return NextResponse.json({ error: "Not assigned to this job" }, { status: 403, headers });
    const { blocking } = await findOtherOpenLogs(prisma, { userId: session.user.id, jobId: params.id });
    return NextResponse.json(
      blocking
        ? { code: "ACTIVE_JOB_IN_PROGRESS", error: ACTIVE_JOB_IN_PROGRESS_MESSAGE, activeJob: toActiveJobConflict(blocking) }
        : { activeJob: null },
      { headers },
    );
  } catch (err: any) {
    const status = err?.message === "UNAUTHORIZED" ? 401 : err?.message === "FORBIDDEN" ? 403 : 500;
    return NextResponse.json({ error: status === 500 ? "Could not check other jobs." : err.message }, { status, headers });
  }
}

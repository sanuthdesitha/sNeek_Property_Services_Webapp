import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { updateJobSchema } from "@/lib/validations/job";
import { Role, JobStatus } from "@prisma/client";
import { z } from "zod";
import {
  applyJobTimingRules,
  getJobTimingHighlights,
  parseJobInternalNotes,
  serializeJobInternalNotes,
} from "@/lib/jobs/meta";
import { classifyPriorityFromTimingRule } from "@/lib/jobs/priority";
import { verifySensitiveAction, isSensitiveRefusal } from "@/lib/security/admin-verification";
import { getAppSettings } from "@/lib/settings";
import { getJobReference } from "@/lib/jobs/job-number";
import { deliverNotificationToRecipients } from "@/lib/notifications/delivery";
import { loadNotificationWording } from "@/lib/notifications/wording/render";
import { escapeHtml } from "@/lib/utils/escape-html";
import { renderNotificationTemplate } from "@/lib/notification-templates";
import { getValidationErrorMessage } from "@/lib/validations/errors";
import { applyJobRotationCompletion } from "@/lib/accountability/rotation";
import {
  APPLIED_COUNT_CHOICES,
  assertStockCountChoice,
  resolveAppliedCountsOnReset,
  stockCountChoiceRequiredBody,
  StockCountChoiceRequiredError,
} from "@/lib/inventory/stock-count-reset";
import { syncAdminJobTasks, notifyJobTasksAdded } from "@/lib/job-tasks/service";
import { sendLifecycleEmail } from "@/lib/notifications/lifecycle";
import { isRestartTransition, startArtifactResetFields } from "@/lib/jobs/job-reset";

import { assertJobCanBeDeleted, JOB_DELETE_FINANCIAL_CONFLICT } from "@/lib/jobs/delete-financial-guard";
import { reviewReturnArrangementsForJob } from "@/lib/lost-found/return-decisions";
import { isShortStay } from "@/lib/services/profile";

const CONTINUATION_KEY = "job_continuation_requests_v1";
const FINISHED_JOB_STATUSES = new Set<JobStatus>([
  JobStatus.SUBMITTED,
  JobStatus.QA_REVIEW,
  JobStatus.COMPLETED,
  JobStatus.INVOICED,
]);

function normalizeRule(
  rule:
    | {
        enabled?: boolean;
        preset?: "none" | "11:00" | "12:30" | "custom";
        time?: string;
      }
    | undefined
) {
  if (!rule) return undefined;
  return {
    enabled: rule.enabled === true,
    preset: rule.preset ?? "none",
    time: rule.time,
  };
}

function formatJobStatus(value: string | null | undefined) {
  return (value ?? "")
    .replace(/_/g, " ")
    .toLowerCase()
    .replace(/\b\w/g, (part) => part.toUpperCase());
}

function formatJobDate(value: Date | null | undefined) {
  return value ? value.toISOString().slice(0, 10) : "-";
}

export async function GET(
  _req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const session = await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    const job = await db.job.findUnique({
      where: { id: params.id },
      include: {
        property: { include: { client: true, integration: true } },
        assignments: {
          where: { removedAt: null },
          include: {
            user: { select: { id: true, name: true, email: true, phone: true, role: true } },
          },
        },
        timeLogs: { include: { user: { select: { name: true } } } },
        formSubmissions: {
          include: {
            template: true,
            media: true,
            stockTxs: {
              include: {
                propertyStock: {
                  include: { item: true },
                },
              },
            },
            submittedBy: { select: { name: true } },
          },
        },
        // Newest first so qaReviews[0] is always the latest review (a fresh
        // admin/inspector review supersedes an earlier quick/auto QA review).
        qaReviews: { orderBy: { createdAt: "desc" } },
        laundryTask: {
          include: {
            supplier: {
              select: {
                id: true,
                name: true,
                pricePerKg: true,
                avgTurnaround: true,
              },
            },
            confirmations: {
              orderBy: { createdAt: "asc" },
            },
            property: {
              select: {
                id: true,
                name: true,
                suburb: true,
                client: {
                  select: {
                    id: true,
                    name: true,
                    email: true,
                  },
                },
              },
            },
          },
        },
        report: true,
        issueTickets: true,
        jobTasks: {
          include: {
            requestedBy: { select: { id: true, name: true, email: true } },
            approvedBy: { select: { id: true, name: true, email: true } },
            // Was filtered to REQUEST_REFERENCE, which silently dropped
            // COMPLETION_PROOF and FAILURE_PROOF — the photos a cleaner
            // actually uploaded when finishing the task. They were written
            // to the database and read by nobody.
            attachments: {
              orderBy: { createdAt: "asc" },
            },
            events: {
              orderBy: { createdAt: "asc" },
            },
          },
          orderBy: { createdAt: "desc" },
        },
      },
    });
    if (!job) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json({
      ...job,
      jobMeta: parseJobInternalNotes(job.internalNotes),
      capabilities: { reviewHolidayRates: session.user.role === Role.ADMIN },
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 400 });
  }
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const session = await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    const parsed = updateJobSchema
      .extend({
        confirmCompletedReset: z.boolean().optional(),
        expectedUpdatedAt: z.string().datetime().optional(),
        cancelTaskIds: z.array(z.string().min(1)).max(200).optional(),
        // Owner decision 2026-11-12: leaving Completed with applied stock counts needs a choice.
        appliedStockCounts: z.enum(APPLIED_COUNT_CHOICES).optional(),
      })
      .parse(await req.json());
    const { confirmCompletedReset, expectedUpdatedAt, cancelTaskIds, appliedStockCounts: stockCountChoiceInput, ...body } = parsed;
    const stockCountChoice = stockCountChoiceInput ?? null;
    const current = await db.job.findUnique({
      where: { id: params.id },
      select: {
        id: true,
        jobNumber: true,
        propertyId: true,
        jobType: true,
        status: true,
        internalNotes: true,
        startTime: true,
        dueTime: true,
        scheduledDate: true,
        completedAt: true,
        updatedAt: true,
        property: { select: { name: true, suburb: true, clientId: true } },
        assignments: {
          where: { removedAt: null },
          select: {
            user: { select: { id: true, name: true, email: true, phone: true, role: true, isActive: true } },
          },
        },
      },
    });
    if (!current) {
      return NextResponse.json({ error: "Job not found." }, { status: 404 });
    }
    if (expectedUpdatedAt && new Date(expectedUpdatedAt).getTime() !== current.updatedAt.getTime()) {
      return NextResponse.json({ error: "This job changed. Reload before saving." }, { status: 409 });
    }
    // Cancelling has its own rules (reason, invoices, pay) and Restore its own
    // slot check: neither happens through a plain status edit.
    if (body.status === JobStatus.CANCELLED && current.status !== JobStatus.CANCELLED) {
      return NextResponse.json({ error: "Use Cancel job: it asks for a reason and checks invoices and pay." }, { status: 400 });
    }
    if (current.status === JobStatus.CANCELLED && body.status !== undefined && body.status !== JobStatus.CANCELLED) {
      return NextResponse.json({ error: "This job is cancelled. Use Restore to bring it back." }, { status: 409 });
    }
    // A status edit that takes an approved job out of Completed is a reset for
    // the stock counts its form applied: the office must choose (the Reset job
    // dialog asks; API callers pass `appliedStockCounts`).
    const leavesApproval =
      body.status !== undefined &&
      (current.status === JobStatus.COMPLETED || current.status === JobStatus.INVOICED) &&
      body.status !== JobStatus.COMPLETED &&
      body.status !== JobStatus.INVOICED;
    if (leavesApproval) await assertStockCountChoice(db, params.id, stockCountChoice);
    if (
      body.status === JobStatus.UNASSIGNED &&
      (current.status === JobStatus.COMPLETED || current.status === JobStatus.INVOICED) &&
      !confirmCompletedReset
    ) {
      return NextResponse.json(
        { error: "CONFIRM_COMPLETED_RESET_REQUIRED", message: "Confirm moving a completed job back to unassigned." },
        { status: 409 }
      );
    }

    const data: Record<string, unknown> = { ...body };
    const currentMeta = parseJobInternalNotes(current.internalNotes);
    const nextEarlyCheckin = normalizeRule(body.earlyCheckin) ?? currentMeta.earlyCheckin;
    const nextLateCheckout = normalizeRule(body.lateCheckout) ?? currentMeta.lateCheckout;
    // Early check-in and late checkout are guest times: only a short-stay
    // turnover has them. Turning one on for another job type is refused;
    // turning one off (or leaving an old one) is always allowed.
    const nextJobType = typeof body.jobType === "string" ? body.jobType : current.jobType;
    const turningOn = (rule: ReturnType<typeof normalizeRule>) => Boolean(rule?.enabled);
    if (!isShortStay(nextJobType) && (turningOn(normalizeRule(body.earlyCheckin)) || turningOn(normalizeRule(body.lateCheckout)))) {
      return NextResponse.json(
        { error: "GUEST_TIMING_SHORT_STAY_ONLY", message: "Early check-in and late checkout apply only to short-stay turnovers." },
        { status: 400 }
      );
    }
    if (body.scheduledDate) {
      data.scheduledDate = new Date(body.scheduledDate);
    }
    // Completion date: explicit value wins (null clears it); otherwise stamp now
    // the first time a job transitions to COMPLETED.
    if (body.completedAt !== undefined) {
      data.completedAt = body.completedAt ? new Date(body.completedAt) : null;
    } else if (body.status === JobStatus.COMPLETED && !current.completedAt) {
      data.completedAt = new Date();
    } else if (body.status === JobStatus.UNASSIGNED) {
      // Reset back to unassigned: drop the completion date so it can't keep
      // bucketing into a pay/invoice period. (payrollRunId is intentionally kept
      // so an already-paid job is never re-paid if re-completed later.)
      data.completedAt = null;
    }
    const hasMetaFields =
      body.internalNotes !== undefined ||
      body.isDraft !== undefined ||
      body.tags !== undefined ||
      body.attachments !== undefined ||
      body.specialRequestTasks !== undefined ||
      body.notices !== undefined ||
      body.transportAllowances !== undefined ||
      body.cleanerPayouts !== undefined ||
      body.earlyCheckin !== undefined ||
      body.lateCheckout !== undefined ||
      body.serviceContext !== undefined ||
      body.reservationContext !== undefined ||
      body.includeTaskPhotosInReport !== undefined;
    if (hasMetaFields) {
      data.internalNotes = serializeJobInternalNotes({
        ...currentMeta,
        internalNoteText: body.internalNotes ?? currentMeta.internalNoteText,
        isDraft: body.isDraft ?? currentMeta.isDraft,
        includeTaskPhotosInReport:
          body.includeTaskPhotosInReport ?? currentMeta.includeTaskPhotosInReport,
        tags: body.tags ?? currentMeta.tags,
        attachments: body.attachments ?? currentMeta.attachments,
        // Notices keep the authorship and timestamp they were first saved
        // with. Re-stamping on every edit would rewrite history: an admin who
        // fixes a typo in a two-day-old notice would make it read "added
        // today", and a cleaner who already acknowledged it would be re-gated.
        notices:
          body.notices?.map((notice, index) => {
            const id = notice.id?.trim() || `notice-${Date.now()}-${index}`;
            const existing = currentMeta.notices.find((n) => n.id === id);
            return {
              id,
              body: notice.body.trim(),
              urgency: notice.urgency === "IMPORTANT" ? ("IMPORTANT" as const) : ("INFO" as const),
              authorName: existing?.authorName ?? session.user.name ?? undefined,
              createdAt: existing?.createdAt ?? new Date().toISOString(),
              // Absent means "the editor sent no image field", which for an
              // older client is not the same as "the author removed the
              // photos" — fall back to what is already stored rather than
              // silently detaching evidence a cleaner may have relied on.
              imageUrls: notice.imageUrls ?? existing?.imageUrls,
            };
          }) ?? currentMeta.notices,
        specialRequestTasks:
          body.specialRequestTasks?.map((task, index) => ({
            id: task.id?.trim() || `admin-task-${index + 1}`,
            title: task.title.trim(),
            description: task.description?.trim() || undefined,
            allowNotApplicable: task.allowNotApplicable === true,
            requiresPhoto: task.requiresPhoto === true,
            requiresNote: task.requiresNote === true,
          })) ?? currentMeta.specialRequestTasks,
        transportAllowances: body.transportAllowances ?? currentMeta.transportAllowances,
        cleanerPayouts: body.cleanerPayouts ?? currentMeta.cleanerPayouts,
        earlyCheckin: nextEarlyCheckin,
        lateCheckout: nextLateCheckout,
        serviceContext: body.serviceContext ?? currentMeta.serviceContext,
        reservationContext: body.reservationContext ?? currentMeta.reservationContext,
      });
    }
    const shouldApplyTiming =
      body.earlyCheckin !== undefined || body.lateCheckout !== undefined ||
      body.startTime !== undefined || body.dueTime !== undefined;
    if (shouldApplyTiming) {
      const timing = applyJobTimingRules({
        startTime: body.startTime ?? current.startTime,
        dueTime: body.dueTime ?? current.dueTime,
        earlyCheckin: nextEarlyCheckin,
        lateCheckout: nextLateCheckout,
      });
      if (timing.hadConflict) {
        return NextResponse.json({ error: "Finish time cannot be before start time. Adjust the turnaround rules." }, { status: 400 });
      }
      const priority = classifyPriorityFromTimingRule(nextEarlyCheckin);
      data.startTime = timing.startTime ?? null;
      data.dueTime = timing.dueTime ?? null;
      if (body.earlyCheckin !== undefined) {
        data.priorityBucket = priority.priorityBucket;
        data.priorityReason = priority.priorityReason;
        data.sameDayCheckin = priority.sameDayCheckin;
        data.sameDayCheckinTime = priority.sameDayCheckinTime;
      }
    }
    // ── Restart transition ────────────────────────────────────────────────────
    // Moving a started (or finished) job back to a pre-start status makes it
    // startable again — so the job-level start artifacts have to go with it.
    // They are job-GLOBAL (Job.gpsCheckInAt & co) while the cleaner start gate is
    // per-cleaner: left behind, they told the workspace "already started" so a
    // newly assigned cleaner never saw the start verification, while the server
    // still demanded it from them. Result: they could neither start nor submit.
    const restartTransition =
      body.status !== undefined && isRestartTransition(current.status, body.status);
    if (restartTransition) {
      Object.assign(data, startArtifactResetFields());
    }

    delete data.includeTaskPhotosInReport;
    delete data.isDraft;
    delete data.tags;
    delete data.attachments;
    delete data.specialRequestTasks;
    delete data.notices;
    delete data.transportAllowances;
    delete data.cleanerPayouts;
    delete data.earlyCheckin;
    delete data.lateCheckout;
    delete data.clientId;
    delete data.serviceSite;
    delete data.serviceContext;
    delete data.reservationContext;

    // A conditional update locks the job revision before reconciling tasks.
    // Job, task and audit writes commit together; notifications run afterwards.
    const committed = await db.$transaction(async (tx) => {
      const changed = await tx.job.updateMany({
        where: { id: params.id, updatedAt: current.updatedAt },
        data,
      });
      if (changed.count !== 1) throw new Error("JOB_EDIT_CONFLICT");
      if (leavesApproval) {
        await resolveAppliedCountsOnReset(tx, {
          jobId: params.id,
          choice: stockCountChoice,
          actor: { id: session.user.id, role: session.user.role, impersonatedBy: session.impersonation?.actorId ?? null },
          path: "Job status edit",
        });
      }
      if (body.status === JobStatus.UNASSIGNED) {
        await tx.jobAssignment.updateMany({
          where: { jobId: params.id, removedAt: null },
          data: { removedAt: new Date(), isPrimary: false },
        });
      }
      const tasks = body.specialRequestTasks !== undefined || cancelTaskIds?.length
        ? await syncAdminJobTasks({ jobId: current.id, propertyId: current.propertyId,
            clientId: current.property?.clientId ?? null, actorUserId: session.user.id,
            tasks: body.specialRequestTasks ?? [], cancelTaskIds, database: tx })
        : { addedTitles: [], canonicalTasks: [] };
      if (body.specialRequestTasks !== undefined) {
        data.internalNotes = serializeJobInternalNotes({
          ...parseJobInternalNotes(String(data.internalNotes ?? current.internalNotes ?? "")),
          specialRequestTasks: tasks.canonicalTasks.map((task) => ({
            id: task.id!, title: task.title, description: task.description ?? undefined,
            allowNotApplicable: task.allowNotApplicable === true,
            requiresPhoto: task.requiresPhoto === true, requiresNote: task.requiresNote === true,
          })),
        });
        await tx.job.update({ where: { id: params.id }, data: { internalNotes: data.internalNotes as string } });
      }
      await tx.auditLog.create({ data: { userId: session.user.id, jobId: params.id,
        action: "UPDATE_JOB", entity: "Job", entityId: params.id,
        after: { ...data, ...(cancelTaskIds?.length ? { cancelledTaskIds: cancelTaskIds } : {}), ...(restartTransition ? { restartTransition: { from: current.status, to: body.status, clearedStartArtifacts: true } } : {}) } as any } });
      if (body.status === JobStatus.COMPLETED) await applyJobRotationCompletion(tx, { jobId: current.id, propertyId: current.propertyId });
      const job = await tx.job.findUniqueOrThrow({ where: { id: params.id } });
      return { job, addedTitles: tasks.addedTitles };
    });
    const job = committed.job;
    if (committed.addedTitles.length) {
      await notifyJobTasksAdded(job.id, committed.addedTitles).catch(() => {});
    }

    const refreshed = await db.job.findUnique({
      where: { id: params.id },
      select: {
        id: true,
        jobNumber: true,
        propertyId: true,
        jobType: true,
        status: true,
        internalNotes: true,
        startTime: true,
        dueTime: true,
        scheduledDate: true,
        property: { select: { name: true, suburb: true, clientId: true } },
      },
    });

    try {
    if (refreshed) {
      const previousMeta = parseJobInternalNotes(current.internalNotes);
      const nextMeta = parseJobInternalNotes(refreshed.internalNotes);
      const previousTiming = getJobTimingHighlights(previousMeta).join(" | ");
      const nextTiming = getJobTimingHighlights(nextMeta).join(" | ");
      const changes: string[] = [];

      if (formatJobStatus(current.status) !== formatJobStatus(refreshed.status)) {
        changes.push(`Status: ${formatJobStatus(current.status)} -> ${formatJobStatus(refreshed.status)}`);
      }
      if (formatJobDate(current.scheduledDate) !== formatJobDate(refreshed.scheduledDate)) {
        changes.push(`Date: ${formatJobDate(current.scheduledDate)} -> ${formatJobDate(refreshed.scheduledDate)}`);
        // A lost and found handover booked on this clean now falls on another day (2026-11-20).
        await reviewReturnArrangementsForJob(refreshed.id);
      }
      if ((current.startTime ?? "") !== (refreshed.startTime ?? "")) {
        changes.push(`Start time: ${current.startTime ?? "-"} -> ${refreshed.startTime ?? "-"}`);
      }
      if ((current.dueTime ?? "") !== (refreshed.dueTime ?? "")) {
        changes.push(`Finish time: ${current.dueTime ?? "-"} -> ${refreshed.dueTime ?? "-"}`);
      }
      if (previousTiming !== nextTiming) {
        changes.push(`Turnaround flags: ${nextTiming || "Cleared"}`);
      }
      // Diff the note, don't test the payload. The old check fired whenever a
      // non-empty note was SENT — so re-saving an unchanged job announced a
      // change that hadn't happened — and CLEARING a note registered nothing
      // at all, which is the case that matters most: the cleaner keeps
      // following an instruction the office has withdrawn. The new text goes
      // into the summary too; "notes updated" tells nobody what to do
      // differently (2026-08).
      const previousNote = (previousMeta.internalNoteText ?? "").trim();
      const nextNote = (nextMeta.internalNoteText ?? "").trim();
      if (previousNote !== nextNote) {
        changes.push(
          nextNote
            ? `Job note: ${nextNote}`
            : "Job note cleared — the previous instruction no longer applies"
        );
      }

      const suppressFinishedJobNotifications =
        FINISHED_JOB_STATUSES.has(current.status) || FINISHED_JOB_STATUSES.has(refreshed.status);

      if (changes.length > 0 && !suppressFinishedJobNotifications) {
        const settings = await getAppSettings();
        const companyName = settings.companyName || "sNeek Property Services";
        const jobReference = getJobReference(refreshed);
        const propertyLabel = `${refreshed.property.name}${refreshed.property.suburb ? ` (${refreshed.property.suburb})` : ""}`;
        const immediateAttention =
          current.status !== refreshed.status ||
          formatJobDate(current.scheduledDate) !== formatJobDate(refreshed.scheduledDate) ||
          current.startTime !== refreshed.startTime ||
          current.dueTime !== refreshed.dueTime;
        const wording = await loadNotificationWording("job.changed");
        const summaryLines = changes.map((row) => `<li>${escapeHtml(row)}</li>`).join("");
        const notificationTemplate = renderNotificationTemplate(settings, "jobUpdated", {
          jobNumber: jobReference,
          propertyName: propertyLabel,
          changeSummary: changes.join(" | "),
          immediateAttention: immediateAttention ? "Immediate attention required. " : "",
        });
        const updatedEmail = wording.render("job-updated", "EMAIL", {
          companyName,
          templateSubject: notificationTemplate.webSubject,
          attentionSuffix: wording.line("attention-suffix", "EMAIL", {}, immediateAttention),
          jobNumber: jobReference,
          propertyName: propertyLabel,
          changeList: summaryLines,
        });
        const emailHtml = updatedEmail.html;
        const webSubject = updatedEmail.subject;
        const webBody = notificationTemplate.webBody;
        const smsBody = notificationTemplate.smsBody.slice(0, 320);

        const cleaners = current.assignments
          .map((assignment) => assignment.user)
          .filter((user): user is NonNullable<typeof current.assignments[number]["user"]> => Boolean(user?.id && user.isActive));
        // Pick the narrowest kind that describes this edit, so the admin's
        // switches mean something. A change that is ONLY the turnaround rules,
        // or ONLY the note, gets its own kind; a mixed edit (status, date,
        // times) stays on the general job-update kind, because silencing one
        // of those must not silence a reschedule the cleaner has to know about.
        const timingOnly = changes.length === 1 && changes[0].startsWith("Turnaround flags:");
        const noteOnly =
          changes.length === 1 &&
          (changes[0].startsWith("Job note:") || changes[0].startsWith("Job note cleared"));
        const updateKind = timingOnly
          ? ("timing_rule_changed" as const)
          : noteOnly
            ? ("special_note_changed" as const)
            : undefined;

        if (cleaners.length > 0) {
          await deliverNotificationToRecipients({
            recipients: cleaners,
            category: "jobs",
            ...(updateKind ? { kind: updateKind } : {}),
            jobId: refreshed.id,
            web: { subject: webSubject, body: webBody },
            email: {
              subject: webSubject,
              html: emailHtml,
              logBody: webBody,
            },
            sms: smsBody,
          });
        }

      }

      // Client-facing schedule change: fire once when the date or start/finish
      // time actually moved (not on unrelated edits, and not on finished jobs).
      // Best-effort auto send — the lifecycle service reads the updated job for
      // the new schedule text, so it can't block or throw in the job flow.
      const scheduleChanged =
        formatJobDate(current.scheduledDate) !== formatJobDate(refreshed.scheduledDate) ||
        (current.startTime ?? "") !== (refreshed.startTime ?? "") ||
        (current.dueTime ?? "") !== (refreshed.dueTime ?? "");
      if (scheduleChanged && !suppressFinishedJobNotifications) {
        await sendLifecycleEmail({
          jobId: refreshed.id,
          stage: "SCHEDULE_UPDATED",
          mode: "auto",
        }).catch(() => {});
      }
    }

    } catch {
      // The edit is committed. Delivery failure must not invite a duplicate retry.
      console.error("[job-update] notification delivery failed after commit");
    }
    return NextResponse.json(job);
  } catch (err: any) {
    if (err instanceof StockCountChoiceRequiredError) {
      const refusal = stockCountChoiceRequiredBody(err.counts);
      return NextResponse.json({ ...refusal, error: `${refusal.error} Use Reset job on this job: it shows them and asks.` }, { status: 409 });
    }
    const status = err.message === "JOB_EDIT_CONFLICT" ? 409 : err.message === "UNAUTHORIZED" ? 401 : err.message === "FORBIDDEN" ? 403 : 400;
    return NextResponse.json({ error: getValidationErrorMessage(err, "Could not update job.") }, { status });
  }
}

export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const session = await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    const body = await req.json().catch(() => ({}));
    await verifySensitiveAction(session.user.id, body?.security, "jobs.delete");
    const jobId = params.id;

    await db.$transaction(async (tx) => {
      await assertJobCanBeDeleted(tx, jobId);
      await tx.stockTx.deleteMany({ where: { submission: { jobId } } });
      await tx.submissionMedia.deleteMany({ where: { submission: { jobId } } });
      await tx.formSubmission.deleteMany({ where: { jobId } });
      await tx.timeLog.deleteMany({ where: { jobId } });
      await tx.jobAssignment.deleteMany({ where: { jobId } });
      // QA + pay tables have non-cascading (Restrict) Job relations, so they
      // must be cleared before the job or the delete throws a P2003 FK error —
      // which made every job that was ever submitted (QA assignment auto-created
      // on submit) impossible to delete. Order matters: form submissions
      // reference qaAssignment + qAReview, transfers reference qaAssignment.
      await tx.qaFormSubmission.deleteMany({ where: { jobId } });
      await tx.qaReworkTransfer.deleteMany({ where: { jobId } });
      await tx.qaAssignment.deleteMany({ where: { jobId } });
      await tx.qAReview.deleteMany({ where: { jobId } });
      await tx.mediaOverrideRequest.deleteMany({ where: { jobId } });
      await tx.cleanerPayAdjustment.deleteMany({ where: { jobId } });
      await tx.issueTicket.deleteMany({ where: { jobId } });
      await tx.report.deleteMany({ where: { jobId } });
      await tx.laundryConfirmation.deleteMany({ where: { laundryTask: { jobId } } });
      await tx.laundryTask.deleteMany({ where: { jobId } });
      // The job's history is kept (security review 2026-12-14): its rows are
      // detached from the job; entity and entityId still name it.
      await tx.auditLog.updateMany({ where: { jobId }, data: { jobId: null } });
      await tx.job.delete({ where: { id: jobId } });
      await tx.auditLog.create({
        data: {
          userId: session.user.id,
          action: "DELETE_JOB",
          entity: "Job",
          entityId: jobId,
        },
      });
    });

    return NextResponse.json({ ok: true });
  } catch (err: any) {
    const status =
      err.message === JOB_DELETE_FINANCIAL_CONFLICT
        ? 409
        : err.message === "JOB_NOT_FOUND"
          ? 404
          : err.message === "UNAUTHORIZED"
        ? 401
        : err.message === "FORBIDDEN"
          ? 403
          : isSensitiveRefusal(err)
            ? 423
            : 400;
    return NextResponse.json({ error: err.message }, { status });
  }
}

export async function POST(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const session = await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    const body = await req.json().catch(() => ({}));
    await verifySensitiveAction(session.user.id, body?.security, "jobs.reset");
    const jobId = params.id;

    const existing = await db.job.findUnique({
      where: { id: jobId },
      select: {
        id: true,
        propertyId: true,
      },
    });
    if (!existing) {
      return NextResponse.json({ error: "Job not found" }, { status: 404 });
    }

    const stockTxs = await db.stockTx.findMany({
      where: { submission: { jobId } },
      select: { id: true, propertyStockId: true, quantity: true },
    });

    const continuationSetting = await db.appSetting.findUnique({
      where: { key: CONTINUATION_KEY },
      select: { value: true },
    });
    const continuationValue =
      continuationSetting?.value && typeof continuationSetting.value === "object"
        ? (continuationSetting.value as Record<string, unknown>)
        : null;
    const continuationRequests = Array.isArray(continuationValue?.requests)
      ? continuationValue.requests
      : [];
    const filteredContinuationRequests = continuationRequests.filter((request) => {
      if (!request || typeof request !== "object") return false;
      const row = request as Record<string, unknown>;
      return row.jobId !== jobId && row.continuationJobId !== jobId;
    });

    await db.$transaction(async (tx) => {
      for (const stockTx of stockTxs) {
        await tx.propertyStock.update({
          where: { id: stockTx.propertyStockId },
          data: {
            onHand: {
              increment: Number((-stockTx.quantity).toFixed(2)),
            },
          },
        });
      }

      await tx.stockTx.deleteMany({ where: { submission: { jobId } } });
      await tx.submissionMedia.deleteMany({ where: { submission: { jobId } } });
      await tx.formSubmission.deleteMany({ where: { jobId } });
      await tx.timeLog.deleteMany({ where: { jobId } });
      await tx.jobAssignment.deleteMany({ where: { jobId } });
      // QA + pay tables have non-cascading (Restrict) Job relations, so they
      // must be cleared before the job or the delete throws a P2003 FK error —
      // which made every job that was ever submitted (QA assignment auto-created
      // on submit) impossible to delete. Order matters: form submissions
      // reference qaAssignment + qAReview, transfers reference qaAssignment.
      await tx.qaFormSubmission.deleteMany({ where: { jobId } });
      await tx.qaReworkTransfer.deleteMany({ where: { jobId } });
      await tx.qaAssignment.deleteMany({ where: { jobId } });
      await tx.qAReview.deleteMany({ where: { jobId } });
      await tx.mediaOverrideRequest.deleteMany({ where: { jobId } });
      await tx.cleanerPayAdjustment.deleteMany({ where: { jobId } });
      await tx.issueTicket.deleteMany({ where: { jobId } });
      await tx.report.deleteMany({ where: { jobId } });
      await tx.cleanerPayAdjustment.deleteMany({ where: { jobId } });
      await tx.laundryConfirmation.deleteMany({ where: { laundryTask: { jobId } } });
      await tx.laundryTask.deleteMany({ where: { jobId } });
      await tx.notification.deleteMany({ where: { jobId } });

      await tx.job.update({
        where: { id: jobId },
        data: {
          status: JobStatus.UNASSIGNED,
          actualHours: null,
          reminder24hSent: false,
          reminder2hSent: false,
        },
      });

      await tx.appSetting.upsert({
        where: { key: CONTINUATION_KEY },
        create: {
          key: CONTINUATION_KEY,
          value: { requests: filteredContinuationRequests } as any,
        },
        update: {
          value: { requests: filteredContinuationRequests } as any,
        },
      });
    });

    await db.auditLog.create({
      data: {
        userId: session.user.id,
        jobId,
        action: "RESET_JOB",
        entity: "Job",
        entityId: jobId,
        after: {
          status: JobStatus.UNASSIGNED,
          clearedAssignments: true,
          clearedSubmissions: true,
          restoredInventoryTransactions: stockTxs.length,
        } as any,
      },
    });

    return NextResponse.json({
      ok: true,
      restoredInventoryTransactions: stockTxs.length,
      clearedContinuationRequests: continuationRequests.length - filteredContinuationRequests.length,
    });
  } catch (err: any) {
    const status =
      err.message === "UNAUTHORIZED"
        ? 401
        : err.message === "FORBIDDEN"
          ? 403
          : isSensitiveRefusal(err)
            ? 423
            : 400;
    return NextResponse.json({ error: err.message }, { status });
  }
}

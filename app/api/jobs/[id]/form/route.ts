import { savedCleanerLaundryUpdate } from "@/lib/laundry/saved-cleaner-update";
import { redactJobForCleaner, redactJobMetaForCleaner, redactTransferCandidates, withoutPropertyAccess } from "@/lib/jobs/cleaner-redaction";
import { accessWindowMessage, cleanerAccessWindow } from "@/lib/properties/access-window";
import { NextRequest, NextResponse } from "next/server";
import { cleanerBagBaseline, recordedCleanerReadiness } from "@/lib/laundry/quantity-baseline";
import { requireRole } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { Role } from "@prisma/client";
import { getAppSettings } from "@/lib/settings";
import { format } from "date-fns";
import { toZonedTime } from "date-fns-tz";
import { getJobTimingHighlights, parseJobInternalNotes, resolveRuleTime } from "@/lib/jobs/meta";
import { loadOwnTimingAck } from "@/lib/jobs/own-timing-ack";
import { buildCleanerDepartingGuest, buildCleanerGuestSummary, cleanerPreparationContext } from "@/lib/jobs/guest-summary";
import {
  guestSummaryFromReservation,
  resolveFinalCheckupItems,
} from "@/lib/forms/final-checkup";
import { computeJobPayForCleaner } from "@/lib/finance/job-pay-for-cleaner";
import { describeAdjustment } from "@/lib/finance/job-pay-summary";
import { sumAdjustments } from "@/lib/finance/pay-adjustments";
import { getApprovedContinuationProgressSnapshot } from "@/lib/jobs/continuation-requests";
import { getJobStartReminders } from "@/lib/accountability/patterns";
import { inferInventoryLocationFromCategory } from "@/lib/inventory/locations";
import { buildClockReview } from "@/lib/time/clock-rules";
import { sumRecordedTimeLogSeconds } from "@/lib/time/log-duration";
import { attachPendingCarryForwardTasksToJob, listCleanerJobTasks } from "@/lib/job-tasks/service";
import { resolveTemplateReferenceUrls } from "@/lib/forms/resolve-references";
import { resolveEffectiveJobForm } from "@/lib/forms/resolve-effective-job-form";
import { jobFormRevision } from "@/lib/forms/job-form-revision";
import { jobFormPropertySelect, UnsupportedFormPropertyConditionError, withJobFormPropertyFacts } from "@/lib/forms/job-form-property";
import { beforeStartOverflow, resolvePropertyReminders, type PropertyReminderSource } from "@/lib/properties/property-reminders";
import { planJobReminders, type ReminderPlan } from "@/lib/properties/reminders/model";
import { confirmedReminderKeys } from "@/lib/properties/reminders/load";
import { cleanerJobFlowOn, reminderSource, unusedCheckEnabled } from "@/lib/pilots/gates";
import type { CleanerJobPilots } from "@/lib/pilots/registry";
import { allowedEvidenceFields } from "@/lib/jobs/evidence-override";
import { isPilotOn } from "@/lib/pilots/state";
import { filterStockByConfig, normalizeInventoryConfig } from "@/lib/forms/inventory-config";
import { toStockTableItems, type StockTableStock } from "@/lib/forms/stock-table";
import { isTeamStarted } from "@/lib/cleaner/team-state";
import { isLaundryUpdateEligible } from "@/lib/laundry/eligibility";
import { getPreviousCleanLaundryCycle } from "@/lib/laundry/previous-cycle";
import { Prisma } from "@prisma/client";
import { parseVisitPlan, visitIsOnDay, describeVisitForCleaner } from "@/lib/maintenance/visit-plan";
import { holdsRoleWhere } from "@/lib/auth/role-query";
import { canActAs } from "@/lib/auth/roles";
import { cleanerDraftIdentity } from "@/lib/cleaner/draft-identity";
import { loadPayRateBook } from "@/lib/accounts/pay-rate";
import { isShortStay } from "@/lib/services/profile";

/** What the job screen gets for smart property reminders (pilot on), or why it has none. */
type ReminderPlanPayload =
  | (ReminderPlan & { status: "ok"; confirmedKeys: string[] })
  | { status: "unavailable" }
  | null;

async function jobReminderPlanPayload(
  source: PropertyReminderSource,
  schema: unknown,
  jobId: string,
  userId: string,
): Promise<ReminderPlanPayload> {
  if (source?.remindersUnavailable) return { status: "unavailable" };
  if (!source?.reminders) return null;
  const sections = schema && typeof schema === "object" && Array.isArray((schema as { sections?: unknown }).sections)
    ? ((schema as { sections: Array<{ id: string; repeatBy?: unknown; fields?: unknown }> }).sections)
    : [];
  const plan = planJobReminders({ items: source.reminders, sections, beforeStartMore: beforeStartOverflow(source) });
  const confirmed = await confirmedReminderKeys(jobId, userId).catch(() => null);
  if (!confirmed) return { status: "unavailable" };
  return { ...plan, status: "ok", confirmedKeys: Array.from(confirmed) };
}

export async function GET(
  _req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const session = await requireRole([Role.ADMIN, Role.OPS_MANAGER, Role.CLEANER]);
    // Fetched before the job query so the client-contact relation can be
    // conditionally selected: cleaners only ever load the client's name/phone
    // when the "show client contact to cleaners" toggle is on. Email is never
    // selected, so it cannot leak.
    const settings = await getAppSettings();
    const includeClientContact = settings.cleanerClientContact !== false;
    const job = await db.job.findUnique({
      where: { id: params.id },
      include: {
        property: {
          select: {
            ...jobFormPropertySelect,
            ...(includeClientContact
              ? { client: { select: { name: true, phone: true } } }
              : {}),
            // Job-start gate context (accountability): expected duration, laundry
            // bag identity, sofa beds, and setup reference images. `name` (already
            // selected) carries the property short code (e.g. "J04").
          },
        },
        // The booking whose check-out created this job: the DEPARTING guest.
        // Only what a cleaner may see; never email, profile link or code.
        reservation: {
          select: {
            guestName: true,
            guestPhone: true,
            checkoutAtLocal: true,
            endDate: true,
            adults: true,
            children: true,
            infants: true,
          },
        },
        assignments: {
          where: { removedAt: null },
          select: {
            id: true,
            userId: true,
            payRate: true,
            isPrimary: true,
            responseStatus: true,
            respondedAt: true,
            user: {
              select: {
                id: true,
                name: true,
                email: true,
              },
            },
          },
        },
        laundryTask: {
          include: {
            confirmations: {
              orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            },
          },
        },
        cleanerLocationPings: {
          orderBy: { timestamp: "desc" },
          take: 1,
          select: {
            lat: true,
            lng: true,
            accuracy: true,
            heading: true,
            speed: true,
            timestamp: true,
          },
        },
      },
    });
    if (!job) return NextResponse.json({ error: "Not found" }, { status: 404 });
    if (
      session.user.role === Role.CLEANER &&
      !job.assignments.some((assignment) => assignment.userId === session.user.id)
    ) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    const jobMeta = parseJobInternalNotes(job.internalNotes);
    const jobTimingHighlights = getJobTimingHighlights(jobMeta);

    // Structured timing rules (R6c) so the cleaner UI can render distinct
    // early-check-in / late-checkout chips (only enabled rules, resolved time).
    const earlyCheckinTime = resolveRuleTime(jobMeta.earlyCheckin);
    const lateCheckoutTime = resolveRuleTime(jobMeta.lateCheckout);
    // A rule that is switched on but whose stored time cannot be read is named
    // in `unreadable`, so the cleaner is told to confirm it rather than shown nothing.
    const unreadableTimingRules = [
      ...(jobMeta.earlyCheckin.enabled && !earlyCheckinTime ? ["earlyCheckin" as const] : []),
      ...(jobMeta.lateCheckout.enabled && !lateCheckoutTime ? ["lateCheckout" as const] : []),
    ];
    const timingRules = {
      ...(earlyCheckinTime ? { earlyCheckin: { time: earlyCheckinTime } } : {}),
      ...(lateCheckoutTime ? { lateCheckout: { time: lateCheckoutTime } } : {}),
      ...(unreadableTimingRules.length > 0 ? { unreadable: unreadableTimingRules } : {}),
    };

    // Where the cleaner collects keys (from the quote's service context), surfaced
    // once so the Set-up + info drawer can show a distinct "Key pickup" row.
    const keyPickupLocation = jobMeta.serviceContext?.keyPickupLocation ?? null;

    // This session cleaner's pay for THIS job — computed with the SAME canonical
    // math (rework rule honored) as the briefing/payroll. Only for the cleaner
    // role; admins/ops get null.
    let payForJob: number | null = null;
    // Pay-transparency (2026-07): the cleaner's OWN adjustments on this job,
    // serialized through the canonical summary shape so the job screen reads
    // identically to the admin pay card / invoice. Gated by the existing
    // cleaner-portal pay visibility flag (showPayRequests).
    let payAdjustmentsForJob: unknown[] = [];
    let payTotalForJob: number | null = null;
    if (session.user.role === Role.CLEANER) {
      const cleanerUser = await db.user
        .findUnique({ where: { id: session.user.id }, select: { hourlyRate: true } })
        .catch(() => null);
      // The default rate in force on this job's day (effective-dated history).
      const rateBook = await loadPayRateBook([session.user.id]);
      payForJob = computeJobPayForCleaner({
        cleanerId: session.user.id,
        job: {
          jobType: job.jobType,
          estimatedHours: job.estimatedHours,
          isRework: job.isRework,
          reworkPayAmount: job.reworkPayAmount,
        },
        assignments: job.assignments.map((a) => ({ userId: a.userId, payRate: a.payRate ?? null })),
        userHourlyRate: rateBook.rateFor(session.user.id, job.scheduledDate, cleanerUser?.hourlyRate ?? null),
        cleanerJobHourlyRates: settings.cleanerJobHourlyRates,
        cleanerPayouts: jobMeta.cleanerPayouts,
        transportAllowances: jobMeta.transportAllowances,
      });

      if (settings.cleanerPortalVisibility?.showPayRequests !== false) {
        const myAdjustments = await db.cleanerPayAdjustment
          .findMany({
            where: { jobId: job.id, cleanerId: session.user.id },
            select: {
              id: true,
              cleanerId: true,
              title: true,
              status: true,
              requestedAmount: true,
              approvedAmount: true,
              cleanerNote: true,
              adminNote: true,
              decisionMessage: true,
              source: true,
              sourceKey: true,
              requestedAt: true,
              reviewedAt: true,
              includedInPayrollRunId: true,
              includedInCleanerInvoiceId: true,
              includedInCleanerInvoiceAt: true,
            },
            orderBy: { requestedAt: "asc" },
          })
          .catch(() => []);
        // `self` — this is the cleaner reading their OWN money. The admin's
        // note on an adjustment is a private decision record and was being
        // appended to every reason the cleaner sees as `Admin: …`.
        payAdjustmentsForJob = myAdjustments.map((adj) => describeAdjustment(adj, "self"));
        const approvedSum = sumAdjustments(myAdjustments);
        payTotalForJob =
          payForJob != null ? Number((payForJob + approvedSum).toFixed(2)) : null;
      }
    }
    await attachPendingCarryForwardTasksToJob({
      jobId: job.id,
      propertyId: job.propertyId,
      scheduledDate: job.scheduledDate,
      startTime: job.startTime,
    });
    const jobTasks = await listCleanerJobTasks(job.id);

    // Previous-clean laundry cycle: the cycle BELONGING TO THE PREVIOUS CLEAN
    // of this property (its pickup/drop feeds THIS clean's fresh linen). This
    // replaces the old `laundryGuidance` "last drop from any job" block, which
    // kept reading like another property/job's laundry.
    const previousLaundryCycle = isLaundryUpdateEligible(job, job.property)
      ? await getPreviousCleanLaundryCycle(db, job.propertyId, job.id, job.scheduledDate)
      : null;

    // Which template this job renders — resolved by the SHARED pure rule in
    // lib/forms/resolve-job-template.ts (job pin → property override → newest
    // active global, property/job-scoped rows excluded from the global
    // fallback, fully deterministic tie-break).
    // Every consumer (this route, the progress estimator, the builder's impact
    // panel) uses that one function, so "the admin edited a different row than
    // the job renders" can be diagnosed instead of guessed at.
    const effectiveForm = await resolveEffectiveJobForm(job, settings);
    const { configuredPropertyTemplateId, templateSource } = effectiveForm;

    let inventoryStock: any[] = [];
    // A failed stock read no longer fails the whole form: the Stock used
    // table shows "could not be loaded" with a retry instead of "no items".
    let stockReadFailed = false;
    if (job.property.inventoryEnabled) {
      try {
        inventoryStock = await readPropertyStockForForm(job.propertyId);
      } catch (stockReadError) {
        console.error("[job form] property stock read failed", stockReadError);
        inventoryStock = [];
        stockReadFailed = true;
      }
    }
    // The Stock used table's list: the FULL property stock (not narrowed by
    // the block's inventoryConfig), cleaner-safe fields only (no cost, par,
    // threshold or supplier).
    const stockTable: StockTableStock = !job.property.inventoryEnabled
      ? { status: "ready", tracked: false, items: [] }
      : stockReadFailed
        ? { status: "unavailable", message: "The property's stock list could not be loaded." }
        : { status: "ready", tracked: true, items: toStockTableItems(inventoryStock) };

    // Restock needs for the job-start gate: items at/under their reorder
    // threshold, with the quantity needed to reach par. Empty when inventory is
    // disabled for the property (inventoryStock stays []).
    const restockNeeds = inventoryStock
      .filter((row: any) => Number(row?.onHand ?? 0) <= Number(row?.reorderThreshold ?? 0))
      .map((row: any) => ({
        name: String(row?.item?.name ?? "Item"),
        needed: Math.max(0, Number(row?.parLevel ?? 0) - Number(row?.onHand ?? 0)),
        unit: row?.item?.unit ?? null,
      }))
      .filter((r: any) => r.needed > 0);

    // Job-start accountability gate flag (Phase 2b) — read defensively; defaults
    // ON unless explicitly disabled. Surfaced so the cleaner portals know whether
    // to enforce the confirmation gate (server-side remains authoritative).
    const requireJobStartConfirmation =
      (settings as unknown as {
        accountability?: { requireJobStartConfirmation?: boolean };
      }).accountability?.requireJobStartConfirmation !== false;

    // Does an UNTICKED required checkbox block submit? Admin opt-in, default OFF
    // (generated checklist items are checkbox+required, so ON makes the whole
    // checklist mandatory). Surfaced here so the cleaner's client-side gate runs
    // the SAME pure rule with the SAME flag the submit route enforces.
    const requiredChecklistTicksBlockSubmit =
      (settings as unknown as {
        accountability?: { requiredChecklistTicksBlockSubmit?: boolean };
      }).accountability?.requiredChecklistTicksBlockSubmit === true;

    // "No photo taken" exemption — admin-granted per cleaner in settings. The
    // submit route re-checks the grant; this only tells the renderer whether
    // to show the option at all.
    const canUseNoPhoto =
      session.user.role === Role.CLEANER &&
      ((settings as unknown as { noPhotoExemptCleanerIds?: string[] }).noPhotoExemptCleanerIds ?? []).includes(
        session.user.id
      );

    const cleanerTimeLogs =
      session.user.role === Role.CLEANER
        ? await db.timeLog.findMany({
            where: { jobId: job.id, userId: session.user.id },
            select: { id: true, startedAt: true, stoppedAt: true, durationM: true },
            orderBy: { startedAt: "asc" },
          })
        : [];
    // Has ANY cleaner on this job started? Drives checklist visibility for a
    // second cleaner joining an in-progress clean (their own timeLogs are empty,
    // which used to pin them on Set-up behind the start gate). Pay/time stay
    // strictly per-cleaner — see lib/cleaner/team-state.ts.
    const teamTimeLog = await db.timeLog.findFirst({
      where: { jobId: job.id },
      select: { id: true },
    });
    const teamStarted = isTeamStarted({
      jobStatus: job.status,
      anyTeamTimeLog: Boolean(teamTimeLog),
    });

    const activeTimeLog =
      cleanerTimeLogs.length > 0
        ? [...cleanerTimeLogs].reverse().find((log) => !log.stoppedAt) ?? null
        : null;
    const completedSeconds = sumRecordedTimeLogSeconds(
      cleanerTimeLogs.filter((log) => log.stoppedAt)
    );
    const clockReview =
      activeTimeLog
        ? buildClockReview({
            job: {
              scheduledDate: job.scheduledDate,
              dueTime: job.dueTime,
              endTime: job.endTime,
              estimatedHours: job.estimatedHours,
            },
            startedAt: activeTimeLog.startedAt,
            completedDurationMinutes: Math.round(completedSeconds / 60),
            settings,
          })
        : null;
    const unresolvedCarryForwardTasks = await db.issueTicket.findMany({
      where: {
        status: { not: "RESOLVED" },
        title: { startsWith: "Carry-forward task" },
        job: { propertyId: job.propertyId },
      },
      include: {
        job: {
          select: {
            id: true,
            scheduledDate: true,
          },
        },
      },
      orderBy: [{ createdAt: "asc" }],
    });
    let expectedStartDate: string;
    try {
      expectedStartDate = format(toZonedTime(job.scheduledDate, settings.timezone || "Australia/Sydney"), "yyyy-MM-dd");
    } catch {
      expectedStartDate = format(toZonedTime(job.scheduledDate, "Australia/Sydney"), "yyyy-MM-dd");
    }
    const continuationProgressSnapshot = await getApprovedContinuationProgressSnapshot(job.id);

    // Recurring-issue watch-outs for the job-start card (Phase 7a). Never fails
    // the route — the helper degrades to [] internally.
    const recurringIssues = await getJobStartReminders(job.id).catch(() => [] as string[]);

    // Rework job → replace the normal checklist with a dynamic one built from the
    // QA-flagged areas: one section per area showing QA's photo + note and a
    // required "after" photo upload. Reuses a hidden per-job-type template row so
    // the resulting FormSubmission still satisfies its template FK.
    const templateWithExtras = await resolveTemplateReferenceUrls(effectiveForm.template);
    const currentAssignment =
      session.user.role === Role.CLEANER
        ? job.assignments.find((assignment) => assignment.userId === session.user.id) ?? null
        : null;
    const transferCandidates =
      canActAs(session.user.heldRoles ?? [session.user.role as Role], [Role.CLEANER])
        ? await db.user.findMany({
            where: {
              isActive: true,
              id: { not: session.user.id },
              ...holdsRoleWhere(Role.CLEANER),
            },
            select: {
              id: true,
              name: true,
              email: true,
            },
            orderBy: [{ name: "asc" }, { email: "asc" }],
            take: 100,
          })
        : [];

    // Client / office / guest contact numbers surfaced to the cleaner. The
    // client name+phone are only present when the toggle is on (the relation is
    // otherwise not even selected). The raw `property.client` relation is
    // stripped from the returned job so nothing beyond name+phone can leak, and
    // contact is returned as its own top-level key. Guest details come from the
    // reservation context; the office number from settings. Null only when there
    // is nothing at all to show.
    const rawPropertyClient = (job.property as any)?.client as
      | { name?: string | null; phone?: string | null }
      | null
      | undefined;
    if (job.property && "client" in (job.property as any)) {
      delete (job.property as any).client;
    }
    const clientName = includeClientContact ? rawPropertyClient?.name ?? null : null;
    const clientPhone = includeClientContact ? rawPropertyClient?.phone ?? null : null;
    const companyPhone = settings.companyPhone?.trim() ? settings.companyPhone.trim() : null;
    // Guests exist only on short-stay turnovers (2026-12-18): other cleans
    // carry no guest contacts, arriving guest or guest headcount, even when
    // the property has a maximum guest count on file.
    const shortStay = isShortStay(job.jobType);
    const guestName = shortStay ? jobMeta.reservationContext?.guestName ?? null : null;
    const guestPhone = shortStay ? jobMeta.reservationContext?.guestPhone ?? null : null;
    // The guest LEAVING before this clean, from the job's own reservation.
    const departingGuest = shortStay ? buildCleanerDepartingGuest(job.reservation) : null;
    const departingGuestName = departingGuest?.name ?? null;
    const departingGuestPhone = departingGuest?.phoneLabel ?? null;
    const contact =
      clientName || clientPhone || companyPhone || guestName || guestPhone || departingGuestPhone
        ? { clientName, clientPhone, companyPhone, guestName, guestPhone, departingGuestName, departingGuestPhone }
        : null;
    // The guest ARRIVING after this clean, trimmed for cleaner eyes. Name and
    // phone were already exposed above via `contact`; this adds only the
    // operationally useful extras (country, arrival time, headcount). The
    // builder nulls the guest's email, profile link and reservation code —
    // none of that helps clean a property.
    const preparationContext = shortStay ? cleanerPreparationContext(jobMeta.reservationContext, job) : undefined;
    const nextGuestSummary = preparationContext ? buildCleanerGuestSummary(preparationContext) : null;
    const nextGuest = nextGuestSummary?.hasAnything ? nextGuestSummary : null;

    // Final check-up (R7): resolve the acknowledgement items server-side so the
    // cleaner dialog and the submit-route gate work from the same list. Admin
    // requests = unified ADMIN jobTasks, falling back to the legacy
    // specialRequestTasks when no unified admin task exists (mirrors the submit
    // route's sanitizeAdminRequestedTasks source selection).
    const unifiedAdminTasks = jobTasks
      .filter((task) => task.source === "ADMIN")
      .map((task) => ({ id: String(task.id), title: String(task.title ?? "") }));
    const finalCheckupAdminRequests =
      unifiedAdminTasks.length > 0
        ? unifiedAdminTasks
        : (jobMeta.specialRequestTasks ?? []).map((task) => ({
            id: String(task.id),
            title: String(task.title ?? ""),
          }));
    const finalCheckupItems = resolveFinalCheckupItems(
      settings,
      { jobType: job.jobType },
      {
        guestSummary: shortStay ? guestSummaryFromReservation(jobMeta.reservationContext) : undefined,
        adminRequests: finalCheckupAdminRequests,
      }
    );

    // Did THIS cleaner tap a tag on THIS job? The job-level check-in fields
    // cannot answer that — one left behind by a previous assignee is not my
    // arrival — and the difference decides whether the clock-in still has to
    // demand a GPS fix.
    const nfcArrival = Boolean(
      await db.nfcScanEvent
        .findFirst({
          where: { jobId: job.id, userId: session.user.id, outcome: "ACCEPTED" },
          select: { id: true },
        })
        .catch(() => null)
    );

    // Maintenance visits booked at this property for this job's day. The
    // client schedules these; almost every consequence lands on the cleaner
    // — whether they open the door, whether they clean before or after,
    // which rooms will be unusable — so the plan has to reach them.
    const maintenanceVisits = (
      await db.propertyMaintenanceItem
        .findMany({
          where: {
            propertyId: job.propertyId,
            NOT: { visitPlan: { equals: Prisma.DbNull } },
            scheduledFor: {
              gte: new Date(job.scheduledDate.getTime() - 24 * 60 * 60 * 1000),
              lte: new Date(job.scheduledDate.getTime() + 24 * 60 * 60 * 1000),
            },
          },
          select: { id: true, title: true, visitPlan: true },
          take: 10,
        })
        .catch(() => [])
    )
      .map((item) => {
        const plan = parseVisitPlan(item.visitPlan);
        // Same Sydney day only. The query window is deliberately wider so a
        // late-evening visit either side is considered, but the decision is
        // the calendar day the cleaner is actually working.
        if (!plan || !visitIsOnDay(plan, job.scheduledDate)) return null;
        return describeVisitForCleaner(plan, item.title);
      })
      .filter(Boolean);

    let resolvedFormRevision: string | null = null;
    let formContractError: string | null = null;
    try {
      if (effectiveForm.template) resolvedFormRevision = jobFormRevision({ template: effectiveForm.template,
        job, settings, canUseNoPhoto, finalCheckupItems });
    } catch (error) {
      // Preserve legacy rendering during rollout. v2 explicitly declines a
      // contract it cannot evaluate without disclosing private property data.
      if (!(error instanceof UnsupportedFormPropertyConditionError)) throw error;
      formContractError = error.message;
    }
    // The office views share these queries; a cleaner gets the working details
    // of the job and their own pay, not the client price or colleagues' pay.
    const cleanerViewer = session.user.role === Role.CLEANER;
    const accessWindow = cleanerAccessWindow({
      responseStatus: currentAssignment?.responseStatus,
      scheduledDate: job.scheduledDate,
      jobStatus: job.status,
    });
    // The cleaner's own timing confirmation, so their job screen can ask again
    // after the office changes the time (lib/jobs/own-timing-ack.ts).
    // Pilot "Property reminders": off → null, the briefing list from before the pilot.
    const pilotSubject = { userId: session.user.id, propertyId: job.propertyId };
    const briefingProperty = await reminderSource(job.property, pilotSubject, job.id);
    const timingAck = cleanerViewer
      ? await loadOwnTimingAck({ jobId: job.id, meta: jobMeta, userId: session.user.id, property: briefingProperty })
      : null;
    // The raw amenity JSON stays on the server: the payload carries only the
    // facts a form rule may read (hasLivePlants) and the automatic reminders.
    const propertyReminders = resolvePropertyReminders(briefingProperty);
    // Smart property reminders beyond the briefing (pilot "Property reminders"):
    // room sections, before leaving, and "More notes". Null when the pilot is off.
    const propertyReminderPlan = await jobReminderPlanPayload(briefingProperty, templateWithExtras?.schema, job.id, session.user.id);
    /** Pilot features that change this cleaner's job screen, decided on the server. */
    const pilots: CleanerJobPilots = {
      unusedCheck: cleanerViewer ? await unusedCheckEnabled(pilotSubject) : false,
      cleanerJobFlow: cleanerViewer ? await cleanerJobFlowOn(db, { jobId: job.id, userId: session.user.id, propertyId: job.propertyId }) : false,
      checkinLocation: cleanerViewer ? await isPilotOn("checkin-location", pilotSubject) : false,
      beforeStartExtras: cleanerViewer ? await isPilotOn("before-start-extras", pilotSubject) : false,
    };
    // Photo questions the office allowed this job to be submitted without
    // (honoured whatever the pilot state; the submit route re-reads them).
    const evidenceOverride = { allowedFieldIds: cleanerViewer ? await allowedEvidenceFields(db, job.id) : [] };
    // Pilot "New cleaner job flow" (item 3): a "Looks unused" question still
    // waiting holds the submit (the submit route re-checks).
    const unusedCheckHold = pilots.cleanerJobFlow
      ? (await db.jobUnusedCheck.findUnique({ where: { openForJobId: job.id }, select: { id: true } })) !== null
      : false;
    const payloadJob = { ...job, property: job.property ? withJobFormPropertyFacts(job.property) : job.property };
    return NextResponse.json({
      job: cleanerViewer
        ? accessWindow === "OPEN"
          ? redactJobForCleaner(payloadJob, session.user.id)
          : withoutPropertyAccess(redactJobForCleaner(payloadJob, session.user.id))
        : payloadJob,
      /** Automatic reminders from the property's facts (live plants), listed in Read first. */
      propertyReminders,
      propertyReminderPlan,
      pilots,
      evidenceOverride,
      unusedCheckHold,
      /** Why access details are absent, when they are (cleaner only). */
      accessWindow: cleanerViewer ? accessWindow : "OPEN",
      accessUnavailableReason: cleanerViewer ? accessWindowMessage(accessWindow) : null,
      draftIdentity: cleanerDraftIdentity(session, params.id),
      /** CLASSIC records usage as answers and deducts on submit; SCAN adjusts
       *  the shelf immediately. Both work — this only decides which control
       *  the job form renders. */
      stockUpdateMode: settings.cleanerPortalVisibility?.stockUpdateMode ?? "CLASSIC",
      maintenanceVisits,
      /** This cleaner arrived by tapping the property's NFC tag. */
      nfcArrival,
      contact,
      nextGuest,
      departingGuest,
      jobMeta: {
        ...(cleanerViewer ? redactJobMetaForCleaner(jobMeta, session.user.id) : jobMeta),
        reservationContext: preparationContext,
      },
      jobTasks,
      jobTimingHighlights,
      /** Same labels as jobTimingHighlights (R6c) — explicit name for the v2 UI. */
      timingHighlights: jobTimingHighlights,
      /** Structured early-check-in / late-checkout rules for distinct chips. */
      timingRules,
      /** This cleaner's confirmation of those rules (cleaner only; null otherwise). */
      timingAck,
      /** Pre-submit acknowledgement items (R7); empty = no dialog, no gate. */
      finalCheckup: { items: finalCheckupItems },
      keyPickupLocation,
      payForJob,
      /** The cleaner's OWN adjustments on this job (canonical summary shape). */
      payAdjustmentsForJob,
      /** payForJob + approved adjustments — what this job will actually pay. */
      payTotalForJob,
      continuationProgressSnapshot,
      viewerName: session.user.name ?? session.user.email ?? "Cleaner",
      branding: {
        companyName: settings.companyName,
        logoUrl: settings.logoUrl,
        evidenceStamp: settings.evidenceStamp,
      },
      template: templateWithExtras,
      formRevision: resolvedFormRevision,
      formContractError,
      submittable: effectiveForm.submittable,
      templateSource,
      configuredPropertyTemplateId,
      // Template-level inventory selection (R8a): the stock list the cleaner
      // can record usage against is narrowed to the template's configured
      // items. restockNeeds (above) deliberately stays computed from the FULL
      // stock list — low-stock warnings are property facts, not form config.
      inventoryStock: filterStockByConfig(
        inventoryStock,
        normalizeInventoryConfig((templateWithExtras?.schema as any)?.inventoryConfig)
      ),
      stockTable,
      restockNeeds,
      recurringIssues,
      requireJobStartConfirmation,
      requiredChecklistTicksBlockSubmit,
      canUseNoPhoto,
      carryForwardTasks: unresolvedCarryForwardTasks.map((ticket) => ({
        id: ticket.id,
        description: ticket.description,
        sourceJobId: ticket.jobId,
        sourceScheduledDate: ticket.job?.scheduledDate,
      })),
      canUseSelectAll:
        session.user.role === Role.CLEANER &&
        settings.selectAllAllowedCleanerIds.includes(session.user.id),
      canClockOutWithoutForm:
        session.user.role === Role.CLEANER &&
        settings.clockOutWithoutFormAllowedCleanerIds.includes(session.user.id),
      startVerification: {
        timezone: settings.timezone,
        requireDateMatch: settings.cleanerStartRequireDateMatch,
        requireChecklistConfirm: settings.cleanerStartRequireChecklistConfirm,
        expectedDate: expectedStartDate,
      },
      assignmentState: currentAssignment
        ? {
            id: currentAssignment.id,
            responseStatus: currentAssignment.responseStatus,
            respondedAt: currentAssignment.respondedAt,
          }
        : null,
      transferCandidates: cleanerViewer ? redactTransferCandidates(transferCandidates) : transferCandidates,
      /** Any cleaner on this job has started — unlocks the checklist for co-cleaners. */
      teamStarted,
      timeState: {
        completedSeconds,
        isRunning: Boolean(activeTimeLog),
        activeStartedAt: activeTimeLog?.startedAt ?? null,
        activeTimeLogId: activeTimeLog?.id ?? null,
        maxAllowedTotalSeconds:
          clockReview?.allowedDurationMinutes != null
            ? (Math.round(completedSeconds / 60) + clockReview.allowedDurationMinutes) * 60
            : null,
        maxAllowedActiveSeconds:
          clockReview?.allowedDurationMinutes != null
            ? clockReview.allowedDurationMinutes * 60
            : null,
        suggestedStoppedAt: clockReview?.suggestedStoppedAt?.toISOString() ?? null,
        limitSource: clockReview?.source ?? null,
        exceedsAllowedDuration: clockReview?.exceedsAllowedDuration ?? false,
      },
      laundryState: job.laundryTask
        ? {
            status: job.laundryTask.status,
            savedUpdate: savedCleanerLaundryUpdate(job.laundryTask.confirmations),
            recordedLaundryBagCount: cleanerBagBaseline([...job.laundryTask.confirmations].reverse())?.count ?? null,
            readinessBaselineRecorded: recordedCleanerReadiness([...job.laundryTask.confirmations].reverse()) !== null,
            noPickupRequired: job.laundryTask.noPickupRequired,
            skipReasonCode: job.laundryTask.skipReasonCode,
            skipReasonNote: job.laundryTask.skipReasonNote,
            adminOverrideNote: job.laundryTask.adminOverrideNote,
            updatedAt: job.laundryTask.updatedAt,
            latestConfirmation: job.laundryTask.confirmations[0]
              ? {
                  laundryReady: job.laundryTask.confirmations[0].laundryReady,
                  bagLocation: job.laundryTask.confirmations[0].bagLocation,
                  photoUrl: job.laundryTask.confirmations[0].photoUrl,
                  notes: job.laundryTask.confirmations[0].notes,
                  createdAt: job.laundryTask.confirmations[0].createdAt,
                }
              : null,
          }
        : null,
      laundryBagLocationOptions: settings.laundryBagLocationOptions,
      /** Laundry cycle of the PREVIOUS clean at this property (feeds this clean). */
      previousLaundryCycle,
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err: any) {
    const status =
      err?.message === "UNAUTHORIZED" ? 401 : err?.message === "FORBIDDEN" ? 403 : 400;
    return NextResponse.json({ error: err.message }, { status });
  }
}

/**
 * The property's active stock rows with their item (no supplier or cost).
 * Falls back to a category-derived location when the InventoryItem.location
 * migration is not applied yet.
 */
async function readPropertyStockForForm(propertyId: string): Promise<any[]> {
  try {
    return await db.propertyStock.findMany({
      where: {
        propertyId,
        item: { isActive: true },
      },
      include: {
        item: {
          select: {
            id: true,
            name: true,
            sku: true,
            category: true,
            location: true,
            unit: true,
          },
        },
      },
      orderBy: [{ item: { location: "asc" } }, { item: { category: "asc" } }, { item: { name: "asc" } }],
    });
  } catch (stockErr: any) {
    // Backward compatibility if DB migration for InventoryItem.location is not applied yet.
    if (stockErr?.code !== "P2022" && !String(stockErr?.message ?? "").includes("location")) {
      throw stockErr;
    }
    const fallback = await db.propertyStock.findMany({
      where: {
        propertyId,
        item: { isActive: true },
      },
      include: {
        item: {
          select: {
            id: true,
            name: true,
            sku: true,
            category: true,
            unit: true,
          },
        },
      },
      orderBy: [{ item: { category: "asc" } }, { item: { name: "asc" } }],
    });
    return fallback.map((row) => ({
      ...row,
      item: {
        ...row.item,
        location: inferInventoryLocationFromCategory(row.item?.category),
      },
    }));
  }
}

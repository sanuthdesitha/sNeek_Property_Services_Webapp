import { assertSafePublicUrl } from "@/lib/security/ssrf";
import { mobilePendingMarker } from "@/lib/notifications/mobile-outbox-marker";
import ICAL from "ical.js";
import { incomingStayDates, nextIncomingStay } from "./stay-dates";
import { db } from "@/lib/db";
import { logger } from "@/lib/logger";
import { reserveJobNumber } from "@/lib/jobs/job-number";
import { parseJobInternalNotes, serializeJobInternalNotes, type JobReservationContext } from "@/lib/jobs/meta";
import { resolveAirbnbTurnoverTimes } from "@/lib/ical/times";
import { classifySameDayCheckinPriority } from "@/lib/jobs/priority";
import { SyncStatus, NotificationChannel, NotificationStatus } from "@prisma/client";
import { addDays } from "date-fns";
import { toZonedTime } from "date-fns-tz";
import { DEFAULT_ICAL_SYNC_OPTIONS, parseIntegrationNotes, type IcalSyncOptions } from "@/lib/ical/options";
import { applyLaundryPlanDraft, refreshLaundrySyncDraftForProperty, todaySydneyDateOnlyForLaundryPlanner } from "@/lib/laundry/planner";
import { clearPendingLaundrySyncDraftForProperty, notifyLaundryTeamsForApprovedSyncDraft } from "@/lib/laundry/sync-draft";
import { attachPendingAdminTasksToJob, attachPendingCarryForwardTasksToJob } from "@/lib/job-tasks/service";
import { notifyAutoSyncChanges } from "@/lib/ical/notifications";
import { assignPreferredCleanerIfAvailable } from "@/lib/jobs/preferred-cleaner";
import { loadSchedulingRuleBook } from "@/lib/scheduling-rules/store";
import type { RuleBook } from "@/lib/scheduling-rules/book";
import {
  ICAL_FEED_TIMEOUT_MS,
  ICAL_INTERRUPTED_RUN_AFTER_MS,
  ICAL_LEGACY_DUE_INTERVAL_MS,
  ICAL_PRUNABLE_JOB_STATUSES,
  ICAL_SYNC_CONCURRENCY as ICAL_SYNC_CONCURRENCY_VALUE,
  ICAL_TERMINAL_JOB_STATUSES,
} from "@/lib/scheduling-rules/constants";
import { getAppSettings } from "@/lib/settings";
import { resolvePropertyCleanHours } from "@/lib/properties/clean-hours";
import { loadNotificationWording } from "@/lib/notifications/wording/render";
import { deriveGuestName, isBlockedBooking, parseGuestDescription } from "@/lib/ical/guest-details";

type SyncMode = "MANUAL" | "AUTO";

type ReservationState = {
  id: string;
  uid: string;
  startDate: string;
  endDate: string;
  summary: string | null;
  /**
   * Derived from the feed (lib/ical/guest-details.ts). Optional: snapshots
   * written before 2026-12-03 have no guest name, and their undo neither
   * compares nor restores it.
   */
  guestName?: string | null;
  reservationCode: string | null;
  guestPhone: string | null;
  guestEmail: string | null;
  guestProfileUrl: string | null;
  adults: number | null;
  children: number | null;
  infants: number | null;
  locationText: string | null;
  geoLat: number | null;
  geoLng: number | null;
  checkinAtLocal: string | null;
  checkoutAtLocal: string | null;
  source: string | null;
};

type JobState = {
  id: string;
  reservationId: string;
  scheduledDate: string;
  startTime: string | null;
  dueTime: string | null;
  estimatedHours: number | null;
  internalNotes: string | null;
  status: string;
  priorityBucket: number;
  priorityReason: string | null;
  sameDayCheckin: boolean;
  sameDayCheckinTime: string | null;
};

type ParsedFeedEvent = {
  stayDates: ReturnType<typeof incomingStayDates>;
  uid: string;
  startDate: Date;
  endDate: Date;
  summary: string | null;
  /** The guest's name, derived from DESCRIPTION / SUMMARY; null when unknown or blocked. */
  guestName: string | null;
  /** A blocked date or unavailable hold (lib/ical/guest-details isBlockedBooking). */
  blocked: boolean;
  reservationCode: string | null;
  guestPhone: string | null;
  guestEmail: string | null;
  guestProfileUrl: string | null;
  adults: number | null;
  children: number | null;
  infants: number | null;
  locationText: string | null;
  geoLat: number | null;
  geoLng: number | null;
  checkinAtLocal: Date | null;
  checkoutAtLocal: Date | null;
};

export type IcalSyncSnapshot = {
  reservations: Array<{
    id: string;
    uid: string;
    created: boolean;
    before: ReservationState | null;
    after: ReservationState;
  }>;
  jobs: Array<{
    id: string;
    reservationId: string;
    created: boolean;
    before: JobState | null;
    after: JobState;
  }>;
};

export type IcalSyncSummary = {
  feedEvents: number;
  duplicateFeedEvents: number;
  ignoredPastEvents: number;
  reservationsCreated: number;
  reservationsUpdated: number;
  reservationsUnchanged: number;
  jobsCreated: number;
  jobsUpdated: number;
  jobsSkippedConflict: number;
  assignedShiftsCleared: number;
  warnings: string[];
};

// Cancelled (Wave E) is the office's decision: the feed never updates or revives it.
const TERMINAL_SYNC_JOB_STATUSES = new Set<string>(ICAL_TERMINAL_JOB_STATUSES);

export interface SyncPropertyIcalOptions {
  triggeredById?: string | null;
  mode?: SyncMode;
}

export interface UndoIcalSyncOptions {
  propertyId: string;
  runId: string;
  revertedById?: string | null;
}

const AUTO_SYNC_INTERVAL_MS = ICAL_LEGACY_DUE_INTERVAL_MS;

function icalDateToUtcDateOnly(value: ICAL.Time): Date {
  return new Date(Date.UTC(value.year, value.month - 1, value.day));
}

function icalTimeToDate(value: ICAL.Time | null | undefined): Date | null {
  if (!value) return null;
  try {
    return value.toJSDate();
  } catch {
    return null;
  }
}

function normalizeEstimatedHours(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return Number(value.toFixed(2));
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Number(parsed.toFixed(2));
    }
  }
  return null;
}

function getPropertyDefaultEstimatedHours(accessInfo: unknown): number | null {
  if (!accessInfo || typeof accessInfo !== "object" || Array.isArray(accessInfo)) return null;
  return normalizeEstimatedHours((accessInfo as Record<string, unknown>).defaultCleanDurationHours);
}

function getPropertyMaxGuestCount(accessInfo: unknown): number | null {
  if (!accessInfo || typeof accessInfo !== "object" || Array.isArray(accessInfo)) return null;
  const raw = Number((accessInfo as Record<string, unknown>).maxGuestCount);
  if (!Number.isInteger(raw) || raw < 1) return null;
  return raw;
}

function buildReservationContext(input: {
  summary?: string | null;
  reservationCode?: string | null;
  guestPhone?: string | null;
  guestEmail?: string | null;
  guestProfileUrl?: string | null;
  adults?: number | null;
  children?: number | null;
  infants?: number | null;
  locationText?: string | null;
  geoLat?: number | null;
  geoLng?: number | null;
  checkinAtLocal?: Date | string | null;
  checkoutAtLocal?: Date | string | null;
}): JobReservationContext | undefined {
  const next: JobReservationContext = {};
  const assignString = (
    key:
      | "guestName"
      | "reservationCode"
      | "guestPhone"
      | "guestEmail"
      | "guestProfileUrl"
      | "locationText",
    value: unknown
  ) => {
    if (typeof value !== "string") return;
    const trimmed = value.trim();
    if (trimmed) next[key] = trimmed;
  };

  assignString("guestName", input.summary);
  assignString("reservationCode", input.reservationCode);
  assignString("guestPhone", input.guestPhone);
  assignString("guestEmail", input.guestEmail);
  assignString("guestProfileUrl", input.guestProfileUrl);
  assignString("locationText", input.locationText);

  const assignCount = (key: "adults" | "children" | "infants", value: number | null | undefined) => {
    if (typeof value === "number" && Number.isInteger(value) && value >= 0) next[key] = value;
  };
  assignCount("adults", input.adults);
  assignCount("children", input.children);
  assignCount("infants", input.infants);
  const totalGuests =
    Number(next.adults ?? 0) +
    Number(next.children ?? 0) +
    Number(next.infants ?? 0);
  if (totalGuests > 0) {
    next.preparationGuestCount = totalGuests;
    next.preparationSource = "INCOMING_BOOKING";
  }

  if (typeof input.geoLat === "number" && Number.isFinite(input.geoLat)) next.geoLat = Number(input.geoLat.toFixed(6));
  if (typeof input.geoLng === "number" && Number.isFinite(input.geoLng)) next.geoLng = Number(input.geoLng.toFixed(6));

  const toIso = (value: Date | string | null | undefined) => {
    if (!value) return undefined;
    if (value instanceof Date) return value.toISOString();
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
  };
  const checkinAtLocal = toIso(input.checkinAtLocal);
  const checkoutAtLocal = toIso(input.checkoutAtLocal);
  if (checkinAtLocal) next.checkinAtLocal = checkinAtLocal;
  if (checkoutAtLocal) next.checkoutAtLocal = checkoutAtLocal;

  return Object.keys(next).length > 0 ? next : undefined;
}

function mergeReservationContextIntoInternalNotes(
  currentInternalNotes: string | null | undefined,
  reservationContext: JobReservationContext | undefined
) {
  const meta = parseJobInternalNotes(currentInternalNotes);
  if (!reservationContext) {
    if (!meta.reservationContext?.staySource) return currentInternalNotes ?? undefined;
    // Keep legacy guest metadata, but never retain a cancelled incoming stay
    // as a current forecast. Terminal jobs are excluded by the sync caller.
    reservationContext = { ...meta.reservationContext, stayStartDate: undefined, stayEndDate: undefined, staySource: undefined };
  }
  return (
    serializeJobInternalNotes({
      ...meta,
      reservationContext,
    }) ?? undefined
  );
}

function buildPropertyMaxGuestPreparationContext(maxGuestCount: number | null): JobReservationContext | undefined {
  if (!maxGuestCount || maxGuestCount < 1) return undefined;
  return {
    preparationGuestCount: maxGuestCount,
    preparationSource: "PROPERTY_MAX",
  };
}

function nullableText(value: unknown) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.toLowerCase() === "(no email alias available)") return null;
  if (trimmed.toLowerCase() === "(no url available)") return null;
  return trimmed;
}

function parseGeo(value: unknown) {
  if (typeof value !== "string") return { geoLat: null, geoLng: null };
  const raw = value.trim();
  if (!raw || !raw.includes(";")) return { geoLat: null, geoLng: null };
  const [latRaw, lngRaw] = raw.split(";");
  const geoLat = Number(latRaw);
  const geoLng = Number(lngRaw);
  return {
    geoLat: Number.isFinite(geoLat) ? geoLat : null,
    geoLng: Number.isFinite(geoLng) ? geoLng : null,
  };
}

function toLocalTimeString(value: Date | null | undefined) {
  if (!value) return null;
  return value.toLocaleTimeString("en-AU", {
    timeZone: "Australia/Sydney",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function parseFeedEvent(ev: ICAL.Event): ParsedFeedEvent | null {
  if (!ev.uid) return null;
  // Label variants, unknown placeholders and the reservation link are read by
  // lib/ical/guest-details (2026-12-03); the old exact-label map dropped them.
  const description = parseGuestDescription(ev.description);
  const geo = parseGeo((ev.component.getFirstPropertyValue("geo") as string | null | undefined) ?? null);
  const summary = ev.summary ?? null;
  const blocked = isBlockedBooking({
    summary,
    reservationCode: description.reservationCode,
    guestPhone: description.guestPhone,
    guestEmail: description.guestEmail,
  });
  return {
    uid: ev.uid,
    stayDates: incomingStayDates(ev),
    startDate: icalDateToUtcDateOnly(ev.startDate),
    endDate: icalDateToUtcDateOnly(ev.endDate),
    summary,
    guestName: blocked ? null : deriveGuestName({ summary, descriptionName: description.guestName }),
    blocked,
    reservationCode: nullableText(description.reservationCode),
    guestPhone: nullableText(description.guestPhone),
    guestEmail: nullableText(description.guestEmail),
    guestProfileUrl: nullableText(description.guestProfileUrl),
    adults: description.adults,
    children: description.children,
    infants: description.infants,
    locationText: nullableText((ev.location as string | null | undefined) ?? null),
    geoLat: geo.geoLat,
    geoLng: geo.geoLng,
    checkinAtLocal: icalTimeToDate(ev.startDate),
    checkoutAtLocal: icalTimeToDate(ev.endDate),
  };
}

function reservationState(row: {
  id: string;
  uid: string;
  startDate: Date;
  endDate: Date;
  summary: string | null;
  guestName?: string | null;
  reservationCode?: string | null;
  guestPhone?: string | null;
  guestEmail?: string | null;
  guestProfileUrl?: string | null;
  adults?: number | null;
  children?: number | null;
  infants?: number | null;
  locationText?: string | null;
  geoLat?: number | null;
  geoLng?: number | null;
  checkinAtLocal?: Date | null;
  checkoutAtLocal?: Date | null;
  source: string | null;
}): ReservationState {
  return {
    id: row.id,
    uid: row.uid,
    startDate: row.startDate.toISOString(),
    endDate: row.endDate.toISOString(),
    summary: row.summary ?? null,
    guestName: row.guestName ?? null,
    reservationCode: row.reservationCode ?? null,
    guestPhone: row.guestPhone ?? null,
    guestEmail: row.guestEmail ?? null,
    guestProfileUrl: row.guestProfileUrl ?? null,
    adults: row.adults ?? null,
    children: row.children ?? null,
    infants: row.infants ?? null,
    locationText: row.locationText ?? null,
    geoLat: row.geoLat ?? null,
    geoLng: row.geoLng ?? null,
    checkinAtLocal: row.checkinAtLocal?.toISOString() ?? null,
    checkoutAtLocal: row.checkoutAtLocal?.toISOString() ?? null,
    source: row.source ?? null,
  };
}

function jobState(row: {
  id: string;
  reservationId: string | null;
  scheduledDate: Date;
  startTime: string | null;
  dueTime: string | null;
  estimatedHours?: number | null;
  internalNotes?: string | null;
  status: string;
  priorityBucket?: number;
  priorityReason?: string | null;
  sameDayCheckin?: boolean;
  sameDayCheckinTime?: string | null;
}): JobState | null {
  if (!row.reservationId) return null;
  return {
    id: row.id,
    reservationId: row.reservationId,
    scheduledDate: row.scheduledDate.toISOString(),
    startTime: row.startTime ?? null,
    dueTime: row.dueTime ?? null,
    estimatedHours: normalizeEstimatedHours(row.estimatedHours),
    internalNotes: row.internalNotes ?? null,
    status: row.status,
    priorityBucket: row.priorityBucket ?? 4,
    priorityReason: row.priorityReason ?? null,
    sameDayCheckin: row.sameDayCheckin === true,
    sameDayCheckinTime: row.sameDayCheckinTime ?? null,
  };
}

function sameReservationState(current: ReservationState, compare: ReservationState) {
  return (
    current.startDate === compare.startDate &&
    current.endDate === compare.endDate &&
    (current.summary ?? null) === (compare.summary ?? null) &&
    // Snapshots from before 2026-12-03 carry no guest name: not compared then.
    (compare.guestName === undefined || (current.guestName ?? null) === (compare.guestName ?? null)) &&
    (current.reservationCode ?? null) === (compare.reservationCode ?? null) &&
    (current.guestPhone ?? null) === (compare.guestPhone ?? null) &&
    (current.guestEmail ?? null) === (compare.guestEmail ?? null) &&
    (current.guestProfileUrl ?? null) === (compare.guestProfileUrl ?? null) &&
    (current.adults ?? null) === (compare.adults ?? null) &&
    (current.children ?? null) === (compare.children ?? null) &&
    (current.infants ?? null) === (compare.infants ?? null) &&
    (current.locationText ?? null) === (compare.locationText ?? null) &&
    (current.geoLat ?? null) === (compare.geoLat ?? null) &&
    (current.geoLng ?? null) === (compare.geoLng ?? null) &&
    (current.checkinAtLocal ?? null) === (compare.checkinAtLocal ?? null) &&
    (current.checkoutAtLocal ?? null) === (compare.checkoutAtLocal ?? null) &&
    (current.source ?? null) === (compare.source ?? null)
  );
}

function sameJobState(current: JobState, compare: JobState) {
  return (
    current.scheduledDate === compare.scheduledDate &&
    (current.startTime ?? null) === (compare.startTime ?? null) &&
    (current.dueTime ?? null) === (compare.dueTime ?? null) &&
    (current.estimatedHours ?? null) === (compare.estimatedHours ?? null) &&
    (current.internalNotes ?? null) === (compare.internalNotes ?? null) &&
    current.status === compare.status &&
    current.priorityBucket === compare.priorityBucket &&
    (current.priorityReason ?? null) === (compare.priorityReason ?? null) &&
    current.sameDayCheckin === compare.sameDayCheckin &&
    (current.sameDayCheckinTime ?? null) === (compare.sameDayCheckinTime ?? null)
  );
}

function buildEmptySummary(): IcalSyncSummary {
  return {
    feedEvents: 0,
    duplicateFeedEvents: 0,
    ignoredPastEvents: 0,
    reservationsCreated: 0,
    reservationsUpdated: 0,
    reservationsUnchanged: 0,
    jobsCreated: 0,
    jobsUpdated: 0,
    jobsSkippedConflict: 0,
    assignedShiftsCleared: 0,
    warnings: [],
  };
}

function getTodaySydneyUtcDateOnly() {
  const sydneyNow = toZonedTime(new Date(), "Australia/Sydney");
  return new Date(Date.UTC(sydneyNow.getFullYear(), sydneyNow.getMonth(), sydneyNow.getDate()));
}

function parseSyncOptions(notes: string | null | undefined): IcalSyncOptions {
  return parseIntegrationNotes(notes).syncOptions ?? { ...DEFAULT_ICAL_SYNC_OPTIONS };
}

/**
 * The guest name a sync writes on an existing booking row: the name derived
 * from the feed; when the feed names nobody (e.g. "Reserved") the row keeps
 * the name it has — the backfill's, or one set outside the sync — unless the
 * event is now a blocked date, which has no guest. Bookings are written only
 * by the sync (there is no office edit of a booking's guest); an item's
 * office-entered guest (`guestSource` MANUAL) lives on the item and is never
 * touched here.
 */
function nextReservationGuestName(event: ParsedFeedEvent, current: string | null): string | null {
  if (event.blocked) return null;
  return event.guestName ?? current ?? null;
}

async function createOrUpdateReservations(params: {
  propertyId: string;
  provider: string | null;
  events: ParsedFeedEvent[];
  summary: IcalSyncSummary;
  snapshot: IcalSyncSnapshot;
}) {
  const existingReservations = await db.reservation.findMany({
    where: {
      propertyId: params.propertyId,
      uid: { in: params.events.map((event) => event.uid) },
    },
  });
  const existingByUid = new Map(existingReservations.map((row) => [row.uid, row]));

  const touchedReservations: Array<{
    id: string;
    uid: string;
    startDate: Date;
    endDate: Date;
    summary: string | null;
    guestName: string | null;
    reservationCode: string | null;
    guestPhone: string | null;
    guestEmail: string | null;
    guestProfileUrl: string | null;
    adults: number | null;
    children: number | null;
    infants: number | null;
    locationText: string | null;
    geoLat: number | null;
    geoLng: number | null;
    checkinAtLocal: Date | null;
    checkoutAtLocal: Date | null;
    source: string | null;
  }> = [];

  for (const event of params.events) {
    const existing = existingByUid.get(event.uid);

    if (!existing) {
      const created = await db.reservation.create({
        data: {
          propertyId: params.propertyId,
          uid: event.uid,
          startDate: event.startDate,
          endDate: event.endDate,
          summary: event.summary,
          guestName: event.guestName,
          reservationCode: event.reservationCode,
          guestPhone: event.guestPhone,
          guestEmail: event.guestEmail,
          guestProfileUrl: event.guestProfileUrl,
          adults: event.adults,
          children: event.children,
          infants: event.infants,
          locationText: event.locationText,
          geoLat: event.geoLat,
          geoLng: event.geoLng,
          checkinAtLocal: event.checkinAtLocal,
          checkoutAtLocal: event.checkoutAtLocal,
          source: params.provider,
        },
      });
      params.summary.reservationsCreated += 1;
      params.snapshot.reservations.push({
        id: created.id,
        uid: created.uid,
        created: true,
        before: null,
        after: reservationState(created),
      });
      touchedReservations.push(created);
      continue;
    }

    const before = reservationState(existing);
    const guestName = nextReservationGuestName(event, existing.guestName);
    const nextState: ReservationState = {
      id: existing.id,
      uid: existing.uid,
      startDate: event.startDate.toISOString(),
      endDate: event.endDate.toISOString(),
      summary: event.summary ?? null,
      guestName,
      reservationCode: event.reservationCode ?? null,
      guestPhone: event.guestPhone ?? null,
      guestEmail: event.guestEmail ?? null,
      guestProfileUrl: event.guestProfileUrl ?? null,
      adults: event.adults ?? null,
      children: event.children ?? null,
      infants: event.infants ?? null,
      locationText: event.locationText ?? null,
      geoLat: event.geoLat ?? null,
      geoLng: event.geoLng ?? null,
      checkinAtLocal: event.checkinAtLocal?.toISOString() ?? null,
      checkoutAtLocal: event.checkoutAtLocal?.toISOString() ?? null,
      source: existing.source ?? params.provider ?? null,
    };

    if (sameReservationState(before, nextState)) {
      params.summary.reservationsUnchanged += 1;
      touchedReservations.push(existing);
      continue;
    }

    // Only the guest name differs: a fill of derived data (the first sync
    // after 2026-12-03, or after the backfill script missed a row). Written
    // quietly — not counted as a feed change, so no "reservations updated"
    // office alert — and not part of the run's undo snapshot.
    if (sameReservationState({ ...before, guestName: undefined }, { ...nextState, guestName: undefined })) {
      const filled = await db.reservation.update({ where: { id: existing.id }, data: { guestName } });
      params.summary.reservationsUnchanged += 1;
      touchedReservations.push(filled);
      continue;
    }

    const updated = await db.reservation.update({
      where: { id: existing.id },
      data: {
        startDate: event.startDate,
        endDate: event.endDate,
        summary: event.summary,
        guestName,
        reservationCode: event.reservationCode,
        guestPhone: event.guestPhone,
        guestEmail: event.guestEmail,
        guestProfileUrl: event.guestProfileUrl,
        adults: event.adults,
        children: event.children,
        infants: event.infants,
        locationText: event.locationText,
        geoLat: event.geoLat,
        geoLng: event.geoLng,
        checkinAtLocal: event.checkinAtLocal,
        checkoutAtLocal: event.checkoutAtLocal,
        source: existing.source ?? params.provider ?? undefined,
      },
    });
    params.summary.reservationsUpdated += 1;
    params.snapshot.reservations.push({
      id: updated.id,
      uid: updated.uid,
      created: false,
      before,
      after: reservationState(updated),
    });
    touchedReservations.push(updated);
  }

  return touchedReservations;
}

async function syncTurnoverJobsForReservations(params: {
  propertyId: string;
  property: {
    name: string;
    defaultCheckoutTime: string;
    defaultCheckinTime: string;
    defaultEstimatedHours: number | null;
    cleaningDurationMinutes: number | null;
    assignedCleaningHours: number | null;
    maxGuestCount: number | null;
    jobTimeSource: string;
  };
  reservations: Array<{
    id: string;
    endDate: Date;
    checkoutAtLocal: Date | null;
    summary: string | null;
    reservationCode: string | null;
    guestPhone: string | null;
    guestEmail: string | null;
    guestProfileUrl: string | null;
    adults: number | null;
    children: number | null;
    infants: number | null;
    locationText: string | null;
    geoLat: number | null;
    geoLng: number | null;
    checkinAtLocal: Date | null;
  }>;
  sameDayCheckinsByDate: Map<string, { checkinTime: string | null; reservationContext: JobReservationContext | undefined }>;
  summary: IcalSyncSummary;
  snapshot: IcalSyncSnapshot;
  syncOptions: IcalSyncOptions;
  /**
   * The published scheduling rules: a NEW turnover uses the live "ready by"
   * time; an existing one keeps the version it was created under unless a
   * later version was published with "re-plan existing".
   */
  ruleBook: RuleBook | null;
}) {
  if (!params.syncOptions.autoCreateTurnoverJobs) return;
  if (!params.ruleBook || params.reservations.length === 0) return;
  const ruleBook = params.ruleBook;
  const liveReadyBy = ruleBook.live.values["jobs.turnoverReadyByTime"];
  const readyByFor = (createdAt: Date) => ruleBook.forItem(createdAt).values["jobs.turnoverReadyByTime"];

  const existingJobs = await db.job.findMany({
    where: {
      reservationId: { in: params.reservations.map((reservation) => reservation.id) },
    },
    include: {
      assignments: {
        where: { removedAt: null },
        include: { user: { select: { id: true, name: true, email: true } } },
      },
    },
  });
  const existingByReservationId = new Map(existingJobs.map((job) => [job.reservationId, job]));

  // When jobTimeSource is "PROPERTY" (the default) the property's configured
  // default times are authoritative and must win over any iCal/reservation
  // event time. Only "ICAL" lets the imported feed times drive the job, falling
  // back to the property defaults when the feed omits a time.
  const useIcalTimes = params.property.jobTimeSource === "ICAL";

  // Expected duration for turnover jobs, and the value that DECIDES CLEANER
  // PAY: computeCleanerPay reads Job.estimatedHours and nothing else.
  //
  // assignedCleaningHours comes FIRST. It is the field the property page
  // actually edits, and it is documented in the schema as the first-class
  // single source for a property's clean length — but this function never
  // read it. Auto-created turnovers took cleaningDurationMinutes, else the
  // legacy accessInfo value, which the property CREATE form defaults to 3.
  //
  // The result was a property permanently stuck at 3h: an admin edited
  // "Assigned cleaning hours", it saved correctly, and the next sync built
  // tomorrow's jobs at 3h again. Editing an individual job worked, but only
  // for that job — which is exactly what "I can't change it permanently"
  // describes.
  //
  // The precedence now lives in lib/properties/clean-hours so this is not a
  // fourth private copy of it. `defaultEstimatedHours` is the caller's
  // already-resolved legacy value and stays as the final fallback.
  const defaultTurnoverHours =
    resolvePropertyCleanHours({
      assignedCleaningHours: params.property.assignedCleaningHours,
      cleaningDurationMinutes: params.property.cleaningDurationMinutes,
    }) ?? params.property.defaultEstimatedHours;

  for (const reservation of params.reservations) {
    const turnoverDate = reservation.endDate;
    const turnoverDateKey = turnoverDate.toISOString().slice(0, 10);
    const incomingCheckin = params.sameDayCheckinsByDate.get(turnoverDateKey);
    // Keep the actual arrival separately. The turnover resolver applies the
    // 15:00 readiness cutoff without rewriting booking/check-in facts.
    const sameDayCheckinTime = useIcalTimes
      ? incomingCheckin?.checkinTime ?? params.property.defaultCheckinTime
      : params.property.defaultCheckinTime;
    const priority = classifySameDayCheckinPriority({
      sameDayCheckin: Boolean(incomingCheckin),
      sameDayCheckinTime,
    });
    // startTime = clean start anchor = previous guest's checkout. Property
    // default wins unless the source is explicitly the iCal feed.
    const startTime = useIcalTimes
      ? toLocalTimeString(reservation.checkoutAtLocal) ?? params.property.defaultCheckoutTime
      : params.property.defaultCheckoutTime;
    const existingJob = existingByReservationId.get(reservation.id);
    const nextIncoming = nextIncomingStay(params.sameDayCheckinsByDate, turnoverDateKey, value => value.reservationContext?.stayStartDate);
    const reservationContext =
      nextIncoming?.reservationContext ?? buildPropertyMaxGuestPreparationContext(params.property.maxGuestCount);

    if (!existingJob && params.syncOptions.verifyExistingJobConflicts) {
      const conflict = await db.job.findFirst({
        where: {
          propertyId: params.propertyId,
          jobType: "AIRBNB_TURNOVER",
          reservationId: { not: reservation.id },
          scheduledDate: {
            gte: turnoverDate,
            lt: addDays(turnoverDate, 1),
          },
        },
        select: { id: true },
      });
      if (conflict) {
        params.summary.jobsSkippedConflict += 1;
        params.summary.warnings.push(
          `Skipped one turnover job because a conflicting Airbnb turnover job already exists for ${turnoverDate
            .toISOString()
            .slice(0, 10)}.`
        );
        continue;
      }
    }

    if (!existingJob) {
      const jobNumber = await reserveJobNumber(db);
      // New jobs normally carry no admin timing rules yet, but route through the
      // same resolver as the re-sync path so the two can never diverge.
      const createNotes = mergeReservationContextIntoInternalNotes(undefined, reservationContext);
      const createMeta = parseJobInternalNotes(createNotes);
      const createTimes = resolveAirbnbTurnoverTimes({
        reservationStartTime: startTime,
        reservationDueTime: sameDayCheckinTime,
        earlyCheckin: createMeta.earlyCheckin,
        lateCheckout: createMeta.lateCheckout,
      }, liveReadyBy);
      const created = await db.job.create({
        data: {
          jobNumber,
          propertyId: params.propertyId,
          reservationId: reservation.id,
          jobType: "AIRBNB_TURNOVER",
          status: "UNASSIGNED",
          scheduledDate: turnoverDate,
          startTime: createTimes.startTime ?? startTime,
          dueTime: createTimes.dueTime ?? sameDayCheckinTime,
          estimatedHours: defaultTurnoverHours ?? undefined,
          internalNotes: createNotes,
          priorityBucket: priority.priorityBucket,
          priorityReason: priority.priorityReason,
          sameDayCheckin: priority.sameDayCheckin,
          sameDayCheckinTime: priority.sameDayCheckinTime,
        },
      });
      await attachPendingCarryForwardTasksToJob({
        jobId: created.id,
        propertyId: created.propertyId,
        scheduledDate: created.scheduledDate,
        startTime: created.startTime,
      });
      await attachPendingAdminTasksToJob({
        jobId: created.id,
        propertyId: created.propertyId,
      });
      await assignPreferredCleanerIfAvailable({
        jobId: created.id,
        propertyId: created.propertyId,
        jobType: created.jobType,
      });
      const after = jobState(created);
      if (after) {
        params.snapshot.jobs.push({
          id: created.id,
          reservationId: reservation.id,
          created: true,
          before: null,
          after,
        });
      }
      params.summary.jobsCreated += 1;
      continue;
    }

    if (TERMINAL_SYNC_JOB_STATUSES.has(existingJob.status)) continue;

    // A booking was moved to a different turnover date while the job is already
    // assigned to a cleaner — that shift is no longer valid. Notify the assigned
    // cleaner(s), clear their shift, and move the job to the new date as
    // UNASSIGNED so ops can reassign. A manual admin reschedule is respected
    // (we never override a date someone set by hand).
    const newDateKey = turnoverDate.toISOString().slice(0, 10);
    const oldDateKey = existingJob.scheduledDate.toISOString().slice(0, 10);
    const dateMoved = newDateKey !== oldDateKey;
    const activeAssignments = (existingJob.assignments ?? []).filter((a) => a.removedAt == null);
    if (dateMoved && activeAssignments.length > 0 && existingJob.manuallyRescheduledAt == null) {
      const before = jobState(existingJob);
      // Re-apply the job's admin timing rules (early check-in / late checkout,
      // stored in internalNotes meta) so moving the booking never resets the
      // rule-driven start/due times back to the raw reservation times.
      const movedMeta = parseJobInternalNotes(existingJob.internalNotes);
      const movedTimes = resolveAirbnbTurnoverTimes({
        reservationStartTime: startTime,
        reservationDueTime: sameDayCheckinTime,
        earlyCheckin: movedMeta.earlyCheckin,
        lateCheckout: movedMeta.lateCheckout,
      }, readyByFor(existingJob.createdAt));
      await db.jobAssignment.updateMany({
        where: { jobId: existingJob.id, removedAt: null },
        data: { removedAt: new Date() },
      });
      const updated = await db.job.update({
        where: { id: existingJob.id },
        data: {
          scheduledDate: turnoverDate,
          startTime: movedTimes.startTime ?? startTime,
          dueTime: movedTimes.dueTime ?? sameDayCheckinTime,
          status: "UNASSIGNED",
          priorityBucket: priority.priorityBucket,
          priorityReason: priority.priorityReason,
          sameDayCheckin: priority.sameDayCheckin,
          sameDayCheckinTime: priority.sameDayCheckinTime,
        },
      });
      const recipientIds = Array.from(
        new Set(activeAssignments.map((a) => a.userId).filter((id): id is string => Boolean(id)))
      );
      if (recipientIds.length > 0) {
        const moved = (await loadNotificationWording("job.skipped_or_cancelled")).render("booking-moved", "INBOX", { propertyName: params.property.name, oldDate: oldDateKey, newDate: newDateKey });
        await db.notification.createMany({
          data: recipientIds.map((userId) => ({
            userId,
            jobId: updated.id,
            externalId: mobilePendingMarker("jobs"),
            channel: NotificationChannel.PUSH,
            subject: moved.title,
            body: moved.body,
            status: NotificationStatus.SENT,
            sentAt: new Date(),
          })),
        });
      }
      const movedAfter = jobState(updated);
      if (before && movedAfter) {
        params.snapshot.jobs.push({
          id: updated.id,
          reservationId: reservation.id,
          created: false,
          before,
          after: movedAfter,
        });
      }
      params.summary.jobsUpdated += 1;
      params.summary.assignedShiftsCleared += 1;
      params.summary.warnings.push(
        `Removed an assigned shift and notified ${recipientIds.length} cleaner${recipientIds.length === 1 ? "" : "s"} because a booking moved from ${oldDateKey} to ${newDateKey}.`
      );
      continue;
    }

    const currentEstimatedHours = normalizeEstimatedHours(existingJob.estimatedHours);
    const shouldBackfillEstimatedHours =
      currentEstimatedHours == null && defaultTurnoverHours != null;
    const mergedInternalNotes = mergeReservationContextIntoInternalNotes(existingJob.internalNotes, reservationContext);
    const shouldUpdateReservationContext = (mergedInternalNotes ?? null) !== (existingJob.internalNotes ?? null);
    if (!params.syncOptions.updateExistingLinkedJobs && !shouldBackfillEstimatedHours && !shouldUpdateReservationContext) continue;

    const before = jobState(existingJob);
    // Skip overwriting date/time fields if admin or client manually rescheduled this job
    const isManuallyRescheduled = existingJob.manuallyRescheduledAt != null;
    const syncDates = params.syncOptions.updateExistingLinkedJobs && !isManuallyRescheduled;

    // Re-apply the job's admin timing rules to the reservation-derived raw
    // times before persisting, so re-syncs never undo a "late checkout" /
    // "early check-in" override. Parse the rules from the LATEST notes value
    // (the merge above may have just rewritten internalNotes).
    const latestMeta = parseJobInternalNotes(mergedInternalNotes ?? existingJob.internalNotes);
    const resolvedTimes = resolveAirbnbTurnoverTimes({
      reservationStartTime: startTime,
      reservationDueTime: sameDayCheckinTime,
      earlyCheckin: latestMeta.earlyCheckin,
      lateCheckout: latestMeta.lateCheckout,
    }, readyByFor(existingJob.createdAt));
    const syncedStartTime = resolvedTimes.startTime ?? startTime;
    const syncedDueTime = resolvedTimes.dueTime ?? sameDayCheckinTime;

    const afterCandidate: JobState | null = {
      id: existingJob.id,
      reservationId: reservation.id,
      scheduledDate: syncDates
        ? turnoverDate.toISOString()
        : existingJob.scheduledDate.toISOString(),
      startTime: syncDates ? syncedStartTime : existingJob.startTime ?? null,
      dueTime: syncDates ? syncedDueTime : existingJob.dueTime ?? null,
      estimatedHours: shouldBackfillEstimatedHours ? defaultTurnoverHours : currentEstimatedHours,
      internalNotes: shouldUpdateReservationContext ? mergedInternalNotes ?? null : existingJob.internalNotes ?? null,
      status: existingJob.status,
      priorityBucket: syncDates
        ? priority.priorityBucket
        : existingJob.priorityBucket ?? 4,
      priorityReason: syncDates
        ? priority.priorityReason
        : existingJob.priorityReason ?? null,
      sameDayCheckin: syncDates
        ? priority.sameDayCheckin
        : existingJob.sameDayCheckin === true,
      sameDayCheckinTime: syncDates
        ? priority.sameDayCheckinTime
        : existingJob.sameDayCheckinTime ?? null,
    };
    if (!before || sameJobState(before, afterCandidate)) continue;

    const updated = await db.job.update({
      where: { id: existingJob.id },
      data: {
        ...(syncDates
          ? {
              scheduledDate: turnoverDate,
              startTime: syncedStartTime,
              dueTime: syncedDueTime,
              priorityBucket: priority.priorityBucket,
              priorityReason: priority.priorityReason,
              sameDayCheckin: priority.sameDayCheckin,
              sameDayCheckinTime: priority.sameDayCheckinTime,
            }
          : {}),
        ...(shouldBackfillEstimatedHours ? { estimatedHours: defaultTurnoverHours } : {}),
        ...(shouldUpdateReservationContext ? { internalNotes: mergedInternalNotes } : {}),
      },
    });
    const after = jobState(updated);
    if (after) {
      params.snapshot.jobs.push({
        id: updated.id,
        reservationId: reservation.id,
        created: false,
        before,
        after,
      });
    }
    params.summary.jobsUpdated += 1;
  }
}

// Statuses where the cleaner hasn't started work yet — safe to remove if the
// booking vanished. Anything from EN_ROUTE onward means real work is underway
// or done, so we never auto-delete those.
const PRUNABLE_JOB_STATUSES = new Set<string>(ICAL_PRUNABLE_JOB_STATUSES);

/**
 * Remove jobs whose reservation is no longer in the feed (cancelled, or the
 * booking moved to a brand-new UID). Only acts inside the window the feed
 * covers ([today, furthest feed turnover]) so far-future jobs the feed didn't
 * reach are never touched, and only on not-yet-started jobs. Assigned cleaners
 * are notified, then the job + its now-orphaned reservation are removed.
 */
async function pruneVanishedReservationJobs(params: {
  propertyId: string;
  propertyName: string;
  feedUids: Set<string>;
  feedMaxEndDate: Date | null;
  todayUtcDateOnly: Date;
  summary: IcalSyncSummary;
  snapshot: IcalSyncSnapshot;
}) {
  // No future events in the feed → we can't establish a safe window. Never
  // prune on an empty/partial feed (that would wipe a property's schedule).
  if (!params.feedMaxEndDate) return;

  const stale = await db.reservation.findMany({
    where: {
      propertyId: params.propertyId,
      uid: { notIn: Array.from(params.feedUids) },
      endDate: { gte: params.todayUtcDateOnly, lte: addDays(params.feedMaxEndDate, 1) },
    },
    include: {
      job: {
        include: {
          assignments: { where: { removedAt: null }, select: { userId: true } },
        },
      },
    },
  });

  for (const reservation of stale) {
    const job = reservation.job;

    // Orphan reservation with no job — just clear it.
    if (!job) {
      try {
        await db.reservation.delete({ where: { id: reservation.id } });
      } catch (err) {
        logger.error({ err, reservationId: reservation.id }, "[ical] failed to delete orphan reservation");
      }
      continue;
    }

    // Leave jobs where a cleaner already started/finished — that's real work.
    if (!PRUNABLE_JOB_STATUSES.has(job.status)) continue;

    const before = jobState(job);
    const oldDateKey = job.scheduledDate.toISOString().slice(0, 10);
    const assignedUserIds = Array.from(
      new Set((job.assignments ?? []).map((a) => a.userId).filter((id): id is string => Boolean(id)))
    );

    const removedNotice = (await loadNotificationWording("job.skipped_or_cancelled")).render("booking-removed", "INBOX", { propertyName: params.propertyName, oldDate: oldDateKey });
    try {
      await db.$transaction(async (tx) => {
        // Tell the assigned cleaner(s) first (no jobId — the job is being deleted).
        if (assignedUserIds.length > 0) {
          await tx.notification.createMany({
            data: assignedUserIds.map((userId) => ({
              userId,
              externalId: mobilePendingMarker("jobs"),
              channel: NotificationChannel.PUSH,
              subject: removedNotice.title,
              body: removedNotice.body,
              status: NotificationStatus.SENT,
              sentAt: new Date(),
            })),
          });
        }
        // Safe cascade delete (mirrors the admin "delete job" handler).
        await tx.stockTx.deleteMany({ where: { submission: { jobId: job.id } } });
        await tx.submissionMedia.deleteMany({ where: { submission: { jobId: job.id } } });
        await tx.formSubmission.deleteMany({ where: { jobId: job.id } });
        await tx.timeLog.deleteMany({ where: { jobId: job.id } });
        await tx.jobAssignment.deleteMany({ where: { jobId: job.id } });
        await tx.qAReview.deleteMany({ where: { jobId: job.id } });
        await tx.issueTicket.deleteMany({ where: { jobId: job.id } });
        await tx.report.deleteMany({ where: { jobId: job.id } });
        await tx.cleanerPayAdjustment.deleteMany({ where: { jobId: job.id } });
        await tx.laundryConfirmation.deleteMany({ where: { laundryTask: { jobId: job.id } } });
        await tx.laundryTask.deleteMany({ where: { jobId: job.id } });
        // Detach any older job-linked notifications before deleting the job.
        await tx.notification.deleteMany({ where: { jobId: job.id } });
        // The job's history is kept (security review 2026-12-14): its rows are
        // detached from the job; entity and entityId still name it.
        await tx.auditLog.updateMany({ where: { jobId: job.id }, data: { jobId: null } });
        await tx.job.delete({ where: { id: job.id } });
        await tx.reservation.delete({ where: { id: reservation.id } });
      });

      if (before) {
        params.snapshot.jobs.push({
          id: job.id,
          reservationId: reservation.id,
          created: false,
          before,
          after: { ...before, status: "DELETED" },
        });
      }
      params.summary.assignedShiftsCleared += assignedUserIds.length > 0 ? 1 : 0;
      params.summary.warnings.push(
        `Removed a stale ${assignedUserIds.length > 0 ? "assigned " : ""}job on ${oldDateKey}${
          assignedUserIds.length > 0 ? ` and notified ${assignedUserIds.length} cleaner${assignedUserIds.length === 1 ? "" : "s"}` : ""
        } because the booking is no longer on the calendar.`
      );
    } catch (err) {
      logger.error({ err, jobId: job.id, reservationId: reservation.id }, "[ical] failed to prune vanished reservation job");
      params.summary.warnings.push(`Could not auto-remove a stale job on ${oldDateKey} (see logs).`);
    }
  }
}

async function finalizeRun(params: {
  runId: string;
  integrationId: string;
  summary: IcalSyncSummary;
  snapshot: IcalSyncSnapshot;
  etag?: string;
  lastModified?: string;
}) {
  await Promise.all([
    db.icalSyncRun.update({
      where: { id: params.runId },
      data: {
        status: "SUCCESS",
        summary: params.summary,
        snapshot: params.snapshot,
        completedAt: new Date(),
      },
    }),
    db.integration.update({
      where: { id: params.integrationId },
      data: {
        syncStatus: SyncStatus.SUCCESS,
        lastSyncAt: new Date(),
        lastSyncEtag: params.etag ?? null,
        lastSyncModified: params.lastModified ?? null,
        syncError: null,
      },
    }),
  ]);
}

export async function syncPropertyIcal(
  integrationId: string,
  options: SyncPropertyIcalOptions = {}
): Promise<{ runId: string; summary: IcalSyncSummary }> {
  const integration = await db.integration.findUnique({
    where: { id: integrationId },
    include: { property: true },
  });

  if (!integration || !integration.isEnabled || !integration.icalUrl) {
    logger.info({ integrationId }, "iCal sync skipped - disabled or no URL");
    throw new Error("iCal sync is disabled or missing a URL.");
  }

  const run = await db.icalSyncRun.create({
    data: {
      integrationId,
      propertyId: integration.propertyId,
      triggeredById: options.triggeredById ?? null,
      mode: options.mode ?? "MANUAL",
      status: "RUNNING",
    },
  });

  await db.integration.update({
    where: { id: integrationId },
    data: { syncStatus: SyncStatus.SYNCING },
  });

  const summary = buildEmptySummary();
  const snapshot: IcalSyncSnapshot = { reservations: [], jobs: [] };

  try {
    const syncOptions = parseSyncOptions(integration.notes);
    const todayUtcDateOnly = getTodaySydneyUtcDateOnly();

    const headers: Record<string, string> = {};
    if (integration.lastSyncEtag) headers["If-None-Match"] = integration.lastSyncEtag;
    if (integration.lastSyncModified) headers["If-Modified-Since"] = integration.lastSyncModified;

    // Keep the deadline through body consumption: fetch resolves on headers,
    // so clearing it there lets a stalled body occupy a pool slot forever.
    const fetchController = new AbortController();
    const fetchTimer = setTimeout(() => fetchController.abort(), ICAL_FEED_TIMEOUT_MS);
    let res: Response;
    let text = "";
    try {
      // The address is saved by the office or by a client's onboarding link.
      // It must be a public host: a private or loopback address would let the
      // sync be used to probe the server's own network (security review
      // 2026-12-14).
      await assertSafePublicUrl(integration.icalUrl, { allowHttp: true });
      res = await fetch(integration.icalUrl, {
        headers,
        cache: "no-store",
        signal: fetchController.signal,
      });
      if (res.status !== 304) {
        if (!res.ok) throw new Error(`HTTP ${res.status} fetching iCal`);
        text = await res.text();
      }
    } finally {
      clearTimeout(fetchTimer);
    }

    if (res.status === 304) {
      summary.warnings.push("Feed not modified since the last successful sync.");
      // Keep the validators that produced this 304. Clearing them forced a full
      // download and re-import on the very next run.
      await finalizeRun({
        runId: run.id,
        integrationId,
        summary,
        snapshot,
        etag: integration.lastSyncEtag ?? undefined,
        lastModified: integration.lastSyncModified ?? undefined,
      });
      return { runId: run.id, summary };
    }

    const etag = res.headers.get("etag") ?? undefined;
    const lastModified = res.headers.get("last-modified") ?? undefined;

    const jcal = ICAL.parse(text);
    const comp = new ICAL.Component(jcal);
    const vevents = comp.getAllSubcomponents("vevent");
    summary.feedEvents = vevents.length;

    const uniqueEvents: ParsedFeedEvent[] = [];
    const seenUids = new Set<string>();

    for (const vevent of vevents) {
      const ev = new ICAL.Event(vevent);
      const parsed = parseFeedEvent(ev);
      if (!parsed) continue;
      if (syncOptions.ignorePastDates && parsed.endDate < todayUtcDateOnly) {
        summary.ignoredPastEvents += 1;
        continue;
      }
      if (syncOptions.verifyFeedDuplicates && seenUids.has(parsed.uid)) {
        summary.duplicateFeedEvents += 1;
        continue;
      }
      seenUids.add(parsed.uid);
      uniqueEvents.push(parsed);
    }

    if (summary.duplicateFeedEvents > 0) {
      summary.warnings.push(
        `${summary.duplicateFeedEvents} duplicate event${summary.duplicateFeedEvents === 1 ? "" : "s"} found in the feed and ignored.`
      );
    }
      if (syncOptions.ignorePastDates && summary.ignoredPastEvents > 0) {
        summary.warnings.push(
          `${summary.ignoredPastEvents} past event${summary.ignoredPastEvents === 1 ? "" : "s"} ignored because only current and future stays are synced.`
        );
      }

    // The set of booking UIDs the feed still contains, and the furthest
    // turnover date it covers. Used to detect bookings that VANISHED from the
    // feed (cancelled, or moved to a brand-new UID) so their stale jobs can be
    // removed — but only inside the window the feed actually covers, so we never
    // wipe far-future jobs the feed simply didn't reach.
    const feedUids = new Set(uniqueEvents.map((event) => event.uid));
    let feedMaxEndDate: Date | null = null;
    for (const event of uniqueEvents) {
      if (!feedMaxEndDate || event.endDate > feedMaxEndDate) feedMaxEndDate = event.endDate;
    }

    const sameDayCheckinsByDate = new Map<
      string,
      { checkinTime: string | null; reservationContext: JobReservationContext | undefined }
    >();
    for (const event of uniqueEvents) {
      const key = event.startDate.toISOString().slice(0, 10);
      const time = toLocalTimeString(event.checkinAtLocal);
      const existing = sameDayCheckinsByDate.get(key);
      if (!existing || (time && (!existing.checkinTime || time < existing.checkinTime))) {
        sameDayCheckinsByDate.set(key, {
          checkinTime: time,
          reservationContext: { ...event.stayDates, ...buildReservationContext({
            summary: event.summary,
            reservationCode: event.reservationCode,
            guestPhone: event.guestPhone,
            guestEmail: event.guestEmail,
            guestProfileUrl: event.guestProfileUrl,
            adults: event.adults,
            children: event.children,
            infants: event.infants,
            locationText: event.locationText,
            geoLat: event.geoLat,
            geoLng: event.geoLng,
            checkinAtLocal: event.checkinAtLocal,
            checkoutAtLocal: event.checkoutAtLocal,
          }) },
        });
      }
    }

    // The published scheduling rules, read BEFORE anything is written so an
    // unavailable rule store fails this run (recorded as ERROR with its reason)
    // instead of creating jobs on guessed values.
    const ruleBook =
      syncOptions.autoCreateTurnoverJobs && uniqueEvents.length > 0 ? await loadSchedulingRuleBook() : null;

    const touchedReservations = await createOrUpdateReservations({
      propertyId: integration.propertyId,
      provider: integration.provider,
      events: uniqueEvents,
      summary,
      snapshot,
    });

    await syncTurnoverJobsForReservations({
      propertyId: integration.propertyId,
      property: {
        name: integration.property.name,
        defaultCheckoutTime: integration.property.defaultCheckoutTime,
        defaultCheckinTime: integration.property.defaultCheckinTime,
        defaultEstimatedHours: getPropertyDefaultEstimatedHours(integration.property.accessInfo),
        cleaningDurationMinutes: integration.property.cleaningDurationMinutes,
        assignedCleaningHours: integration.property.assignedCleaningHours,
        maxGuestCount: getPropertyMaxGuestCount(integration.property.accessInfo),
        jobTimeSource: integration.property.jobTimeSource,
      },
      reservations: touchedReservations.map((row) => ({
        id: row.id,
        endDate: row.endDate,
        checkoutAtLocal: row.checkoutAtLocal ?? null,
        summary: row.summary ?? null,
        reservationCode: row.reservationCode ?? null,
        guestPhone: row.guestPhone ?? null,
        guestEmail: row.guestEmail ?? null,
        guestProfileUrl: row.guestProfileUrl ?? null,
        adults: row.adults ?? null,
        children: row.children ?? null,
        infants: row.infants ?? null,
        locationText: row.locationText ?? null,
        geoLat: row.geoLat ?? null,
        geoLng: row.geoLng ?? null,
        checkinAtLocal: row.checkinAtLocal ?? null,
      })),
      sameDayCheckinsByDate,
      summary,
      snapshot,
      syncOptions,
      ruleBook,
    });

    // Remove jobs whose booking is no longer in the calendar (cancelled, or
    // moved to a new UID) — notifying any assigned cleaner. Gated on the same
    // "keep linked jobs in sync" option as date updates.
    if (syncOptions.updateExistingLinkedJobs) {
      await pruneVanishedReservationJobs({
        propertyId: integration.propertyId,
        propertyName: integration.property.name,
        feedUids,
        feedMaxEndDate,
        todayUtcDateOnly,
        summary,
        snapshot,
      });
    }

    try {
      const pendingLaundryDraft = await refreshLaundrySyncDraftForProperty({
        propertyId: integration.propertyId,
        fromDate: todaySydneyDateOnlyForLaundryPlanner(),
      });
      const pendingCount = pendingLaundryDraft.items.filter((item) => item.sourcePropertyId === integration.propertyId).length;
      if (pendingCount > 0) {
        const settings = await getAppSettings();
        const propertyItems = pendingLaundryDraft.items.filter((item) => item.sourcePropertyId === integration.propertyId);
        if (settings.scheduledNotifications.autoApproveLaundrySyncDrafts) {
          await applyLaundryPlanDraft(propertyItems);
          await notifyLaundryTeamsForApprovedSyncDraft(propertyItems);
          await clearPendingLaundrySyncDraftForProperty(integration.propertyId);
          summary.warnings.push(
            `Laundry schedule auto-approved after sync (${pendingCount} change${pendingCount === 1 ? "" : "s"}).`
          );
        } else {
          summary.warnings.push(
            `Laundry reschedule draft saved for admin review (${pendingCount} change${pendingCount === 1 ? "" : "s"}).`
          );
        }
      }
    } catch (laundryDraftError: any) {
      logger.error(
        { err: laundryDraftError, integrationId, propertyId: integration.propertyId, runId: run.id },
        "Laundry sync draft refresh failed after iCal sync"
      );
      summary.warnings.push("Laundry reschedule draft could not be refreshed automatically.");
    }

    await finalizeRun({
      runId: run.id,
      integrationId,
      summary,
      snapshot,
      etag,
      lastModified,
    });

    if ((options.mode ?? "MANUAL") === "AUTO") {
      try {
        await notifyAutoSyncChanges({
          propertyId: integration.propertyId,
          propertyName: integration.property.name,
          propertySuburb: integration.property.suburb,
          runId: run.id,
          summary,
          snapshot,
        });
      } catch (notificationError: any) {
        logger.error(
          {
            err: notificationError,
            integrationId,
            propertyId: integration.propertyId,
            runId: run.id,
          },
          "Automatic iCal sync change alert failed"
        );
      }
    }

    logger.info(
      {
        integrationId,
        propertyId: integration.propertyId,
        runId: run.id,
        summary,
      },
      "iCal synced"
    );

    return { runId: run.id, summary };
  } catch (err: any) {
    logger.error({ err, integrationId, runId: run.id }, "iCal sync failed");
    await Promise.all([
      db.icalSyncRun.update({
        where: { id: run.id },
        data: {
          status: "ERROR",
          error: err.message ?? "Unknown error",
          summary,
          snapshot,
          completedAt: new Date(),
        },
      }),
      db.integration.update({
        where: { id: integrationId },
        data: {
          syncStatus: SyncStatus.ERROR,
          syncError: err.message ?? "Unknown error",
        },
      }),
    ]);
    throw err;
  }
}

export async function undoIcalSyncRun(options: UndoIcalSyncOptions) {
  const run = await db.icalSyncRun.findFirst({
    where: {
      id: options.runId,
      propertyId: options.propertyId,
      status: "SUCCESS",
      revertedAt: null,
    },
  });

  if (!run) {
    throw new Error("Sync run not found or already reverted.");
  }

  const snapshot = (run.snapshot ?? { reservations: [], jobs: [] }) as IcalSyncSnapshot;
  if (snapshot.jobs.length === 0 && snapshot.reservations.length === 0) {
    throw new Error("This sync run did not change any reservations or jobs, so there is nothing to undo.");
  }

  const result = await db.$transaction(async (tx) => {
    const undoResult = {
      deletedJobs: 0,
      restoredJobs: 0,
      deletedReservations: 0,
      restoredReservations: 0,
      skipped: 0,
    };

    for (const jobSnap of [...snapshot.jobs].reverse()) {
      const current = await tx.job.findUnique({ where: { id: jobSnap.id } });
      if (!current) continue;

      const currentState = jobState(current);
      if (jobSnap.created) {
        if (current.reservationId === jobSnap.reservationId) {
          await tx.job.delete({ where: { id: current.id } });
          undoResult.deletedJobs += 1;
        } else {
          undoResult.skipped += 1;
        }
        continue;
      }

      if (!jobSnap.before || !currentState || !sameJobState(currentState, jobSnap.after)) {
        undoResult.skipped += 1;
        continue;
      }

      await tx.job.update({
        where: { id: current.id },
        data: {
          scheduledDate: new Date(jobSnap.before.scheduledDate),
          startTime: jobSnap.before.startTime,
          dueTime: jobSnap.before.dueTime,
          estimatedHours: jobSnap.before.estimatedHours,
          internalNotes: jobSnap.before.internalNotes,
          status: jobSnap.before.status as any,
          priorityBucket: jobSnap.before.priorityBucket,
          priorityReason: jobSnap.before.priorityReason,
          sameDayCheckin: jobSnap.before.sameDayCheckin,
          sameDayCheckinTime: jobSnap.before.sameDayCheckinTime,
        },
      });
      undoResult.restoredJobs += 1;
    }

    for (const reservationSnap of [...snapshot.reservations].reverse()) {
      const current = await tx.reservation.findUnique({
        where: { id: reservationSnap.id },
        include: { job: { select: { id: true } } },
      });
      if (!current) continue;

      const currentState = reservationState(current);
      if (reservationSnap.created) {
        if (!current.job) {
          await tx.reservation.delete({ where: { id: current.id } });
          undoResult.deletedReservations += 1;
        } else {
          undoResult.skipped += 1;
        }
        continue;
      }

      if (!reservationSnap.before || !sameReservationState(currentState, reservationSnap.after)) {
        undoResult.skipped += 1;
        continue;
      }

      await tx.reservation.update({
        where: { id: current.id },
        data: {
          startDate: new Date(reservationSnap.before.startDate),
          endDate: new Date(reservationSnap.before.endDate),
          summary: reservationSnap.before.summary,
          ...(reservationSnap.before.guestName !== undefined ? { guestName: reservationSnap.before.guestName } : {}),
          reservationCode: reservationSnap.before.reservationCode,
          guestPhone: reservationSnap.before.guestPhone,
          guestEmail: reservationSnap.before.guestEmail,
          guestProfileUrl: reservationSnap.before.guestProfileUrl,
          adults: reservationSnap.before.adults,
          children: reservationSnap.before.children,
          infants: reservationSnap.before.infants,
          locationText: reservationSnap.before.locationText,
          geoLat: reservationSnap.before.geoLat,
          geoLng: reservationSnap.before.geoLng,
          checkinAtLocal: reservationSnap.before.checkinAtLocal
            ? new Date(reservationSnap.before.checkinAtLocal)
            : null,
          checkoutAtLocal: reservationSnap.before.checkoutAtLocal
            ? new Date(reservationSnap.before.checkoutAtLocal)
            : null,
          source: reservationSnap.before.source ?? undefined,
        },
      });
      undoResult.restoredReservations += 1;
    }

    const changedCount =
      undoResult.deletedJobs +
      undoResult.restoredJobs +
      undoResult.deletedReservations +
      undoResult.restoredReservations;

    if (changedCount === 0) {
      if (undoResult.skipped > 0) {
        throw new Error(
          "This sync run could not be safely reverted because the synced jobs or reservations were changed after the sync."
        );
      }
      throw new Error("This sync run has nothing left to undo.");
    }

    await tx.icalSyncRun.update({
      where: { id: run.id },
      data: {
        status: "REVERTED",
        revertedAt: new Date(),
        revertedById: options.revertedById ?? null,
        summary: {
          ...((run.summary as Record<string, unknown> | null) ?? {}),
          undoResult,
        },
      },
    });

    return undoResult;
  });

  return result;
}

/**
 * Bounded concurrency pool. Workers pull from a shared index so we
 * never have more than `limit` in-flight at once. Errors in one item
 * are swallowed (caller decides how to record them) so a single bad
 * feed cannot poison the rest of the batch.
 *
 * Cap chosen at 4 so a property portfolio that grows past ~20 feeds
 * doesn't accidentally fan out to dozens of parallel TCP fetches every
 * 40 minutes. Each feed still has a 15s `AbortController` timeout in
 * `syncPropertyIcal`, so the worst case for the whole batch is bounded.
 */
const ICAL_SYNC_CONCURRENCY = ICAL_SYNC_CONCURRENCY_VALUE;

async function withConcurrency<T>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  let cursor = 0;
  const worker = async () => {
    while (true) {
      const i = cursor++;
      if (i >= items.length) return;
      try {
        await fn(items[i], i);
      } catch (err) {
        // Caller is responsible for per-item error recording. Swallow
        // here so one bad feed cannot collapse the whole pool.
        logger.error({ err, index: i }, "[ical] pool worker absorbed unexpected error");
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/** Longer than any run can take: the worker aborts a handler after ten minutes. */
const INTERRUPTED_RUN_AFTER_MS = ICAL_INTERRUPTED_RUN_AFTER_MS;

/**
 * A run whose process died (deploy, crash, restart) never reaches its error
 * handler, so it stays RUNNING and its feed stays SYNCING indefinitely. Record
 * the truth before the next pass: the run was interrupted and did not finish.
 */
export async function closeInterruptedIcalRuns(now = new Date()): Promise<number> {
  const startedBefore = new Date(now.getTime() - INTERRUPTED_RUN_AFTER_MS);
  const interrupted = await db.icalSyncRun.findMany({
    where: { status: "RUNNING", createdAt: { lt: startedBefore } },
    select: { id: true, integrationId: true },
    take: 200,
  });
  const error = "Sync was interrupted before it finished (the worker stopped or restarted).";
  for (const run of interrupted) {
    const closed = await db.icalSyncRun.updateMany({
      where: { id: run.id, status: "RUNNING" },
      data: { status: "ERROR", error, completedAt: now },
    });
    if (closed.count === 0) continue;
    await db.integration.updateMany({
      where: { id: run.integrationId, syncStatus: SyncStatus.SYNCING },
      data: { syncStatus: SyncStatus.ERROR, syncError: error },
    });
  }
  return interrupted.length;
}

export async function syncAllIcal(): Promise<void> {
  try {
    await closeInterruptedIcalRuns();
  } catch (err) {
    logger.error({ err }, "Could not close interrupted iCal runs");
  }
  const integrations = await db.integration.findMany({
    where: { isEnabled: true, icalUrl: { not: null } },
    select: { id: true, propertyId: true },
  });

  await withConcurrency(integrations, ICAL_SYNC_CONCURRENCY, async (intg) => {
    try {
      await syncPropertyIcal(intg.id, { mode: "AUTO" });
    } catch (err: any) {
      logger.error(
        { err, integrationId: intg.id, propertyId: intg.propertyId },
        "Automatic iCal sync failed for one integration"
      );
    }
  });
}

export async function syncAllIcalIfDue(now = new Date()) {
  const dueBefore = new Date(now.getTime() - AUTO_SYNC_INTERVAL_MS);
  const integrations = await db.integration.findMany({
    where: {
      isEnabled: true,
      icalUrl: { not: null },
      syncStatus: { not: SyncStatus.SYNCING },
      OR: [{ lastSyncAt: null }, { lastSyncAt: { lt: dueBefore } }],
    },
    select: { id: true, propertyId: true, lastSyncAt: true },
    orderBy: [{ lastSyncAt: "asc" }],
  });

  let attempted = 0;
  let succeeded = 0;
  let failed = 0;

  await withConcurrency(integrations, ICAL_SYNC_CONCURRENCY, async (integration) => {
    attempted += 1;
    try {
      await syncPropertyIcal(integration.id, { mode: "AUTO" });
      succeeded += 1;
    } catch (err: any) {
      failed += 1;
      logger.error(
        {
          err,
          integrationId: integration.id,
          propertyId: integration.propertyId,
          lastSyncAt: integration.lastSyncAt,
        },
        "Due automatic iCal sync failed"
      );
    }
  });

  return {
    attempted,
    succeeded,
    failed,
  };
}

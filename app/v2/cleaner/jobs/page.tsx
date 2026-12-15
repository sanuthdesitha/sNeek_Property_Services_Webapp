import Link from "next/link";
import { Role } from "@prisma/client";
import { db } from "@/lib/db";
import { logger } from "@/lib/logger";
import { requireRole } from "@/lib/auth/session";
import { getAppSettings } from "@/lib/settings";
import { isCleanerModuleEnabled } from "@/lib/portal-access";
import { EButton, EEmptyState, EPageHeader } from "@/components/v2/ui/primitives";
import { JobsViewSwitch, SegmentTabs } from "@/components/v2/cleaner/portal/segment-tabs";
import { OfferCard, type TodayJobView } from "@/components/v2/cleaner/today/today-cards";
import {
  JobCard,
  JobDayGroup,
  JobsDateChips,
  JobsLoadFailed,
  JobsSearchDisclosure,
  NextUpCard,
  type CleanerJobCardView,
} from "@/components/v2/cleaner/jobs/jobs-list-parts";
import { LivePageRefresh } from "@/components/shared/live-page-refresh";
import { resolveTimingBadges } from "@/lib/jobs/timing-badges";
import { fullAddress, timeWindow, titleCase } from "@/lib/cleaner/today-view";
import { sydneyDateKey, sydneyDayEndInclusive, sydneyDayStart, sydneyTodayKey } from "@/lib/time/sydney-range";
import {
  clearFiltersHref,
  dayDateLabel,
  directionsHref,
  groupByDay,
  hasActiveFilters,
  jobCountLabel,
  parseJobsListQuery,
  pickNextUp,
  relativeDayName,
  scopeHref,
  showsDirections,
  type JobsListScope,
  type JobsListSearchParams,
} from "@/lib/cleaner/jobs-list-view";

export const metadata = { title: "Jobs · Estate cleaner" };
export const dynamic = "force-dynamic";

const OPEN_LIMIT = 100;
const HISTORY_LIMIT = 200;

/**
 * The cleaner's jobs — assignments scoped to the session user (removedAt
 * null); `history` lists SUBMITTED / QA_REVIEW / COMPLETED / INVOICED; `q`
 * searches the property name/suburb; `from`/`to` filter the scheduled date.
 * Scoped so a cleaner only ever lists their own jobs. Returns null when the
 * read fails, so a failure is never shown as an empty schedule.
 */
async function getCleanerJobs(
  userId: string,
  opts: { scope: JobsListScope; q: string; from?: Date; to?: Date },
) {
  const where: any = {
    assignments: { some: { userId, removedAt: null } },
    status:
      opts.scope === "history"
        ? { in: ["SUBMITTED", "QA_REVIEW", "COMPLETED", "INVOICED"] }
        : { notIn: ["COMPLETED", "INVOICED"] },
  };
  if (opts.from || opts.to) {
    where.scheduledDate = {
      ...(opts.from ? { gte: opts.from } : {}),
      ...(opts.to ? { lte: opts.to } : {}),
    };
  }
  if (opts.q) {
    where.OR = [
      { property: { name: { contains: opts.q, mode: "insensitive" } } },
      { property: { suburb: { contains: opts.q, mode: "insensitive" } } },
    ];
  }
  try {
    return await db.job.findMany({
      where,
      select: {
        id: true,
        jobType: true,
        status: true,
        scheduledDate: true,
        startTime: true,
        dueTime: true,
        sameDayCheckin: true,
        sameDayCheckinTime: true,
        // Carries the early-checkin / late-checkout rules. A cleaner scanning
        // tomorrow's work needs to see "start after 12:30" here, not only once
        // they have opened the job.
        internalNotes: true,
        property: { select: { name: true, suburb: true, address: true, state: true, postcode: true } },
        // The current cleaner's own assignment — gates Accept/Decline per-assignment
        // (responseStatus === "PENDING"), not on the shared job status.
        assignments: {
          where: { userId, removedAt: null },
          select: { responseStatus: true },
        },
      },
      orderBy:
        opts.scope === "history"
          ? [{ scheduledDate: "desc" as const }]
          : [
              { scheduledDate: "asc" as const },
              { priorityBucket: "asc" as const },
              { dueTime: "asc" as const },
              { startTime: "asc" as const },
            ],
      take: opts.scope === "history" ? HISTORY_LIMIT : OPEN_LIMIT,
    });
  } catch (error) {
    logger.warn({ err: error }, "cleaner jobs list read failed");
    return null;
  }
}

type CleanerJobRow = NonNullable<Awaited<ReturnType<typeof getCleanerJobs>>>[number];

function toCardView(job: CleanerJobRow): CleanerJobCardView {
  const pending = job.assignments[0]?.responseStatus === "PENDING";
  const address = fullAddress(job.property);
  return {
    id: job.id,
    propertyName: job.property.name,
    suburb: job.property.suburb,
    address,
    jobTypeLabel: titleCase(job.jobType),
    status: job.status,
    dateKey: sydneyDateKey(job.scheduledDate),
    startTime: job.startTime,
    dueTime: job.dueTime,
    sameDayCheckin: job.sameDayCheckin,
    sameDayCheckinTime: job.sameDayCheckinTime,
    timingBadges: resolveTimingBadges(job.internalNotes),
    pending,
    directionsHref: showsDirections(job.status, pending) ? directionsHref(address) : null,
  };
}

/** The offer card shared with Today. Pay and duration are not shown on the list. */
function toOfferView(job: CleanerJobCardView): TodayJobView {
  return {
    id: job.id,
    propertyName: job.propertyName,
    address: job.address,
    window: timeWindow(job.startTime, job.dueTime),
    otherDayLabel: null,
    jobTypeLabel: job.jobTypeLabel,
    status: job.status,
    duration: null,
    pay: null,
    startTime: job.startTime,
    dueTime: job.dueTime,
    sameDayCheckin: job.sameDayCheckin,
    sameDayCheckinTime: job.sameDayCheckinTime,
    timingBadges: job.timingBadges,
    mapsHref: null,
  };
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

export default async function CleanerJobsPage({ searchParams }: { searchParams?: JobsListSearchParams }) {
  const session = await requireRole([Role.CLEANER]);
  // The Month view is the calendar page; hide the switch only when its module
  // is known to be off (unknown settings leave the calendar's own guard to decide).
  const settings = await getAppSettings().catch(() => null);
  const monthAvailable = settings ? isCleanerModuleEnabled(settings, "calendar") : true;

  // Every boundary is a Sydney calendar day, so a near-midnight job is listed
  // under the date the cleaner sees.
  const todayKey = sydneyTodayKey();
  const query = parseJobsListQuery(searchParams, todayKey);
  const from = query.fromKey ? sydneyDayStart(query.fromKey) : undefined;
  const to = query.toKey ? sydneyDayEndInclusive(query.toKey) : undefined;

  const rows = await getCleanerJobs(session.user.id, { scope: query.scope, q: query.q, from, to });
  const jobs = rows ? rows.map(toCardView) : null;
  const limit = query.scope === "history" ? HISTORY_LIMIT : OPEN_LIMIT;
  const filtered = hasActiveFilters(query);

  // Upcoming: offers first (they must be answered), then the featured job,
  // then everything else by day. History: by day, newest first.
  const offers = query.scope === "open" && jobs ? jobs.filter((job) => job.pending) : [];
  const nextUp = query.scope === "open" && jobs ? pickNextUp(jobs, todayKey) : null;
  const listed = jobs ? jobs.filter((job) => !(query.scope === "open" && job.pending) && job.id !== nextUp?.row.id) : [];
  const days = groupByDay(listed, (job) => job.dateKey);

  let description: string;
  if (!jobs) description = "Your jobs could not be loaded.";
  else if (query.scope === "history") description = `${plural(jobs.length, "finished job", "finished jobs")} on record.`;
  else if (jobs.length === 0) description = filtered ? "No upcoming jobs match these filters." : "Nothing assigned right now.";
  else {
    const todayCount = jobs.filter((job) => job.dateKey === todayKey && !job.pending).length;
    description = [
      plural(jobs.length, "upcoming job", "upcoming jobs"),
      todayCount ? `${todayCount} today` : null,
      offers.length ? plural(offers.length, "offer waiting", "offers waiting") : null,
    ]
      .filter(Boolean)
      .join(" · ");
  }

  return (
    <div className="space-y-6">
      <LivePageRefresh />
      <EPageHeader eyebrow="Your schedule" title="Jobs" description={description} />

      <div className="space-y-3">
        <div className="flex flex-wrap items-start gap-2">
          {/* Board: the Jobs tab is List / Month; Month is the calendar page. */}
          <JobsViewSwitch active="list" monthAvailable={monthAvailable} />
          <SegmentTabs
            label="Which jobs"
            activeKey={query.scope}
            className="min-w-[14rem] max-w-xs flex-1"
            tabs={[
              { key: "open", label: "Upcoming", href: scopeHref(query, "open") },
              { key: "history", label: "History", href: scopeHref(query, "history") },
            ]}
          />
        </div>
        <JobsDateChips query={query} />
        <JobsSearchDisclosure query={query} />
      </div>

      {!jobs ? (
        <JobsLoadFailed />
      ) : jobs.length === 0 ? (
        <EEmptyState
          eyebrow={filtered ? "No match" : query.scope === "history" ? "Nothing yet" : "All clear"}
          title={
            filtered
              ? "No jobs match these filters"
              : query.scope === "history"
                ? "No finished jobs yet"
                : "No upcoming jobs"
          }
          description={
            filtered
              ? "Try another date or a shorter search."
              : query.scope === "history"
                ? "Submitted and completed jobs will appear here."
                : "When a job is assigned to you it will appear here."
          }
          action={
            filtered ? (
              <EButton asChild variant="outline" size="sm">
                <Link href={clearFiltersHref(query.scope)}>Clear filters</Link>
              </EButton>
            ) : null
          }
        />
      ) : (
        <div className="space-y-7">
          {offers.length ? (
            <section aria-labelledby="jobs-offers" className="space-y-2.5">
              <div className="flex items-end justify-between gap-3">
                <h2 id="jobs-offers" className="e-serif text-[1.125rem] leading-tight">Waiting for your answer</h2>
                <span className="e-tnum text-[0.75rem] font-[550] text-[hsl(var(--e-muted-foreground))]">
                  {plural(offers.length, "offer", "offers")}
                </span>
              </div>
              <div className="space-y-2.5">
                {offers.map((job) => (
                  <OfferCard
                    key={job.id}
                    job={toOfferView(job)}
                    dayLabel={relativeDayName(job.dateKey, todayKey) ?? dayDateLabel(job.dateKey, todayKey)}
                  />
                ))}
              </div>
            </section>
          ) : null}

          {nextUp ? <NextUpCard job={nextUp.row} kind={nextUp.kind} todayKey={todayKey} /> : null}

          {days.map((day) => (
            <JobDayGroup key={day.dateKey} dateKey={day.dateKey} todayKey={todayKey} count={day.items.length}>
              {day.items.map((job) => (
                <JobCard key={job.id} job={job} />
              ))}
            </JobDayGroup>
          ))}

          {jobs.length >= limit ? (
            <p className="text-center text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">
              Showing the first {jobCountLabel(limit)}. Pick dates to see the rest.
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}

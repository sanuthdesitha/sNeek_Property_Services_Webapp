import { JobStatus, type Prisma } from "@prisma/client";

/**
 * "Does this cleaner already have another job on the clock?" — the rule behind
 * the start route's 409 ACTIVE_JOB_IN_PROGRESS, kept in one place so the
 * read-only pre-flight (GET /api/cleaner/jobs/[id]/start) and the authoritative
 * start (POST) cannot disagree.
 *
 * An open time log of this cleaner on ANOTHER job blocks the start when the
 * cleaner is still assigned to that job and it is ASSIGNED or IN_PROGRESS. Any
 * other open log is stale: the POST closes it, the pre-flight only reports.
 */

type TimeLogReader = {
  timeLog: {
    findMany(args: Prisma.TimeLogFindManyArgs): Promise<unknown[]>;
  };
};

export type OtherOpenLog = {
  id: string;
  startedAt: Date;
  job: {
    id: string;
    jobNumber: string;
    status: JobStatus;
    jobType: string;
    scheduledDate: Date;
    startTime: string | null;
    property: { name: string } | null;
    assignments: Array<{ id: string }>;
  };
};

/** What the cleaner is shown: enough to name the other job and open it. */
export type ActiveJobConflict = {
  id: string;
  jobNumber: string;
  status: JobStatus;
  jobType: string;
  propertyName: string;
  scheduledDate: Date;
  startTime: string | null;
};

export type OtherOpenLogs = { blocking: OtherOpenLog | null; stale: OtherOpenLog[] };

export function isBlockingOpenLog(log: OtherOpenLog): boolean {
  const hasAssignment = log.job.assignments.length > 0;
  const isActiveStatus = log.job.status === JobStatus.ASSIGNED || log.job.status === JobStatus.IN_PROGRESS;
  return hasAssignment && isActiveStatus;
}

export async function findOtherOpenLogs(
  reader: TimeLogReader,
  input: { userId: string; jobId: string },
): Promise<OtherOpenLogs> {
  const logs = (await reader.timeLog.findMany({
    where: { userId: input.userId, stoppedAt: null, jobId: { not: input.jobId } },
    select: {
      id: true,
      startedAt: true,
      job: {
        select: {
          id: true,
          jobNumber: true,
          status: true,
          jobType: true,
          scheduledDate: true,
          startTime: true,
          property: { select: { name: true } },
          assignments: { where: { userId: input.userId, removedAt: null }, select: { id: true }, take: 1 },
        },
      },
    },
    orderBy: { startedAt: "desc" },
    take: 20,
  })) as OtherOpenLog[];
  const blocking = logs.find(isBlockingOpenLog) ?? null;
  return { blocking, stale: logs.filter((log) => !isBlockingOpenLog(log)) };
}

export function toActiveJobConflict(log: OtherOpenLog): ActiveJobConflict {
  return {
    id: log.job.id,
    jobNumber: log.job.jobNumber,
    status: log.job.status,
    jobType: log.job.jobType,
    propertyName: log.job.property?.name ?? "Unknown property",
    scheduledDate: log.job.scheduledDate,
    startTime: log.job.startTime ?? null,
  };
}

export const ACTIVE_JOB_IN_PROGRESS_MESSAGE =
  "You already have another active job. Pause or complete it before starting this one.";

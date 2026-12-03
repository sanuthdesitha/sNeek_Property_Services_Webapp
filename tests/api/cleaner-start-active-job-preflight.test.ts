// @vitest-environment node
/**
 * F10 (walk 2026-12-03): "You already have another active job" is answered by
 * a read-only pre-flight before the location wait, using the same rule as the
 * authoritative start.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { JobStatus, Role } from "@prisma/client";

const mocks = vi.hoisted(() => ({ role: vi.fn(), assignment: vi.fn(), logs: vi.fn(), update: vi.fn(), db: {} as Record<string, unknown> }));
vi.mock("@/lib/auth/session", () => ({ requireRole: mocks.role }));
vi.mock("@/lib/db", () => ({ get db() { return mocks.db; } }));

import { GET } from "@/app/api/cleaner/jobs/[id]/start/route";
import { findOtherOpenLogs, isBlockingOpenLog, type OtherOpenLog } from "@/lib/cleaner/active-job-conflict";

function openLog(overrides: Partial<OtherOpenLog["job"]> = {}): OtherOpenLog {
  return {
    id: "log-other",
    startedAt: new Date("2026-12-03T00:00:00Z"),
    job: {
      id: "job-other", jobNumber: "J-0042", status: JobStatus.IN_PROGRESS, jobType: "GENERAL_CLEAN",
      scheduledDate: new Date("2026-12-03T00:00:00Z"), startTime: "10:00", property: { name: "Harbour View" },
      assignments: [{ id: "a" }], ...overrides,
    },
  };
}
function get() {
  return GET(new NextRequest("http://localhost/api/cleaner/jobs/job-here/start"), { params: { id: "job-here" } });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.role.mockResolvedValue({ user: { id: "cleaner", role: Role.CLEANER } });
  mocks.assignment.mockResolvedValue({ id: "assignment" });
  mocks.logs.mockResolvedValue([]);
  mocks.db = { jobAssignment: { findFirst: mocks.assignment }, timeLog: { findMany: mocks.logs, update: mocks.update } };
});

describe("start pre-flight", () => {
  it("names the other job on the clock, with its number, and changes nothing", async () => {
    mocks.logs.mockResolvedValue([openLog()]);
    const response = await get();
    expect(mocks.role).toHaveBeenCalledWith([Role.CLEANER]);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    const body = await response.json();
    expect(body).toMatchObject({ code: "ACTIVE_JOB_IN_PROGRESS", activeJob: { id: "job-other", jobNumber: "J-0042", propertyName: "Harbour View" } });
    expect(mocks.update).not.toHaveBeenCalled();
    const query = mocks.logs.mock.calls[0][0];
    expect(query.where).toEqual({ userId: "cleaner", stoppedAt: null, jobId: { not: "job-here" } });
  });

  it("reports nothing for stale logs (unassigned or not active) and leaves closing them to the start", async () => {
    mocks.logs.mockResolvedValue([openLog({ status: JobStatus.SUBMITTED }), openLog({ assignments: [] })]);
    expect(await (await get()).json()).toEqual({ activeJob: null });
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("refuses a cleaner who is not assigned to this job", async () => {
    mocks.assignment.mockResolvedValue(null);
    expect((await get()).status).toBe(403);
    expect(mocks.logs).not.toHaveBeenCalled();
  });

  it.each([["UNAUTHORIZED", 401], ["FORBIDDEN", 403]])("does not query for %s", async (message, status) => {
    mocks.role.mockRejectedValue(new Error(message));
    expect((await get()).status).toBe(status);
    expect(mocks.logs).not.toHaveBeenCalled();
  });

  it("uses the same blocking rule as the start (ASSIGNED or IN_PROGRESS, still assigned)", async () => {
    expect(isBlockingOpenLog(openLog({ status: JobStatus.ASSIGNED }))).toBe(true);
    expect(isBlockingOpenLog(openLog({ status: JobStatus.IN_PROGRESS }))).toBe(true);
    expect(isBlockingOpenLog(openLog({ status: JobStatus.PAUSED }))).toBe(false);
    expect(isBlockingOpenLog(openLog({ assignments: [] }))).toBe(false);
    mocks.logs.mockResolvedValue([openLog({ status: JobStatus.COMPLETED }), openLog()]);
    const split = await findOtherOpenLogs(mocks.db as never, { userId: "cleaner", jobId: "job-here" });
    expect(split.blocking?.job.status).toBe(JobStatus.IN_PROGRESS);
    expect(split.stale).toHaveLength(1);
  });
});

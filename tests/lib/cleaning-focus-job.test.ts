// @vitest-environment node
/**
 * Cleaning focus on a job when the database read fails (pilot "Cleaning
 * focus"): the submit gate gives none (logged) and the cleaner's view says
 * "unavailable", never "none"; Today's card says unavailable.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ findMany: vi.fn(), pilotOn: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: { cleaningFocus: { findMany: mocks.findMany } } }));
vi.mock("@/lib/pilots/state", () => ({ isPilotOn: mocks.pilotOn }));
vi.mock("@/lib/s3", () => ({ getPresignedDownloadUrl: async () => "https://files.invalid/x" }));
vi.mock("@/lib/uploads/ownership-server", () => ({ findForeignUploadKeys: async () => [] }));

import { cleanerDashboardFocus, cleanerFocusView, missingFocusProof } from "@/lib/cleaning-focus/job";

const subject = { jobId: "job-1", userId: "u1", propertyId: "p1", scheduledDate: new Date("2026-12-02T00:00:00.000Z"), jobType: "AIRBNB_TURNOVER" };
const todayJob = { jobId: "job-1", propertyId: "p1", propertyName: "Bondi", jobType: "AIRBNB_TURNOVER", time: "10:00" };

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  mocks.pilotOn.mockResolvedValue(true);
  mocks.findMany.mockRejectedValue(new Error("connection lost"));
});

describe("Today's priority list", () => {
  const focusRow = (patch: Record<string, unknown> = {}) => ({
    id: "f1", title: "Inside wardrobes", instructions: "Vacuum shelves.", startDate: new Date("2026-12-01T00:00:00.000Z"), endDate: new Date("2026-12-14T00:00:00.000Z"),
    endedOn: null, endedAt: null, proofRequired: true, allProperties: false, propertyIds: ["p1"], jobTypes: ["AIRBNB_TURNOVER"], createdAt: new Date("2026-11-30T00:00:00.000Z"), ...patch,
  });

  it("lists only today's jobs the focus covers, by property and job type", async () => {
    mocks.findMany.mockResolvedValue([focusRow()]);
    const result = await cleanerDashboardFocus("u1", "2026-12-02", [
      todayJob,
      { ...todayJob, jobId: "job-2", jobType: "GENERAL_CLEAN" },
      { ...todayJob, jobId: "job-3", propertyId: "p2", propertyName: "Manly" },
    ]);
    expect(result).toMatchObject({ status: "active", items: [{ focusId: "f1", title: "Inside wardrobes", jobs: [{ jobId: "job-1", time: "10:00", propertyName: "Bondi" }] }] });
  });

  it("groups jobs under each of several focuses", async () => {
    mocks.findMany.mockResolvedValue([focusRow(), focusRow({ id: "f2", title: "Oven", propertyIds: ["p2"] })]);
    const result = await cleanerDashboardFocus("u1", "2026-12-02", [todayJob, { ...todayJob, jobId: "job-3", propertyId: "p2", propertyName: "Manly" }]);
    expect(result).toMatchObject({ status: "active", items: [{ focusId: "f1" }, { focusId: "f2", jobs: [{ jobId: "job-3" }] }] });
  });

  it("shows nothing without a matching job today, and reads nothing without jobs", async () => {
    mocks.findMany.mockResolvedValue([focusRow()]);
    expect(await cleanerDashboardFocus("u1", "2026-12-02", [{ ...todayJob, jobType: "END_OF_LEASE" }])).toEqual({ status: "none" });
    mocks.findMany.mockClear();
    expect(await cleanerDashboardFocus("u1", "2026-12-02", [])).toEqual({ status: "none" });
    expect(mocks.findMany).not.toHaveBeenCalled();
  });

  it("skips a job whose property the pilot does not cover", async () => {
    mocks.findMany.mockResolvedValue([focusRow()]);
    mocks.pilotOn.mockResolvedValue(false);
    expect(await cleanerDashboardFocus("u1", "2026-12-02", [todayJob])).toEqual({ status: "none" });
  });
});

describe("a failed read", () => {
  it("never holds a submit", async () => {
    expect(await missingFocusProof(subject)).toBeNull();
    expect(console.error).toHaveBeenCalled();
  });

  it("is unavailable on the job and on Today, never none", async () => {
    expect(await cleanerFocusView(subject)).toEqual({ status: "unavailable" });
    expect(await cleanerDashboardFocus("u1", "2026-12-02", [todayJob])).toEqual({ status: "unavailable" });
  });

  it("pilot off reads nothing at all", async () => {
    mocks.pilotOn.mockResolvedValue(false);
    expect(await cleanerFocusView(subject)).toEqual({ status: "none" });
    expect(await missingFocusProof(subject)).toBeNull();
    expect(mocks.findMany).not.toHaveBeenCalled();
  });
});

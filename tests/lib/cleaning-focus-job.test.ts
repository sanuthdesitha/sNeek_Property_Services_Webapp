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

const subject = { jobId: "job-1", userId: "u1", propertyId: "p1", scheduledDate: new Date("2026-12-02T00:00:00.000Z") };

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  mocks.pilotOn.mockResolvedValue(true);
  mocks.findMany.mockRejectedValue(new Error("connection lost"));
});

describe("a failed read", () => {
  it("never holds a submit", async () => {
    expect(await missingFocusProof(subject)).toBeNull();
    expect(console.error).toHaveBeenCalled();
  });

  it("is unavailable on the job and on Today, never none", async () => {
    expect(await cleanerFocusView(subject)).toEqual({ status: "unavailable" });
    expect(await cleanerDashboardFocus("u1", "2026-12-02", [])).toEqual({ status: "unavailable" });
  });

  it("pilot off reads nothing at all", async () => {
    mocks.pilotOn.mockResolvedValue(false);
    expect(await cleanerFocusView(subject)).toEqual({ status: "none" });
    expect(await missingFocusProof(subject)).toBeNull();
    expect(mocks.findMany).not.toHaveBeenCalled();
  });
});

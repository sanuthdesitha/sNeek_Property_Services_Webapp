// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ rotation: vi.fn() }));
vi.mock("@/lib/accountability/rotation", () => ({ applyJobRotationCompletion: m.rotation }));
import { JobStatus } from "@prisma/client";
import { decideInspectionSubmit, qaResultMayMoveJob, readEarlyInspectionMark } from "@/lib/qa/early-inspection";

const reason = "Guest is arriving soon";
const open = ["UNASSIGNED", "OFFERED", "ASSIGNED", "EN_ROUTE", "IN_PROGRESS", "PAUSED", "WAITING_CONTINUATION_APPROVAL"];

describe("decideInspectionSubmit", () => {
  it("keeps the normal path for submitted, in-review and completed jobs", () => {
    for (const status of ["SUBMITTED", "QA_REVIEW", "COMPLETED"]) expect(decideInspectionSubmit({ status }).outcome).toBe("NORMAL");
  });
  it.each(open)("accepts an early-started inspection of an %s job without letting it move the job", (status) => {
    expect(decideInspectionSubmit({ status, earlyStartReason: reason }).outcome).toBe("EARLY");
    expect(qaResultMayMoveJob(status)).toBe(false);
  });
  it.each(open)("asks for the reason when an %s job was never started early", (status) => {
    expect(decideInspectionSubmit({ status, earlyStartReason: "  " }).outcome).toBe("REASON_REQUIRED");
  });
  it("needs no reason when a form is on file but the job was put back", () => {
    expect(decideInspectionSubmit({ status: "IN_PROGRESS", hasSubmission: true }).outcome).toBe("EARLY");
  });
  it("never inspects invoiced or cancelled jobs, reason or not", () => {
    for (const status of ["INVOICED", "CANCELLED"]) expect(decideInspectionSubmit({ status, earlyStartReason: reason, hasSubmission: true }).outcome).toBe("LOCKED");
  });
  it("classifies every job status", () => {
    const seen = Object.values(JobStatus).map((status) => decideInspectionSubmit({ status, earlyStartReason: reason }).outcome);
    expect(seen.filter((outcome) => outcome === "LOCKED")).toHaveLength(2);
  });
});

it("reads only a well-formed mark", () => {
  expect(readEarlyInspectionMark(["field"])).toBeNull();
  expect(readEarlyInspectionMark({ categoryScores: {} })).toBeNull();
  expect(readEarlyInspectionMark({ earlyInspection: { jobStatus: "PAUSED", inspectedAt: "2026-12-22T00:00:00Z" } }))
    .toEqual({ jobStatus: "PAUSED", inspectedAt: "2026-12-22T00:00:00Z", reworkRequested: false });
});

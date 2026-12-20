/**
 * "Hold job" rules (2026-12-20): which lines stay when unfinished jobs are
 * taken off a submitted invoice, what the snapshot keeps, and the refusals.
 * Also the payee's four steps, which read the stored status only.
 */
import { describe, expect, it } from "vitest";
import { heldJobsOf, holdReason, planHold } from "@/lib/cleaner/invoice-hold-rules";
import { planAmendment } from "@/lib/cleaner/invoice-amend-rules";
import { priorJobPayments } from "@/lib/cleaner/invoice-started-jobs";
import { payeeInvoiceSteps } from "@/lib/cleaner/invoice-payee-steps";

const lineData = {
  jobIds: ["done", "started", "paused"],
  partJobs: { started: { paidBase: 70, hours: 2, state: "STARTED" }, paused: { paidBase: 35, hours: 1, state: "PAUSED" } },
  lines: [
    { kind: "CLEANING", description: "1 Dec · Bondi", quantity: 1, unitAmount: 105 },
    { kind: "CLEANING", description: "2 Dec · Manly", quantity: 1, unitAmount: 80, partJobId: "started", partExtras: 10 },
    { kind: "CLEANING", description: "3 Dec · Coogee", quantity: 1, unitAmount: 35, partJobId: "paused", partExtras: 0 },
    { kind: "CLEANING", category: "REIMBURSEMENT", description: "Extra · parking", quantity: 1, unitAmount: 12 },
  ],
};

describe("planHold", () => {
  it("removes only the held job's line and keeps every other line as stored", () => {
    const result = planHold({ lineData, storedHours: 6, jobIds: ["started"] });
    if (!result.ok) throw new Error(result.reason);
    expect(result.plan.lines.map((line) => line.sourceIndex)).toEqual([0, 2, 3]);
    expect(result.plan.held).toEqual([{ jobId: "started", amount: 80, description: "2 Dec · Manly" }]);
    expect(result.plan.jobIds).toEqual(["done", "paused"]);
    expect(Object.keys(result.plan.partJobs)).toEqual(["paused"]);
    expect(result.plan.hours).toBe(4);
  });

  it("gives an amendment whose total drops by exactly the held lines", () => {
    const result = planHold({ lineData, storedHours: 6, jobIds: ["started", "paused"] });
    if (!result.ok) throw new Error(result.reason);
    const amended = planAmendment({ lineData, storedTotal: 232, storedHours: 6, lines: result.plan.lines, hours: result.plan.hours, note: null });
    if (!amended.ok) throw new Error(amended.reason);
    expect(amended.plan.afterTotal).toBe(117);
    expect(amended.plan.afterHours).toBe(3);
    expect(amended.plan.changes.map((change) => change.type)).toEqual(["REMOVED", "REMOVED"]);
  });

  it("leaves a held job owed in full: the snapshot no longer claims it", () => {
    const result = planHold({ lineData, storedHours: 6, jobIds: ["started"] });
    if (!result.ok) throw new Error(result.reason);
    const after = { ...lineData, jobIds: result.plan.jobIds, partJobs: result.plan.partJobs, lines: lineData.lines.filter((line) => line.partJobId !== "started") };
    const prior = priorJobPayments([after]);
    expect(prior.fullyInvoiced.has("started")).toBe(false);
    expect(prior.partPaidBase.has("started")).toBe(false);
    expect(prior.partPaidBase.get("paused")).toBe(35);
  });

  it("refuses a finished job, an unknown job and an empty choice", () => {
    expect(planHold({ lineData, storedHours: 6, jobIds: ["done"] })).toMatchObject({ ok: false, status: 409 });
    expect(planHold({ lineData, storedHours: 6, jobIds: ["started", "nope"] })).toMatchObject({ ok: false, status: 409 });
    expect(planHold({ lineData, storedHours: 6, jobIds: [] })).toMatchObject({ ok: false, status: 400 });
  });

  it("refuses when nothing would be left, and when a stored amount cannot be read", () => {
    const onlyPart = { jobIds: ["started"], partJobs: lineData.partJobs, lines: [lineData.lines[1]] };
    const empty = planHold({ lineData: onlyPart, storedHours: 2, jobIds: ["started"] });
    expect(empty).toMatchObject({ ok: false, status: 409 });
    if (!empty.ok) expect(empty.reason).toContain("Ask for changes");
    const unreadable = { ...lineData, lines: [...lineData.lines, { description: "Old line" }] };
    expect(planHold({ lineData: unreadable, storedHours: 6, jobIds: ["started"] })).toMatchObject({ ok: false, status: 409 });
  });

  it("never takes hours below zero", () => {
    const result = planHold({ lineData, storedHours: 1, jobIds: ["started"] });
    if (!result.ok) throw new Error(result.reason);
    expect(result.plan.hours).toBe(0);
  });
});

describe("held jobs on the snapshot", () => {
  it("reads stored records and ignores anything malformed", () => {
    expect(heldJobsOf({ heldJobs: [{ jobId: "a", amount: 80, description: "Manly", revision: 1, at: "2026-12-20T00:00:00.000Z" }, { amount: 5 }, "x"] })).toEqual([
      { jobId: "a", amount: 80, description: "Manly", revision: 1, at: "2026-12-20T00:00:00.000Z" },
    ]);
    expect(heldJobsOf(null)).toEqual([]);
    expect(heldJobsOf({ heldJobs: "no" })).toEqual([]);
  });

  it("writes the reason the payee reads", () => {
    expect(holdReason(1)).toContain("1 job that is not finished was taken off");
    expect(holdReason(3)).toContain("3 jobs that are not finished were taken off");
    expect(holdReason(3)).toContain("submit the form");
  });
});

describe("the payee's four steps", () => {
  const states = (status: string, amendmentCount = 0) => payeeInvoiceSteps({ status, amendmentCount })?.map((step) => step.state);

  it("highlights the step the invoice is at now, from the stored status", () => {
    expect(states("SUBMITTED")).toEqual(["current", "todo", "todo", "todo"]);
    expect(states("SUBMITTED", 1)).toEqual(["done", "current", "todo", "todo"]);
    expect(states("APPROVED")).toEqual(["done", "done", "current", "todo"]);
    expect(states("XERO_PUSHED")).toEqual(["done", "done", "current", "todo"]);
    expect(states("PAID")).toEqual(["done", "done", "done", "done"]);
  });

  it("does not call a payee's own claim paid or approved, and never highlights Paid before payment", () => {
    expect(states("PAID_CLAIMED")).toEqual(["done", "todo", "todo", "pending"]);
    expect(states("SENDING")).toEqual(["pending", "todo", "todo", "todo"]);
    for (const status of ["SUBMITTED", "APPROVED", "XERO_EXPORTING", "XERO_PUSHED"]) expect(states(status)?.[3]).toBe("todo");
  });

  it("shows no steps for an invoice sent back or reversed", () => {
    expect(payeeInvoiceSteps({ status: "CHANGES_REQUESTED" })).toBeNull();
    expect(payeeInvoiceSteps({ status: "VOID" })).toBeNull();
  });
});

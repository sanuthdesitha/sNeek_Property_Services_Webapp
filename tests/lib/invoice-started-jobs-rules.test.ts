import { describe, expect, it } from "vitest";
import {
  baseStillOwed,
  invoiceJobNote,
  invoiceWorkState,
  partJobIdsOf,
  partLineMarker,
  priorJobPayments,
  unfinishedPaidHours,
} from "@/lib/cleaner/invoice-started-jobs";

/**
 * Started jobs on a cleaner invoice (owner request 2026-12-20): the pure
 * rules. A started job is paid for the time recorded so far; the rest is paid
 * once it is finished, less what earlier invoices already paid.
 */

describe("which jobs count as finished, started or paused", () => {
  it("sorts each job status into its group", () => {
    expect(invoiceWorkState("COMPLETED")).toBe("FINISHED");
    expect(invoiceWorkState("SUBMITTED")).toBe("FINISHED");
    expect(invoiceWorkState("IN_PROGRESS")).toBe("STARTED");
    expect(invoiceWorkState("WAITING_CONTINUATION_APPROVAL")).toBe("STARTED");
    expect(invoiceWorkState("PAUSED")).toBe("PAUSED");
  });

  it("gives no group to a job that was never started", () => {
    expect(invoiceWorkState("ASSIGNED")).toBeNull();
    expect(invoiceWorkState("UNASSIGNED")).toBeNull();
  });
});

describe("hours paid for an unfinished job", () => {
  it("pays the time recorded so far", () => {
    expect(unfinishedPaidHours({ recordedHours: 1.3333, allocatedHours: 3, split: 1 })).toBe(1.33);
  });

  it("never pays more than this cleaner's share of the allocated time", () => {
    expect(unfinishedPaidHours({ recordedHours: 5, allocatedHours: 3, split: 1 })).toBe(3);
    expect(unfinishedPaidHours({ recordedHours: 5, allocatedHours: 3, split: 2 })).toBe(1.5);
  });

  it("lets the recorded time stand when no time was allocated", () => {
    expect(unfinishedPaidHours({ recordedHours: 2.5, allocatedHours: null, split: 1 })).toBe(2.5);
    expect(unfinishedPaidHours({ recordedHours: 2.5, allocatedHours: 0, split: 2 })).toBe(2.5);
  });

  it("pays nothing for no recorded time, and never a negative figure", () => {
    expect(unfinishedPaidHours({ recordedHours: 0, allocatedHours: 3, split: 1 })).toBe(0);
    expect(unfinishedPaidHours({ recordedHours: -4, allocatedHours: 3, split: 1 })).toBe(0);
  });
});

describe("what is still owed on a job", () => {
  it("takes off what was already paid, to the cent", () => {
    expect(baseStillOwed(100, 46.67)).toBe(53.33);
  });

  it("never goes below zero when more was already paid", () => {
    expect(baseStillOwed(40, 46.67)).toBe(0);
  });

  it("ignores a negative earlier payment", () => {
    expect(baseStillOwed(100, -20)).toBe(100);
  });
});

describe("reading earlier invoices", () => {
  const partSnapshot = {
    jobIds: ["finished", "started"],
    partJobs: { started: { paidBase: 46.67, hours: 1.33, state: "STARTED" } },
    lines: [
      { description: "Finished job", quantity: 1, unitAmount: 100 },
      { description: "Started job", quantity: 1, unitAmount: 56.67, partJobId: "started", partExtras: 10 },
    ],
  };

  it("treats a job billed without a part record as fully invoiced", () => {
    const prior = priorJobPayments([partSnapshot]);
    expect(prior.fullyInvoiced.has("finished")).toBe(true);
    expect(prior.fullyInvoiced.has("started")).toBe(false);
  });

  it("reads the base pay a part-paid job was billed, without its extras", () => {
    expect(priorJobPayments([partSnapshot]).partPaidBase.get("started")).toBe(46.67);
  });

  it("follows an office amendment of the part-paid line", () => {
    const amended = {
      ...partSnapshot,
      lines: [partSnapshot.lines[0], { ...partSnapshot.lines[1], unitAmount: 40, amendedByOffice: true }],
    };
    expect(priorJobPayments([amended]).partPaidBase.get("started")).toBe(30);
  });

  it("counts nothing as paid when the office removed the line", () => {
    const removed = { ...partSnapshot, lines: [partSnapshot.lines[0]] };
    expect(priorJobPayments([removed]).partPaidBase.get("started")).toBe(0);
  });

  it("adds up two part payments of the same job", () => {
    const second = {
      jobIds: ["started"],
      partJobs: { started: { paidBase: 20, hours: 0.5, state: "PAUSED" } },
      lines: [{ description: "Started job", quantity: 1, unitAmount: 20, partJobId: "started", partExtras: 0 }],
    };
    expect(priorJobPayments([partSnapshot, second]).partPaidBase.get("started")).toBe(66.67);
  });

  it("treats the job as fully invoiced once a later invoice bills it without a part record", () => {
    const balance = { jobIds: ["started"], lines: [{ description: "Balance", quantity: 1, unitAmount: 53.33 }] };
    const prior = priorJobPayments([partSnapshot, balance]);
    expect(prior.fullyInvoiced.has("started")).toBe(true);
    expect(prior.partPaidBase.has("started")).toBe(false);
  });

  it("uses the figure kept at send time for a snapshot with no lines", () => {
    const noLines = { jobIds: ["started"], partJobs: { started: { paidBase: 46.67, hours: 1.33, state: "STARTED" } } };
    expect(priorJobPayments([noLines]).partPaidBase.get("started")).toBe(46.67);
  });

  it("reads old snapshots, empty snapshots and bad part records without failing", () => {
    const prior = priorJobPayments([null, {}, { jobIds: ["old"] }, { jobIds: ["bad"], partJobs: { bad: { paidBase: "x" } } }]);
    expect(Array.from(prior.fullyInvoiced).sort()).toEqual(["bad", "old"]);
    expect(prior.partPaidBase.size).toBe(0);
  });

  it("lists the jobs a snapshot billed while unfinished", () => {
    expect(partJobIdsOf(partSnapshot)).toEqual(["started"]);
    expect(partJobIdsOf({ jobIds: ["a"] })).toEqual([]);
    expect(partJobIdsOf(null)).toEqual([]);
  });
});

describe("what a stored line records", () => {
  it("marks the job and the extras folded into the line", () => {
    expect(partLineMarker({ jobId: "job", amount: 56.67, baseAmount: 46.67 })).toEqual({ partJobId: "job", partExtras: 10 });
  });
});

describe("the words printed beside a job line", () => {
  it("says nothing for a plain finished job", () => {
    expect(invoiceJobNote({ workState: "FINISHED", alreadyPaidBase: 0 })).toBeNull();
    expect(invoiceJobNote({})).toBeNull();
  });

  it("says a started or paused job is paid for the time recorded so far", () => {
    expect(invoiceJobNote({ workState: "STARTED" })).toBe("Started, not finished: time recorded so far");
    expect(invoiceJobNote({ workState: "PAUSED" })).toBe("Paused, not finished: time recorded so far");
  });

  it("names what an earlier invoice already billed", () => {
    expect(invoiceJobNote({ workState: "FINISHED", alreadyPaidBase: 46.67 })).toBe("Balance of this job, less $46.67 already invoiced");
    expect(invoiceJobNote({ workState: "STARTED", alreadyPaidBase: 20 })).toBe(
      "Started, not finished: time recorded so far, less $20.00 already invoiced"
    );
  });
});

import { describe, expect, it } from "vitest";
import { invoiceJobNote, officePayRule, pausedJobAmount } from "@/lib/cleaner/invoice-started-jobs";

/**
 * Paused jobs on a cleaner invoice (owner request 2026-12-23): a paused job
 * the cleaner adds is paid as the office set the job, and the cleaner may
 * lower that amount, never raise it.
 */

describe("how the office set the job to be paid", () => {
  it("reads fixed pay, pay hours and clocked time from the canonical pay result", () => {
    expect(officePayRule({ source: "CUSTOM", payBasis: "ALLOCATED" })).toBe("FIXED_PAY");
    expect(officePayRule({ source: "CUSTOM", payBasis: "TIMER" })).toBe("FIXED_PAY");
    expect(officePayRule({ source: "JOBTYPE_RATE", payBasis: "ALLOCATED" })).toBe("ASSIGNED_HOURS");
    expect(officePayRule({ source: "JOBTYPE_RATE", payBasis: "TIMER" })).toBe("CLOCKED_TIME");
  });
});

describe("the cleaner's amount for a paused job", () => {
  const label = "Harbour View (10/01/2026)";

  it("uses the office's figure when no amount is given", () => {
    expect(pausedJobAmount({ officeBase: 100, requested: undefined, jobLabel: label })).toEqual({ ok: true, base: 100, changed: false });
    expect(pausedJobAmount({ officeBase: 100, requested: null, jobLabel: label })).toEqual({ ok: true, base: 100, changed: false });
  });

  it("accepts a lower amount, rounded to cents", () => {
    expect(pausedJobAmount({ officeBase: 100, requested: 35.456, jobLabel: label })).toEqual({ ok: true, base: 35.46, changed: true });
    expect(pausedJobAmount({ officeBase: 100, requested: 0.01, jobLabel: label })).toEqual({ ok: true, base: 0.01, changed: true });
  });

  it("treats the office's own figure as unchanged", () => {
    expect(pausedJobAmount({ officeBase: 100, requested: 100, jobLabel: label })).toEqual({ ok: true, base: 100, changed: false });
    expect(pausedJobAmount({ officeBase: 100, requested: 100.004, jobLabel: label })).toEqual({ ok: true, base: 100, changed: false });
  });

  it("refuses more than the office's figure and says the figure", () => {
    const result = pausedJobAmount({ officeBase: 100, requested: 100.01, jobLabel: label });
    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.error).toBe(
      "The amount for Harbour View (10/01/2026) is more than the office's figure of $100.00. Enter $100.00 or less.",
    );
  });

  it("refuses zero, a negative amount and a value that is not a number", () => {
    for (const requested of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const result = pausedJobAmount({ officeBase: 100, requested, jobLabel: label });
      expect(result.ok).toBe(false);
      expect(result.ok ? "" : result.error).toBe("Enter an amount above $0.00 for Harbour View (10/01/2026), or leave the job out.");
    }
  });

  it("allows nothing above an office figure of $0.00", () => {
    expect(pausedJobAmount({ officeBase: 0, requested: undefined, jobLabel: label })).toEqual({ ok: true, base: 0, changed: false });
    expect(pausedJobAmount({ officeBase: 0, requested: 5, jobLabel: label }).ok).toBe(false);
  });
});

describe("the words on a paused job's bill line", () => {
  it("names the office's rule", () => {
    expect(invoiceJobNote({ workState: "PAUSED", officePayRule: "FIXED_PAY" })).toBe("Paused, not finished: fixed pay set by the office");
    expect(invoiceJobNote({ workState: "PAUSED", officePayRule: "ASSIGNED_HOURS" })).toBe("Paused, not finished: pay hours set by the office");
    expect(invoiceJobNote({ workState: "PAUSED", officePayRule: "CLOCKED_TIME" })).toBe("Paused, not finished: clocked time so far");
  });

  it("says when the payee set the amount, with the office's figure", () => {
    expect(invoiceJobNote({ workState: "PAUSED", officePayRule: "FIXED_PAY", officeBaseAmount: 80 })).toBe(
      "Paused, not finished: amount set by the payee (office figure $80.00)",
    );
  });

  it("keeps an earlier part payment in the words", () => {
    expect(invoiceJobNote({ workState: "PAUSED", officePayRule: "ASSIGNED_HOURS", alreadyPaidBase: 40 })).toBe(
      "Paused, not finished: pay hours set by the office, less $40.00 already invoiced",
    );
  });

  it("leaves a started job's words as they were", () => {
    expect(invoiceJobNote({ workState: "STARTED", officePayRule: "FIXED_PAY", officeBaseAmount: 80 })).toBe("Started, not finished: time recorded so far");
  });
});

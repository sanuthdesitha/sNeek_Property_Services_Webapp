import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Started jobs on the cleaner invoice (owner request 2026-12-20).
 *
 *  - A started job goes on the invoice for the time recorded so far, only for
 *    the cleaner's own invoice screens (`includeStartedJobs`). Pay runs and
 *    the office forecast keep to finished work.
 *  - A paused job goes on only when the cleaner names it, paid as the office
 *    set the job (fixed pay, pay hours, or clocked time when no pay hours
 *    are set), and the cleaner may lower that amount (2026-12-23).
 *  - Once the job is finished, the next invoice carries its normal pay less
 *    what the earlier invoice already billed.
 */

const jobFindMany = vi.fn(async (_args?: unknown) => [] as unknown[]);
const timeLogFindMany = vi.fn(async (_args?: unknown) => [] as unknown[]);
const submissionFindMany = vi.fn(async (_args?: unknown) => [] as unknown[]);

vi.mock("@/lib/db", () => ({
  db: {
    userPayRate: { findMany: async () => [] },
    staffLeave: { findMany: async () => [] },
    user: {
      findUnique: vi.fn(async () => ({
        name: "Cleaner",
        email: "cleaner@example.com",
        phone: null,
        address: null,
        suburb: null,
        state: null,
        postcode: null,
        abn: null,
        hourlyRate: 30,
        bankBsb: null,
        bankAccountNumber: null,
        bankAccountName: null,
      })),
    },
    job: { findMany: jobFindMany },
    cleanerPayAdjustment: { findMany: vi.fn(async () => []) },
    cleanerInvoiceSubmission: { findMany: submissionFindMany },
    qaAssignment: { findMany: vi.fn(async () => []) },
    timeLog: { findMany: timeLogFindMany },
  },
}));

vi.mock("@/lib/settings", () => ({
  getAppSettings: vi.fn(async () => ({
    companyName: "sNeek",
    cleanerJobHourlyRates: {},
    reportLogoUrl: "",
    logoUrl: "",
    qaPay: { defaultMode: "HOURLY", defaultFixedAmount: 0, defaultHourlyRate: 30, defaultHoursPerInspection: 1 },
  })),
}));

vi.mock("@/lib/inventory/shopping-runs", () => ({
  listCleanerReimbursableShoppingRuns: vi.fn(async () => []),
  listCleanerApprovedShoppingTimeRuns: vi.fn(async () => []),
}));

type JobFixture = Record<string, unknown>;

function job(over: JobFixture = {}): JobFixture {
  return {
    id: "job1",
    jobNumber: "J-1",
    status: "COMPLETED",
    jobType: "STANDARD_CLEAN",
    estimatedHours: 2,
    scheduledDate: new Date("2026-01-10T00:00:00Z"),
    completedAt: null,
    updatedAt: new Date("2026-01-10T05:00:00Z"),
    internalNotes: null,
    isRework: false,
    reworkPayAmount: null,
    property: { name: "Harbour View" },
    assignments: [{ userId: "u1", payRate: 50, removedAt: null }],
    ...over,
  };
}

/** A finished timer segment of this many minutes. */
function stoppedLog(jobId: string, minutes: number) {
  return { jobId, durationM: minutes, startedAt: new Date("2026-01-10T01:00:00Z"), stoppedAt: new Date("2026-01-10T03:00:00Z") };
}

async function build(options: Record<string, unknown> = {}) {
  const { getCleanerInvoiceData } = await import("@/lib/cleaner/invoice");
  return getCleanerInvoiceData({ userId: "u1", startDate: "2026-01-01", endDate: "2026-01-31", ...options } as never);
}

function statusesAsked(): string[] {
  const args = jobFindMany.mock.calls[0]?.[0] as { where?: { status?: { in?: string[] } } } | undefined;
  return args?.where?.status?.in ?? [];
}

describe("cleaner invoice: started and paused jobs", { timeout: 30000 }, () => {
  beforeEach(() => {
    jobFindMany.mockReset();
    timeLogFindMany.mockReset();
    submissionFindMany.mockReset();
    jobFindMany.mockResolvedValue([]);
    timeLogFindMany.mockResolvedValue([]);
    submissionFindMany.mockResolvedValue([]);
  });

  it("asks only for finished jobs unless started work was asked for", async () => {
    await build();
    expect(statusesAsked()).toEqual(["SUBMITTED", "QA_REVIEW", "COMPLETED", "INVOICED"]);
    const logArgs = timeLogFindMany.mock.calls[0]?.[0] as { where?: Record<string, unknown> } | undefined;
    expect(logArgs).toBeUndefined();
  });

  it("asks for started and paused jobs too on the cleaner's own invoice", async () => {
    await build({ includeStartedJobs: true });
    expect(statusesAsked()).toEqual(expect.arrayContaining(["COMPLETED", "IN_PROGRESS", "WAITING_CONTINUATION_APPROVAL", "PAUSED"]));
  });

  it("counts only stopped timer segments for finished-only callers", async () => {
    jobFindMany.mockResolvedValue([job()]);
    await build();
    const logArgs = timeLogFindMany.mock.calls[0]?.[0] as { where: Record<string, unknown> };
    expect(logArgs.where.stoppedAt).toEqual({ not: null });
  });

  it("pays a started job for the time recorded so far", async () => {
    jobFindMany.mockResolvedValue([job({ status: "IN_PROGRESS" })]);
    timeLogFindMany.mockResolvedValue([stoppedLog("job1", 80)]);
    const data = await build({ includeStartedJobs: true });
    expect(data.rows).toHaveLength(1);
    expect(data.rows[0].workState).toBe("STARTED");
    expect(data.rows[0].hours).toBe(1.33);
    expect(data.rows[0].baseAmount).toBeCloseTo(66.5, 2);
    expect(data.partJobs).toEqual({ job1: { paidBase: data.rows[0].baseAmount, hours: 1.33, state: "STARTED" } });
    expect(data.workSummary?.started).toEqual({ count: 1, amount: data.rows[0].amount });
  });

  it("counts a timer that is still running", async () => {
    jobFindMany.mockResolvedValue([job({ status: "IN_PROGRESS", estimatedHours: 8 })]);
    timeLogFindMany.mockResolvedValue([{ jobId: "job1", durationM: null, startedAt: new Date(Date.now() - 90 * 60_000), stoppedAt: null }]);
    const data = await build({ includeStartedJobs: true });
    expect(data.rows[0].hours).toBe(1.5);
  });

  it("never pays an unfinished job more than its allocated time", async () => {
    jobFindMany.mockResolvedValue([job({ status: "IN_PROGRESS" })]);
    timeLogFindMany.mockResolvedValue([stoppedLog("job1", 300)]);
    const data = await build({ includeStartedJobs: true });
    expect(data.rows[0].hours).toBe(2);
    expect(data.rows[0].baseAmount).toBe(100);
  });

  it("ignores typed hours on an unfinished job and does not mark it as changed", async () => {
    jobFindMany.mockResolvedValue([job({ status: "IN_PROGRESS" })]);
    timeLogFindMany.mockResolvedValue([stoppedLog("job1", 60)]);
    const data = await build({ includeStartedJobs: true, jobHourOverrides: { job1: 2 } });
    expect(data.rows[0].hours).toBe(1);
    expect(data.rows[0].isHoursOverridden).toBe(false);
  });

  it("pays no travel allowance until the job is finished", async () => {
    const withTravel = JSON.stringify({ version: 1, transportAllowances: { u1: 15 } });
    jobFindMany.mockResolvedValue([job({ status: "IN_PROGRESS", internalNotes: withTravel })]);
    timeLogFindMany.mockResolvedValue([stoppedLog("job1", 60)]);
    const data = await build({ includeStartedJobs: true });
    expect(data.rows[0].transportAllowance).toBe(0);
    expect(data.rows[0].amount).toBe(50);
  });

  it("keeps an unfinished job with a fixed payout off the invoice", async () => {
    const fixed = JSON.stringify({ version: 1, cleanerPayouts: { u1: 80 } });
    jobFindMany.mockResolvedValue([job({ status: "IN_PROGRESS", internalNotes: fixed })]);
    timeLogFindMany.mockResolvedValue([stoppedLog("job1", 60)]);
    const data = await build({ includeStartedJobs: true });
    expect(data.rows).toHaveLength(0);
    expect(data.estimatedPay).toBe(0);
  });

  it("lists a paused job for the popup and keeps it out of every total", async () => {
    jobFindMany.mockResolvedValue([job({ status: "PAUSED" })]);
    timeLogFindMany.mockResolvedValue([stoppedLog("job1", 60)]);
    const data = await build({ includeStartedJobs: true });
    expect(data.rows).toHaveLength(0);
    expect(data.estimatedPay).toBe(0);
    expect(data.hours).toBe(0);
    expect(data.partJobs).toEqual({});
    // Paid as the office set the job: 2 pay hours at $50, not the 1 hour recorded.
    expect(data.pausedJobs).toEqual([
      expect.objectContaining({ jobId: "job1", property: "Harbour View", recordedHours: 1, amount: 100, officePayRule: "ASSIGNED_HOURS" }),
    ]);
    expect(data.workSummary?.pausedNotAdded).toBe(1);
  });

  it("adds a paused job only when the cleaner names it", async () => {
    jobFindMany.mockResolvedValue([job({ status: "PAUSED" })]);
    timeLogFindMany.mockResolvedValue([stoppedLog("job1", 60)]);
    const data = await build({ includeStartedJobs: true, includedPausedJobIds: ["job1"] });
    expect(data.rows).toHaveLength(1);
    expect(data.rows[0].workState).toBe("PAUSED");
    expect(data.estimatedPay).toBe(100);
    expect(data.pausedJobs).toEqual([]);
    expect(data.partJobs?.job1.state).toBe("PAUSED");
    expect(data.partJobs?.job1.officeBase).toBeUndefined();
  });

  it("pays a paused job with no pay hours for the clocked time", async () => {
    jobFindMany.mockResolvedValue([job({ status: "PAUSED", estimatedHours: null })]);
    timeLogFindMany.mockResolvedValue([stoppedLog("job1", 90)]);
    const data = await build({ includeStartedJobs: true, includedPausedJobIds: ["job1"] });
    expect(data.rows[0].officePayRule).toBe("CLOCKED_TIME");
    expect(data.rows[0].hours).toBe(1.5);
    expect(data.rows[0].baseAmount).toBe(75);
  });

  it("pays a paused job with a fixed payout that payout, and lists it for the popup", async () => {
    const fixed = JSON.stringify({ version: 1, cleanerPayouts: { u1: 80 } });
    jobFindMany.mockResolvedValue([job({ status: "PAUSED", internalNotes: fixed })]);
    timeLogFindMany.mockResolvedValue([stoppedLog("job1", 30)]);
    const listed = await build({ includeStartedJobs: true });
    expect(listed.pausedJobs).toEqual([expect.objectContaining({ jobId: "job1", amount: 80, officePayRule: "FIXED_PAY" })]);
    const added = await build({ includeStartedJobs: true, includedPausedJobIds: ["job1"] });
    expect(added.rows[0].officePayRule).toBe("FIXED_PAY");
    expect(added.rows[0].baseAmount).toBe(80);
    expect(added.estimatedPay).toBe(80);
  });

  it("splits a paused job's pay hours across the cleaners on it", async () => {
    jobFindMany.mockResolvedValue([
      job({
        status: "PAUSED",
        assignments: [
          { userId: "u1", payRate: 50, removedAt: null },
          { userId: "u2", payRate: 50, removedAt: null },
        ],
      }),
    ]);
    const data = await build({ includeStartedJobs: true, includedPausedJobIds: ["job1"] });
    expect(data.rows[0].hours).toBe(1);
    expect(data.rows[0].baseAmount).toBe(50);
  });

  it("keeps an unfinished rework off the invoice, paused or not", async () => {
    jobFindMany.mockResolvedValue([job({ status: "PAUSED", isRework: true, reworkPayAmount: 60 })]);
    const data = await build({ includeStartedJobs: true, includedPausedJobIds: ["job1"] });
    expect(data.rows).toHaveLength(0);
    expect(data.pausedJobs).toEqual([]);
  });

  it("uses the cleaner's lower amount for a paused job and keeps the office's figure", async () => {
    jobFindMany.mockResolvedValue([job({ status: "PAUSED" })]);
    const data = await build({ includeStartedJobs: true, includedPausedJobIds: ["job1"], pausedJobAmounts: { job1: 35.5 } });
    expect(data.rows[0].baseAmount).toBe(35.5);
    expect(data.rows[0].amount).toBe(35.5);
    expect(data.rows[0].officeBaseAmount).toBe(100);
    expect(data.estimatedPay).toBe(35.5);
    expect(data.partJobs?.job1).toEqual(expect.objectContaining({ paidBase: 35.5, state: "PAUSED", officeBase: 100 }));
    expect(data.workSummary?.pausedAdded).toEqual({ count: 1, amount: 35.5 });
  });

  it("keeps approved extras on top of the cleaner's amount", async () => {
    jobFindMany.mockResolvedValue([job({ status: "PAUSED" })]);
    const { db } = await import("@/lib/db");
    const adjustments = (db as unknown as { cleanerPayAdjustment: { findMany: ReturnType<typeof vi.fn> } }).cleanerPayAdjustment.findMany;
    adjustments.mockResolvedValueOnce([
      { id: "adj1", jobId: "job1", type: "FIXED", title: "Oven", status: "APPROVED", requestedAmount: 20, approvedAmount: 20, requestedAt: new Date("2026-01-10T00:00:00Z"), reviewedAt: new Date("2026-01-10T00:00:00Z"), cleanerNote: null, adminNote: null, source: null, taxable: true, hours: null, rate: null },
    ]);
    const data = await build({ includeStartedJobs: true, includedPausedJobIds: ["job1"], pausedJobAmounts: { job1: 30 } });
    expect(data.rows[0].baseAmount).toBe(30);
    expect(data.rows[0].approvedExtraAmount).toBe(20);
    expect(data.rows[0].amount).toBe(50);
  });

  it("treats the office's own figure, typed, as unchanged", async () => {
    jobFindMany.mockResolvedValue([job({ status: "PAUSED" })]);
    const data = await build({ includeStartedJobs: true, includedPausedJobIds: ["job1"], pausedJobAmounts: { job1: 100 } });
    expect(data.rows[0].baseAmount).toBe(100);
    expect(data.rows[0].officeBaseAmount).toBeUndefined();
  });

  it("refuses an amount above the office's figure, naming the job", async () => {
    jobFindMany.mockResolvedValue([job({ status: "PAUSED" })]);
    await expect(build({ includeStartedJobs: true, includedPausedJobIds: ["job1"], pausedJobAmounts: { job1: 100.01 } })).rejects.toThrow(
      /Harbour View .* more than the office's figure of \$100\.00/,
    );
  });

  it("refuses a zero amount instead of billing nothing", async () => {
    jobFindMany.mockResolvedValue([job({ status: "PAUSED" })]);
    await expect(build({ includeStartedJobs: true, includedPausedJobIds: ["job1"], pausedJobAmounts: { job1: 0 } })).rejects.toThrow(/above \$0\.00/);
  });

  it("ignores an amount for a paused job that was not added", async () => {
    jobFindMany.mockResolvedValue([job({ status: "PAUSED" })]);
    const data = await build({ includeStartedJobs: true, pausedJobAmounts: { job1: 999 } });
    expect(data.rows).toHaveLength(0);
    expect(data.pausedJobs?.[0].amount).toBe(100);
  });

  it("caps the cleaner's amount at what is still owed after an earlier part payment", async () => {
    submissionFindMany.mockResolvedValue([
      {
        lineData: {
          jobIds: ["job1"],
          partJobs: { job1: { paidBase: 40, hours: 0.8, state: "STARTED" } },
          lines: [{ description: "Started", quantity: 1, unitAmount: 40, partJobId: "job1", partExtras: 0 }],
        },
      },
    ]);
    jobFindMany.mockResolvedValue([job({ status: "PAUSED" })]);
    const owed = await build({ excludeInvoicedJobs: true, includeStartedJobs: true, includedPausedJobIds: ["job1"] });
    expect(owed.rows[0].baseAmount).toBe(60);
    await expect(
      build({ excludeInvoicedJobs: true, includeStartedJobs: true, includedPausedJobIds: ["job1"], pausedJobAmounts: { job1: 61 } }),
    ).rejects.toThrow(/\$60\.00/);
  });

  it("bills the rest after the cleaner's lower amount once the job is finished", async () => {
    submissionFindMany.mockResolvedValue([
      {
        lineData: {
          jobIds: ["job1"],
          partJobs: { job1: { paidBase: 35.5, hours: 2, state: "PAUSED", officeBase: 100 } },
          lines: [{ description: "Paused", quantity: 1, unitAmount: 35.5, partJobId: "job1", partExtras: 0 }],
        },
      },
    ]);
    jobFindMany.mockResolvedValue([job({ status: "COMPLETED" })]);
    const data = await build({ excludeInvoicedJobs: true, includeStartedJobs: true });
    expect(data.rows[0].alreadyPaidBase).toBe(35.5);
    expect(data.rows[0].baseAmount).toBe(64.5);
  });

  it("does not add a named paused job for a caller that did not ask for started work", async () => {
    jobFindMany.mockResolvedValue([job({ status: "PAUSED" })]);
    const data = await build({ includedPausedJobIds: ["job1"] });
    expect(data.rows).toHaveLength(0);
  });

  it("bills the balance once a part-paid job is finished", async () => {
    submissionFindMany.mockResolvedValue([
      {
        lineData: {
          jobIds: ["job1"],
          partJobs: { job1: { paidBase: 40, hours: 0.8, state: "STARTED" } },
          lines: [{ description: "Started", quantity: 1, unitAmount: 40, partJobId: "job1", partExtras: 0 }],
        },
      },
    ]);
    jobFindMany.mockResolvedValue([job({ status: "COMPLETED" })]);
    const data = await build({ includeStartedJobs: true, excludeInvoicedJobs: true });
    expect(data.rows[0].workState).toBe("FINISHED");
    expect(data.rows[0].alreadyPaidBase).toBe(40);
    expect(data.rows[0].baseAmount).toBe(60);
    expect(data.rows[0].amount).toBe(60);
    expect(data.estimatedPay).toBe(60);
    expect(data.partJobs).toEqual({});
  });

  it("does not ask for a job an earlier invoice billed in full", async () => {
    submissionFindMany.mockResolvedValue([{ lineData: { jobIds: ["job1"] } }]);
    await build({ includeStartedJobs: true, excludeInvoicedJobs: true });
    const args = jobFindMany.mock.calls[0]?.[0] as { where: { id?: { notIn?: string[] } } };
    expect(args.where.id?.notIn).toEqual(["job1"]);
  });

  it("still asks for a job an earlier invoice only part-paid", async () => {
    submissionFindMany.mockResolvedValue([
      { lineData: { jobIds: ["job1"], partJobs: { job1: { paidBase: 40, hours: 0.8, state: "STARTED" } } } },
    ]);
    await build({ includeStartedJobs: true, excludeInvoicedJobs: true });
    const args = jobFindMany.mock.calls[0]?.[0] as { where: { id?: { notIn?: string[] } } };
    expect(args.where.id?.notIn ?? []).not.toContain("job1");
  });

  it("prints on the PDF that the job is not finished", async () => {
    const { buildCleanerInvoiceHtml } = await import("@/lib/cleaner/invoice");
    jobFindMany.mockResolvedValue([job({ status: "IN_PROGRESS" })]);
    timeLogFindMany.mockResolvedValue([stoppedLog("job1", 60)]);
    const html = buildCleanerInvoiceHtml(await build({ includeStartedJobs: true }));
    expect(html).toContain("Started, not finished: time recorded so far");
  });
});

// @vitest-environment node
/**
 * Submit and the auto clock-out sweep cap a resumed job at the same point
 * (owner-approved 2026-12-23). `buildClockReview` used to drop
 * `completedDurationMinutes` before resolving the cutoff, so on submit the
 * estimate cutoff, the maximum job length and the assigned-hours multiple
 * were measured from the current segment only, while the sweep counted the
 * earlier segments.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSettings } from "@/lib/settings";

const mocks = vi.hoisted(() => ({
  settings: null as AppSettings | null,
  find: vi.fn(),
  aggregate: vi.fn(),
  claim: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({
  db: {
    timeLog: { findMany: mocks.find, aggregate: mocks.aggregate },
    $transaction: mocks.transaction,
  },
}));
vi.mock("@/lib/settings", async () => {
  const actual = await vi.importActual<typeof import("@/lib/settings")>("@/lib/settings");
  return { ...actual, getAppSettings: async () => mocks.settings };
});
vi.mock("@/lib/notifications/wording/render", () => ({
  loadNotificationWording: async () => ({ render: () => ({ title: "Auto clock-out", body: "Stopped" }) }),
}));

import { DEFAULT_SETTINGS } from "@/lib/settings";
import { buildClockReview } from "@/lib/time/clock-rules";
import { autoClockOutStaleTimeLogsForUser } from "@/lib/time/auto-clockout";

interface ClockJob {
  scheduledDate: Date;
  dueTime: string | null;
  endTime: string | null;
  estimatedHours: number | null;
}

// Second segment started at 13:00 Sydney; the first segment already ran 90 min.
const startedAt = new Date("2026-10-03T03:00:00Z");
const earlierSegmentMinutes = 90;
const longAfterCutoff = new Date("2026-10-04T03:00:00Z");

function settingsWith(autoClockOut: Partial<AppSettings["autoClockOut"]>): AppSettings {
  return {
    ...DEFAULT_SETTINGS,
    autoClockOut: { ...DEFAULT_SETTINGS.autoClockOut, enabled: true, fallbackAtMidnight: false, ...autoClockOut },
  };
}

const jobWithoutTimes: ClockJob = {
  scheduledDate: new Date("2026-10-03T00:00:00Z"),
  dueTime: null,
  endTime: null,
  estimatedHours: 2,
};

/** Runs the real sweep for one open segment and returns the minutes it kept. */
async function sweepKeptMinutes(job: ClockJob, settings: AppSettings, completedMinutes: number) {
  mocks.settings = settings;
  mocks.find.mockResolvedValue([
    { id: "log", jobId: "job", startedAt, notes: null, job: { id: "job", jobNumber: "J1", property: { name: "P" }, ...job } },
  ]);
  mocks.aggregate.mockResolvedValue({ _sum: { durationM: completedMinutes } });
  mocks.claim.mockResolvedValue({ count: 1 });
  mocks.transaction.mockImplementation(async (run: (tx: unknown) => Promise<unknown>) =>
    run({ timeLog: { updateMany: mocks.claim }, notification: { create: vi.fn() }, auditLog: { create: vi.fn() } })
  );
  vi.useFakeTimers();
  vi.setSystemTime(longAfterCutoff);
  try {
    expect(await autoClockOutStaleTimeLogsForUser("cleaner")).toBe(1);
  } finally {
    vi.useRealTimers();
  }
  const data = mocks.claim.mock.calls[0][0].data as { stoppedAt: Date; durationM: number };
  return data;
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("submit review counts earlier segments like the sweep", () => {
  const cases: Array<{ name: string; job: ClockJob; settings: AppSettings; expectedKept: number }> = [
    {
      name: "estimate cutoff",
      job: jobWithoutTimes,
      settings: settingsWith({ stopAtEstimatedDuration: true }),
      expectedKept: 120 - earlierSegmentMinutes,
    },
    {
      name: "maximum job length",
      job: jobWithoutTimes,
      settings: settingsWith({ stopAtEstimatedDuration: false, maxJobLengthHours: 3 }),
      expectedKept: 180 - earlierSegmentMinutes,
    },
    {
      name: "multiple of the assigned hours",
      job: { ...jobWithoutTimes, dueTime: "12:00" },
      settings: settingsWith({ assignedHoursMultiple: 4 }),
      expectedKept: 8 * 60 - earlierSegmentMinutes,
    },
  ];

  for (const testCase of cases) {
    it(`caps a resumed job at the same point on submit as the sweep (${testCase.name})`, async () => {
      const swept = await sweepKeptMinutes(testCase.job, testCase.settings, earlierSegmentMinutes);
      const review = buildClockReview({
        job: testCase.job,
        startedAt,
        completedDurationMinutes: earlierSegmentMinutes,
        settings: testCase.settings,
        now: longAfterCutoff,
      });

      expect(review.cappedRunningDurationMinutes).toBe(testCase.expectedKept);
      expect(review.cappedRunningDurationMinutes).toBe(swept.durationM);
      expect(review.suggestedStoppedAt.getTime()).toBe(swept.stoppedAt.getTime());
      expect(review.cappedTotalDurationMinutes).toBe(testCase.expectedKept + earlierSegmentMinutes);
      expect(review.exceedsAllowedDuration).toBe(true);
    });
  }

  it("keeps nothing more when earlier segments already passed the limit", () => {
    const review = buildClockReview({
      job: jobWithoutTimes,
      startedAt,
      completedDurationMinutes: 150,
      settings: settingsWith({ stopAtEstimatedDuration: true }),
      now: longAfterCutoff,
    });
    expect(review.cappedRunningDurationMinutes).toBe(0);
    expect(review.suggestedStoppedAt.getTime()).toBe(startedAt.getTime());
  });
});

describe("single-segment job is unchanged", () => {
  it("still caps at the full estimate", () => {
    const review = buildClockReview({
      job: jobWithoutTimes,
      startedAt,
      completedDurationMinutes: 0,
      settings: settingsWith({ stopAtEstimatedDuration: true }),
      now: longAfterCutoff,
    });
    expect(review.cappedRunningDurationMinutes).toBe(120);
    expect(review.allowedDurationMinutes).toBe(120);
  });

  it("still caps at the full maximum job length and the full assigned multiple", () => {
    const maxLength = buildClockReview({
      job: jobWithoutTimes,
      startedAt,
      completedDurationMinutes: 0,
      settings: settingsWith({ maxJobLengthHours: 3 }),
      now: longAfterCutoff,
    });
    expect(maxLength.cappedRunningDurationMinutes).toBe(180);
    const multiple = buildClockReview({
      job: { ...jobWithoutTimes, dueTime: "12:00" },
      startedAt,
      completedDurationMinutes: 0,
      settings: settingsWith({ assignedHoursMultiple: 4 }),
      now: longAfterCutoff,
    });
    expect(multiple.cappedRunningDurationMinutes).toBe(8 * 60);
  });

  it("due-time cutoff ignores earlier segments, as before", () => {
    const job = { ...jobWithoutTimes, estimatedHours: null, dueTime: "15:00" };
    const settings = settingsWith({});
    const first = buildClockReview({ job, startedAt, completedDurationMinutes: 0, settings, now: longAfterCutoff });
    const resumed = buildClockReview({ job, startedAt, completedDurationMinutes: 90, settings, now: longAfterCutoff });
    expect(resumed.cutoffAt?.getTime()).toBe(first.cutoffAt?.getTime());
    expect(resumed.cappedRunningDurationMinutes).toBe(first.cappedRunningDurationMinutes);
  });
});

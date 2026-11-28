import { describe, expect, it } from "vitest";
import { dueFixNotices, fixNoticeDueAt, fixNoticePartId, fixNoticeState } from "@/lib/quality/fix-reminder-rules";
import { PILOTS } from "@/lib/pilots/registry";
import { QA_FIX_REMINDER_WORDING } from "@/lib/notifications/wording/definitions/qa-fix-reminder";

const HOUR = 3_600_000;
const NOW = new Date("2026-11-28T12:00:00Z");
const longAgo = new Date("2026-01-01T00:00:00Z");
const raised = (hoursAgo: number) => new Date(NOW.getTime() - hoursAgo * HOUR);

describe("QA 48-hour clock: which notices are due", () => {
  it("nothing before 36 h; the reminder from 36 h to 48 h; only the overdue alert after 48 h", () => {
    expect(dueFixNotices({ rectificationStatus: "PENDING", createdAt: raised(35.9) }, NOW, longAgo)).toEqual([]);
    expect(dueFixNotices({ rectificationStatus: "PENDING", createdAt: raised(36) }, NOW, longAgo)).toEqual(["REMINDER_36H"]);
    expect(dueFixNotices({ rectificationStatus: "RETURNED_TO_CLEANER", createdAt: raised(48) }, NOW, longAgo)).toEqual(["REMINDER_36H"]);
    expect(dueFixNotices({ rectificationStatus: "NOT_FIXED", createdAt: raised(48.1) }, NOW, longAgo)).toEqual(["OVERDUE_48H"]);
  });

  it("a fixed issue gets nothing", () => {
    for (const status of ["FIXED_BY_QA", "FIXED_BY_MANAGER", "FIXED_BY_OTHER_CLEANER"]) {
      expect(dueFixNotices({ rectificationStatus: status, createdAt: raised(40) }, NOW, longAgo)).toEqual([]);
    }
  });

  it("a moment that passed before the pilot was switched on is not sent; unknown switch-on time sends nothing", () => {
    const createdAt = raised(50);
    expect(dueFixNotices({ rectificationStatus: "PENDING", createdAt }, NOW, new Date(fixNoticeDueAt("OVERDUE_48H", createdAt).getTime() + 1))).toEqual([]);
    expect(dueFixNotices({ rectificationStatus: "PENDING", createdAt }, NOW, fixNoticeDueAt("OVERDUE_48H", createdAt))).toEqual(["OVERDUE_48H"]);
    expect(dueFixNotices({ rectificationStatus: "PENDING", createdAt }, NOW, null)).toEqual([]);
    expect(dueFixNotices({ rectificationStatus: "PENDING", createdAt: new Date("not a date") }, NOW, longAgo)).toEqual([]);
  });

  it("the record never says more than the pipeline took", () => {
    expect(fixNoticeState(["queued", "inbox_available"])).toBe("IN_INBOX");
    expect(fixNoticeState(["queued", "skipped"])).toBe("QUEUED");
    expect(fixNoticeState(["skipped", "switched_off"])).toBe("NOT_QUEUED");
    expect(fixNoticeState([])).toBe("NOT_QUEUED");
  });

  it("every notice has inbox wording and the pilot is built", () => {
    const parts = new Set(QA_FIX_REMINDER_WORDING.parts.map((part) => `${part.id}:${part.transport}`));
    for (const kind of ["REMINDER_36H", "OVERDUE_48H"] as const) {
      for (const audience of ["cleaner", "office"] as const) expect(parts.has(`${fixNoticePartId(kind, audience)}:INBOX`)).toBe(true);
    }
    expect(QA_FIX_REMINDER_WORDING.parts.every((part) => part.transport === "INBOX")).toBe(true);
    expect(PILOTS.find((pilot) => pilot.key === "qa-fix-reminders")?.built).toBe(true);
  });
});

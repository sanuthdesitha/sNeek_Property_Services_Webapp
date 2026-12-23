/** Maintenance mode's expected-back wording: shown in the organisation's timezone, never a switch. */
import { describe, expect, it } from "vitest";
import { clockTime, closedFor, dayTime, expectedBack } from "@/lib/maintenance/expected-back";

const TZ = "Australia/Sydney";
const NOW = Date.parse("2026-12-20T04:00:00.000Z"); // 3:00 pm in Sydney (AEDT)

describe("expected-back wording", () => {
  it("shows the clock time in the organisation's timezone", () => {
    expect(clockTime("2026-12-20T04:30:00.000Z", TZ)).toBe("3:30 pm");
    expect(dayTime("2026-12-20T13:30:00.000Z", TZ)).toBe("21 Dec, 12:30 am");
  });

  it("counts down, then says any minute, then admits it is late", () => {
    expect(expectedBack("2026-12-20T04:25:00.000Z", NOW, TZ)).toEqual({ time: "3:25 pm", relative: "about 25 minutes", overdueMinutes: 0 });
    expect(expectedBack("2026-12-20T05:30:00.000Z", NOW, TZ)?.relative).toBe("about 1 hour 30 min");
    expect(expectedBack("2026-12-20T04:01:00.000Z", NOW, TZ)?.relative).toBe("any minute now");
    expect(expectedBack("2026-12-20T03:50:00.000Z", NOW, TZ)).toEqual({ time: "2:50 pm", relative: "running a little late", overdueMinutes: 10 });
  });

  it("says nothing when no time was given or it cannot be read", () => {
    expect(expectedBack(null, NOW, TZ)).toBeNull();
    expect(expectedBack("not a time", NOW, TZ)).toBeNull();
  });

  it("reports how long it has been closed", () => {
    expect(closedFor("2026-12-20T03:42:00.000Z", NOW)).toBe("18 min");
    expect(closedFor("2026-12-20T02:55:00.000Z", NOW)).toBe("1 hour 5 min");
    expect(closedFor("2026-12-20T03:59:50.000Z", NOW)).toBe("just now");
    expect(closedFor(null, NOW)).toBeNull();
  });
});

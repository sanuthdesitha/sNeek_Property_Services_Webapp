/**
 * Maintenance mode's "expected back" wording (brief feature 3 redesign,
 * 2026-12-20). Plain module: used by the maintenance page, its preview in
 * Settings and the administrator strip. Times are shown in the organisation's
 * timezone. The time is a promise to people, never a switch.
 */
import { formatInTimeZone } from "date-fns-tz";

export type ExpectedBack = {
  /** "3:30 pm" */
  time: string;
  /** "about 25 minutes", "any minute now", or "running a little late". */
  relative: string;
  /** Minutes past the expected time (0 while it is still ahead). */
  overdueMinutes: number;
};

export function clockTime(iso: string, timezone: string): string {
  return formatInTimeZone(new Date(iso), timezone, "h:mm a").replace("AM", "am").replace("PM", "pm");
}

/** "20 Dec, 7:41 pm", for the maintenance history. */
export function dayTime(iso: string, timezone: string): string {
  return formatInTimeZone(new Date(iso), timezone, "d MMM, h:mm a").replace("AM", "am").replace("PM", "pm");
}

function minutesText(minutes: number): string {
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const hourText = `${hours} hour${hours === 1 ? "" : "s"}`;
  return rest ? `${hourText} ${rest} min` : hourText;
}

export function expectedBack(iso: string | null, nowMs: number, timezone: string): ExpectedBack | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return null;
  const minutesLeft = Math.round((at - nowMs) / 60_000);
  const overdueMinutes = Math.max(0, -minutesLeft);
  const relative = minutesLeft >= 2 ? `about ${minutesText(minutesLeft)}` : minutesLeft >= -1 ? "any minute now" : "running a little late";
  return { time: clockTime(iso, timezone), relative, overdueMinutes };
}

/** How long it has been closed: "just now", "18 min", "1 hour 5 min". */
export function closedFor(startedAt: string | null, nowMs: number): string | null {
  if (!startedAt) return null;
  const start = Date.parse(startedAt);
  if (Number.isNaN(start)) return null;
  const minutes = Math.max(0, Math.round((nowMs - start) / 60_000));
  if (minutes < 1) return "just now";
  return minutes < 60 ? `${minutes} min` : minutesText(minutes);
}

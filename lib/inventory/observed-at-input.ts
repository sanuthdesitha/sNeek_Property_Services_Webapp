/**
 * The "When you observed that count" field (walk findings F17/F18, 2026-12-03).
 *
 * A count needs an observation time, so typing a count fills the time with
 * "now" — unless the person already set a time themselves. While the count is
 * blank the time stays blank (blank count = unknown, no time needed). The
 * input's `max` keeps the picker from offering the future; the server refuses
 * a time more than five minutes ahead of its own clock regardless.
 */
const pad = (value: number) => String(value).padStart(2, "0");

/** A `datetime-local` value (local wall clock, seconds) for a moment. */
export function localDateTimeInputValue(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** Upper bound for the input: the server's five-minute tolerance. */
export function observedAtInputMax(now: Date): string {
  return localDateTimeInputValue(new Date(now.getTime() + 5 * 60 * 1000));
}

export type ObservedAtState = { value: string; setByPerson: boolean };

/** The time after the count changes. */
export function observedAtAfterCountChange(count: string, current: ObservedAtState, now: Date): ObservedAtState {
  if (count.trim() === "") return current.setByPerson ? current : { value: "", setByPerson: false };
  if (current.value) return current;
  return { value: localDateTimeInputValue(now), setByPerson: false };
}

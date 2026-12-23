/**
 * Calendar-day labels for laundry invoices. Days are "yyyy-MM-dd" keys and are
 * never passed through a timezone, so a day is shown as the day it is.
 */
const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

type DayParts = { year: number; month: number; date: number };

function parts(day: string): DayParts | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return null;
  const value = { year: Number(match[1]), month: Number(match[2]), date: Number(match[3]) };
  return value.month >= 1 && value.month <= 12 && value.date >= 1 && value.date <= 31 ? value : null;
}

/** "8 to 14 Dec", "24 Nov to 2 Dec", "30 Dec 2026 to 2 Jan 2027" (long: "1 to 14 December 2026"). */
export function laundryDayRange(startDay: string, endDay: string, style: "short" | "long" = "short"): string {
  const from = parts(startDay);
  const to = parts(endDay);
  if (!from || !to) return `${startDay} to ${endDay}`;
  const names = style === "long" ? MONTHS_LONG : MONTHS_SHORT;
  const withYear = style === "long" || from.year !== to.year;
  const end = `${to.date} ${names[to.month - 1]}${withYear ? ` ${to.year}` : ""}`;
  if (startDay === endDay) return end;
  if (from.year === to.year && from.month === to.month) return `${from.date} to ${end}`;
  const start = `${from.date} ${names[from.month - 1]}${from.year !== to.year ? ` ${from.year}` : ""}`;
  return `${start} to ${end}`;
}

export function laundryMoney(value: number): string {
  return new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", minimumFractionDigits: 2 }).format(value);
}

/** "12 bags" with the runs that had no count named separately; never counts them as zero. */
export function bagWords(bags: number, runsWithoutBagCount: number): string {
  const counted = `${bags} bag${bags === 1 ? "" : "s"}`;
  if (runsWithoutBagCount === 0) return counted;
  return `${counted}, ${runsWithoutBagCount} return${runsWithoutBagCount === 1 ? "" : "s"} with no bag count`;
}

/**
 * Display helpers for the cleaner Jobs list (`/v2/cleaner/jobs`).
 *
 * Pure and plain (no "use client"): the server page and its tests use them.
 * Nothing here reads the database, decides who may see a job or computes pay.
 * Every calendar boundary is a Sydney date key (yyyy-MM-dd), so a job near
 * midnight is grouped under the day the cleaner sees.
 */
import { addDaysToKey, weekMondayKey } from "@/lib/time/sydney-range";

export type JobsListScope = "open" | "history";
export type JobsListPreset = "" | "today" | "tomorrow" | "week" | "custom";

export interface JobsListSearchParams {
  scope?: string;
  q?: string;
  from?: string;
  to?: string;
  preset?: string;
}

/** The list's filter state, read once from the URL. */
export interface JobsListQuery {
  scope: JobsListScope;
  q: string;
  /** The preset named in the URL (kept for links), lower-cased. */
  presetParam: string;
  /** Which date chip is active; "custom" for a free range. */
  activePreset: JobsListPreset;
  fromKey: string | undefined;
  toKey: string | undefined;
  /** Raw free-range inputs, kept so the Custom chip can carry them. */
  rawFrom: string | undefined;
  rawTo: string | undefined;
}

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

/** yyyy-MM-dd (or undefined) if the value is a valid date key. */
export function dateKeyOrUndefined(value?: string): string | undefined {
  if (!value) return undefined;
  return DATE_KEY.test(value) ? value : undefined;
}

/**
 * Reads scope, search and date range. A quick preset (today / tomorrow /
 * week) wins over the free from/to inputs; without one the free inputs apply.
 * Unknown values fall back to the defaults (Upcoming, no range).
 */
export function parseJobsListQuery(params: JobsListSearchParams | undefined, todayKey: string): JobsListQuery {
  const scope: JobsListScope = (params?.scope ?? "open").toLowerCase() === "history" ? "history" : "open";
  const q = (params?.q ?? "").trim();
  const presetParam = (params?.preset ?? "").toLowerCase();
  const rawFrom = params?.from || undefined;
  const rawTo = params?.to || undefined;

  let fromKey: string | undefined;
  let toKey: string | undefined;
  if (presetParam === "today") {
    fromKey = todayKey;
    toKey = todayKey;
  } else if (presetParam === "tomorrow") {
    fromKey = addDaysToKey(todayKey, 1);
    toKey = fromKey;
  } else if (presetParam === "week") {
    fromKey = weekMondayKey(todayKey);
    toKey = addDaysToKey(fromKey, 6);
  } else {
    fromKey = dateKeyOrUndefined(rawFrom);
    toKey = dateKeyOrUndefined(rawTo);
  }

  const activePreset: JobsListPreset =
    presetParam === "today" || presetParam === "tomorrow" || presetParam === "week"
      ? presetParam
      : fromKey || toKey || presetParam === "custom"
        ? "custom"
        : "";

  return { scope, q, presetParam, activePreset, fromKey, toKey, rawFrom, rawTo };
}

const BASE_PATH = "/v2/cleaner/jobs";

function hrefFrom(params: URLSearchParams): string {
  const query = params.toString();
  return query ? `${BASE_PATH}?${query}` : BASE_PATH;
}

/** Link to the other scope tab, keeping search and dates. */
export function scopeHref(query: JobsListQuery, nextScope: JobsListScope): string {
  const params = new URLSearchParams();
  if (nextScope === "history") params.set("scope", "history");
  if (query.q) params.set("q", query.q);
  if (query.presetParam) params.set("preset", query.presetParam);
  if (query.rawFrom) params.set("from", query.rawFrom);
  if (query.rawTo) params.set("to", query.rawTo);
  return hrefFrom(params);
}

/**
 * Link for a date chip. Keeps scope and search; drops the free dates except
 * for Custom, which keeps whatever range is set. "" is "Any date".
 */
export function presetHref(query: JobsListQuery, preset: JobsListPreset): string {
  const params = new URLSearchParams();
  if (query.scope === "history") params.set("scope", "history");
  if (query.q) params.set("q", query.q);
  if (preset) params.set("preset", preset);
  if (preset === "custom") {
    if (query.rawFrom) params.set("from", query.rawFrom);
    if (query.rawTo) params.set("to", query.rawTo);
  }
  return hrefFrom(params);
}

/** Clears search and dates, keeping the scope. */
export function clearFiltersHref(scope: JobsListScope): string {
  return scope === "history" ? `${BASE_PATH}?scope=history` : BASE_PATH;
}

export function hasActiveFilters(query: JobsListQuery): boolean {
  return Boolean(query.q || query.activePreset);
}

/* ── Day grouping ──────────────────────────────────────────────────────── */

export interface DayGroup<T> {
  dateKey: string;
  items: T[];
}

/**
 * Groups rows by their Sydney date key, keeping the incoming order inside
 * each day and the order in which days first appear (the server already
 * sorted: ascending for Upcoming, newest first for History).
 */
export function groupByDay<T>(rows: readonly T[], dateKeyOf: (row: T) => string): DayGroup<T>[] {
  const groups: DayGroup<T>[] = [];
  const byKey = new Map<string, DayGroup<T>>();
  for (const row of rows) {
    const key = dateKeyOf(row);
    let group = byKey.get(key);
    if (!group) {
      group = { dateKey: key, items: [] };
      byKey.set(key, group);
      groups.push(group);
    }
    group.items.push(row);
  }
  return groups;
}

/** "Today", "Tomorrow", "Yesterday", or null for any other day. */
export function relativeDayName(dateKey: string, todayKey: string): string | null {
  if (dateKey === todayKey) return "Today";
  if (dateKey === addDaysToKey(todayKey, 1)) return "Tomorrow";
  if (dateKey === addDaysToKey(todayKey, -1)) return "Yesterday";
  return null;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * "Wed 16 Dec" for a date key, adding the year when it is not the current
 * one. Pure calendar arithmetic on the key: no viewer-timezone shift.
 */
export function dayDateLabel(dateKey: string, todayKey: string): string {
  const [year, month, day] = dateKey.split("-").map(Number);
  const weekday = WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
  const label = `${weekday} ${day} ${MONTHS[month - 1]}`;
  return dateKey.slice(0, 4) === todayKey.slice(0, 4) ? label : `${label} ${year}`;
}

/** "1 job" / "3 jobs". */
export function jobCountLabel(count: number): string {
  return `${count} job${count === 1 ? "" : "s"}`;
}

/* ── Next up ───────────────────────────────────────────────────────────── */

/** Statuses where the cleaner still has work to do on site. */
const WORKING_STATUSES = new Set(["ASSIGNED", "EN_ROUTE", "IN_PROGRESS", "PAUSED", "WAITING_CONTINUATION_APPROVAL"]);
/** Already started: shown as the current job whatever its date. */
const STARTED_STATUSES = new Set(["EN_ROUTE", "IN_PROGRESS", "PAUSED", "WAITING_CONTINUATION_APPROVAL"]);

export interface NextUpCandidate {
  id: string;
  status: string;
  dateKey: string;
  /** True while the cleaner's own assignment still waits for Accept/Decline. */
  pending: boolean;
}

export type NextUpKind = "current" | "next";

/**
 * The job to feature at the top of Upcoming: a started job first (the cleaner
 * is on it now), otherwise the first accepted job dated today or later. Rows
 * must arrive in schedule order. Offers are never featured: they have their
 * own section and must be answered first.
 */
export function pickNextUp<T extends NextUpCandidate>(rows: readonly T[], todayKey: string): { row: T; kind: NextUpKind } | null {
  const started = rows.find((row) => !row.pending && STARTED_STATUSES.has(row.status));
  if (started) return { row: started, kind: "current" };
  const next = rows.find((row) => !row.pending && WORKING_STATUSES.has(row.status) && row.dateKey >= todayKey);
  return next ? { row: next, kind: "next" } : null;
}

/** Directions are offered only while the cleaner still has to go there. */
export function showsDirections(status: string, pending: boolean): boolean {
  return !pending && WORKING_STATUSES.has(status);
}

/** Google Maps directions to a full address; null without one. */
export function directionsHref(address: string): string | null {
  return address ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(address)}` : null;
}

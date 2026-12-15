import { describe, expect, it } from "vitest";
import {
  clearFiltersHref,
  dayDateLabel,
  directionsHref,
  groupByDay,
  hasActiveFilters,
  parseJobsListQuery,
  pickNextUp,
  presetHref,
  relativeDayName,
  scopeHref,
  showsDirections,
} from "@/lib/cleaner/jobs-list-view";

const TODAY = "2026-12-16"; // a Wednesday

describe("cleaner jobs list query", () => {
  it("defaults to Upcoming with no range", () => {
    const query = parseJobsListQuery(undefined, TODAY);
    expect(query).toMatchObject({ scope: "open", q: "", activePreset: "", fromKey: undefined, toKey: undefined });
    expect(hasActiveFilters(query)).toBe(false);
  });

  it("resolves presets to Sydney day keys and lets a preset win over free dates", () => {
    expect(parseJobsListQuery({ preset: "today" }, TODAY)).toMatchObject({ fromKey: TODAY, toKey: TODAY, activePreset: "today" });
    expect(parseJobsListQuery({ preset: "tomorrow" }, TODAY)).toMatchObject({ fromKey: "2026-12-17", toKey: "2026-12-17" });
    expect(parseJobsListQuery({ preset: "week", from: "2026-01-01" }, TODAY)).toMatchObject({
      fromKey: "2026-12-14",
      toKey: "2026-12-20",
      activePreset: "week",
    });
  });

  it("treats a free range as Pick dates and ignores malformed dates", () => {
    expect(parseJobsListQuery({ from: "2026-12-01", to: "2026-12-05" }, TODAY)).toMatchObject({
      fromKey: "2026-12-01",
      toKey: "2026-12-05",
      activePreset: "custom",
    });
    expect(parseJobsListQuery({ from: "yesterday", to: "12/05/2026" }, TODAY)).toMatchObject({
      fromKey: undefined,
      toKey: undefined,
      activePreset: "",
    });
    expect(parseJobsListQuery({ scope: "HISTORY" }, TODAY).scope).toBe("history");
    expect(parseJobsListQuery({ scope: "other" }, TODAY).scope).toBe("open");
  });

  it("keeps the old URLs: scope tabs carry search and dates, chips keep scope and search", () => {
    const query = parseJobsListQuery({ scope: "history", q: "Bondi", from: "2026-12-01", to: "2026-12-05", preset: "custom" }, TODAY);
    expect(scopeHref(query, "open")).toBe("/v2/cleaner/jobs?q=Bondi&preset=custom&from=2026-12-01&to=2026-12-05");
    expect(presetHref(query, "today")).toBe("/v2/cleaner/jobs?scope=history&q=Bondi&preset=today");
    expect(presetHref(query, "custom")).toBe("/v2/cleaner/jobs?scope=history&q=Bondi&preset=custom&from=2026-12-01&to=2026-12-05");
    expect(presetHref(query, "")).toBe("/v2/cleaner/jobs?scope=history&q=Bondi");
    expect(clearFiltersHref("history")).toBe("/v2/cleaner/jobs?scope=history");
    expect(clearFiltersHref("open")).toBe("/v2/cleaner/jobs");
  });
});

describe("cleaner jobs list days", () => {
  it("groups by day in the server's order", () => {
    const rows = [
      { id: "a", day: "2026-12-16" },
      { id: "b", day: "2026-12-17" },
      { id: "c", day: "2026-12-16" },
    ];
    const groups = groupByDay(rows, (row) => row.day);
    expect(groups.map((group) => [group.dateKey, group.items.map((row) => row.id)])).toEqual([
      ["2026-12-16", ["a", "c"]],
      ["2026-12-17", ["b"]],
    ]);
  });

  it("names nearby days and labels the rest without shifting the date", () => {
    expect(relativeDayName(TODAY, TODAY)).toBe("Today");
    expect(relativeDayName("2026-12-17", TODAY)).toBe("Tomorrow");
    expect(relativeDayName("2026-12-15", TODAY)).toBe("Yesterday");
    expect(relativeDayName("2026-12-18", TODAY)).toBeNull();
    expect(dayDateLabel("2026-12-18", TODAY)).toBe("Fri 18 Dec");
    expect(dayDateLabel("2027-01-02", TODAY)).toBe("Sat 2 Jan 2027");
    expect(relativeDayName("2027-01-01", "2026-12-31")).toBe("Tomorrow");
  });
});

describe("cleaner jobs list featured job", () => {
  const row = (id: string, status: string, dateKey: string, pending = false) => ({ id, status, dateKey, pending });

  it("features a started job first, whatever its date", () => {
    const rows = [row("old", "ASSIGNED", "2026-12-10"), row("next", "ASSIGNED", TODAY), row("on", "IN_PROGRESS", "2026-12-15")];
    expect(pickNextUp(rows, TODAY)).toEqual({ row: rows[2], kind: "current" });
  });

  it("otherwise the first accepted job from today on, never an offer or a submitted job", () => {
    const rows = [
      row("past", "ASSIGNED", "2026-12-10"),
      row("offer", "OFFERED", TODAY, true),
      row("pendingAssigned", "ASSIGNED", TODAY, true),
      row("submitted", "SUBMITTED", TODAY),
      row("next", "ASSIGNED", "2026-12-17"),
    ];
    expect(pickNextUp(rows, TODAY)).toEqual({ row: rows[4], kind: "next" });
    expect(pickNextUp([row("offer", "OFFERED", TODAY, true)], TODAY)).toBeNull();
  });

  it("offers directions only while the cleaner still has to go there", () => {
    expect(showsDirections("ASSIGNED", false)).toBe(true);
    expect(showsDirections("IN_PROGRESS", false)).toBe(true);
    expect(showsDirections("ASSIGNED", true)).toBe(false);
    expect(showsDirections("SUBMITTED", false)).toBe(false);
    expect(showsDirections("COMPLETED", false)).toBe(false);
    expect(directionsHref("")).toBeNull();
    expect(directionsHref("1 Beach Rd, Bondi NSW 2026")).toBe(
      "https://www.google.com/maps/dir/?api=1&destination=1%20Beach%20Rd%2C%20Bondi%20NSW%202026",
    );
  });
});

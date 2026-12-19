import { describe, expect, it } from "vitest";
import { isShortStay, SERVICE_JOB_TYPES } from "@/lib/services/profile";
import { withJobTypeExceptions } from "@/lib/forms/short-stay-exceptions";
import { EXCEPTION_DEFS, REPORTED_EXCEPTIONS_FIELD_ID } from "@/lib/checklists/catalog";
import { hasGuestRows } from "@/components/v2/admin/properties/detail/coming-up-card";
import type { ComingUpRow } from "@/lib/properties/coming-up";

const labels = EXCEPTION_DEFS.map((def) => def.label);
const schema = () => ({
  version: 1,
  sections: [
    { id: "rooms", fields: [{ id: "kitchen", type: "checkbox", label: "Kitchen" }] },
    { id: "exceptions", fields: [{ id: REPORTED_EXCEPTIONS_FIELD_ID, type: "multiselect", options: [...labels] }] },
  ],
});

describe("isShortStay", () => {
  it("is true only for the Airbnb turnover", () => {
    expect(SERVICE_JOB_TYPES.filter((type) => isShortStay(type))).toEqual(["AIRBNB_TURNOVER"]);
  });

  it("is false for missing or unknown types", () => {
    expect(isShortStay(null)).toBe(false);
    expect(isShortStay(undefined)).toBe(false);
    expect(isShortStay("NOT_A_TYPE")).toBe(false);
  });
});

describe("guest-only exception options", () => {
  it("keeps every option on a short-stay turnover", () => {
    const input = schema();
    expect(withJobTypeExceptions(input, "AIRBNB_TURNOVER")).toBe(input);
  });

  it("removes the three guest options on other job types and keeps the rest", () => {
    const out = withJobTypeExceptions(schema(), "GENERAL_CLEAN");
    const options = out.sections[1].fields[0].options as string[];
    expect(options).not.toContain("Excessive guest mess");
    expect(options).not.toContain("Guest belongings left behind");
    expect(options).not.toContain("Dirty sofa-bed linen");
    expect(options).toHaveLength(labels.length - 3);
    expect(out.sections[0]).toEqual(schema().sections[0]);
  });

  it("treats a missing job type as not short stay", () => {
    const options = withJobTypeExceptions(schema(), null).sections[1].fields[0].options as string[];
    expect(options).toHaveLength(labels.length - 3);
  });

  it("returns the schema untouched when it has no exception field", () => {
    const input = { sections: [{ id: "a", fields: [{ id: "x" }] }] };
    expect(withJobTypeExceptions(input, "DEEP_CLEAN")).toBe(input);
    expect(withJobTypeExceptions(null, "DEEP_CLEAN")).toBeNull();
  });
});

describe("coming-up guest columns", () => {
  const row = (guestOut: ComingUpRow["guestOut"], guestIn: ComingUpRow["guestIn"]): ComingUpRow => ({
    key: "k",
    dayKey: "2026-12-20",
    guestOut,
    guestIn,
    sameDay: false,
    job: null,
    missingJob: "no-job",
    cleaners: [],
    laundry: { kind: "none" } as ComingUpRow["laundry"],
  });

  it("hides the guest columns when no row has a guest", () => {
    expect(hasGuestRows([row(null, null), row(null, null)])).toBe(false);
    expect(hasGuestRows([])).toBe(false);
  });

  it("shows them when any row carries a calendar guest", () => {
    expect(hasGuestRows([row(null, null), row(null, { name: "Ana", time: "15:00" } as ComingUpRow["guestIn"])])).toBe(true);
  });
});

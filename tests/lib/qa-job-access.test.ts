// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {} }));

import {
  decideQaJobAccess,
  isQaOffice,
  redactQaJobForInspector,
  resolveQaJobAccess,
  withoutRate,
  type QaJobAccessRow,
} from "@/lib/qa/job-access";

const inspector = { id: "qa", role: "QA_INSPECTOR", heldRoles: ["QA_INSPECTOR"] };

describe("QA inspector job access: assigned jobs only (owner decision 2026-12-14)", () => {
  it("refuses a job with no QA assignment at all", () => {
    expect(decideQaJobAccess(inspector, [])).toMatchObject({ allowed: false, code: "QA_NOT_ASSIGNED" });
  });

  it("refuses the unowned OPEN row that auto-assignment creates on every submitted clean", () => {
    const rows: QaJobAccessRow[] = [{ assignedToId: null, pickedUpById: null, status: "OPEN" }];
    expect(decideQaJobAccess(inspector, rows)).toMatchObject({ allowed: false, code: "QA_NOT_ASSIGNED" });
  });

  it("admits an inspection assigned to them, picked up by them, or completed by them", () => {
    expect(decideQaJobAccess(inspector, [{ assignedToId: "qa", pickedUpById: null, status: "ASSIGNED" }])).toEqual({ allowed: true, basis: "OWN_ASSIGNMENT" });
    expect(decideQaJobAccess(inspector, [{ assignedToId: null, pickedUpById: "qa", status: "IN_PROGRESS" }])).toEqual({ allowed: true, basis: "OWN_ASSIGNMENT" });
    expect(decideQaJobAccess(inspector, [{ assignedToId: "qa", pickedUpById: "qa", status: "COMPLETED" }])).toEqual({ allowed: true, basis: "OWN_ASSIGNMENT" });
  });

  it("a cancelled assignment is no longer access", () => {
    expect(decideQaJobAccess(inspector, [{ assignedToId: "qa", pickedUpById: null, status: "CANCELLED" }])).toMatchObject({ allowed: false, code: "QA_NOT_ASSIGNED" });
  });

  it("the workspace refuses a live inspection another inspector owns, even with an older own row", () => {
    const rows: QaJobAccessRow[] = [
      { assignedToId: "qa", pickedUpById: "qa", status: "COMPLETED" },
      { assignedToId: "other", pickedUpById: null, status: "ASSIGNED" },
    ];
    expect(decideQaJobAccess(inspector, rows, { rejectForeignActive: true })).toMatchObject({ allowed: false, code: "QA_ASSIGNED_ELSEWHERE" });
    expect(decideQaJobAccess(inspector, rows)).toEqual({ allowed: true, basis: "OWN_ASSIGNMENT" });
  });

  it("ADMIN and OPS_MANAGER held (primary or extra) see the whole board; an impersonated inspector does not", () => {
    expect(isQaOffice({ id: "a", role: "ADMIN", heldRoles: ["ADMIN"] })).toBe(true);
    expect(isQaOffice({ id: "o", role: "QA_INSPECTOR", heldRoles: ["QA_INSPECTOR", "OPS_MANAGER"] })).toBe(true);
    // requireSession replaces heldRoles with the target's alone during "test as".
    expect(isQaOffice({ id: "qa", role: "QA_INSPECTOR", heldRoles: ["QA_INSPECTOR"] })).toBe(false);
    expect(decideQaJobAccess({ id: "a", role: "ADMIN", heldRoles: ["ADMIN"] }, [])).toEqual({ allowed: true, basis: "OFFICE" });
  });

  it("the loader reads the job's non-cancelled rows, and the office skips the read", async () => {
    const findMany = vi.fn(async () => [{ assignedToId: "qa", pickedUpById: null, status: "ASSIGNED" }]);
    const database = { qaAssignment: { findMany } } as never;
    expect(await resolveQaJobAccess(inspector, "job-1", {}, database)).toEqual({ allowed: true, basis: "OWN_ASSIGNMENT" });
    expect(findMany).toHaveBeenCalledWith({
      where: { jobId: "job-1", status: { not: "CANCELLED" } },
      select: { assignedToId: true, pickedUpById: true, status: true },
    });
    findMany.mockClear();
    expect(await resolveQaJobAccess({ id: "a", role: "ADMIN", heldRoles: ["ADMIN"] }, "job-1", {}, database)).toEqual({ allowed: true, basis: "OFFICE" });
    expect(findMany).not.toHaveBeenCalled();
  });
});

describe("what an assigned inspector may not read", () => {
  it("drops the client price, office notes, rework pay, assignment pay rates and cleaners' hourly rates", () => {
    const job = {
      id: "j",
      fixedPrice: 240,
      internalNotes: "{\"cleanerPayouts\":{\"c1\":80}}",
      reworkPayAmount: 60,
      property: { accessInfo: { lockbox: "1234" } },
      assignments: [{ payRate: 32, user: { id: "c1", name: "Cleaner", email: "c@x", hourlyRate: 32 } }],
    };
    const redacted = redactQaJobForInspector(job);
    expect(redacted).not.toHaveProperty("fixedPrice");
    expect(redacted).not.toHaveProperty("internalNotes");
    expect(redacted).not.toHaveProperty("reworkPayAmount");
    expect(redacted.assignments[0]).not.toHaveProperty("payRate");
    expect(redacted.assignments[0].user.hourlyRate).toBeNull();
    // Access details stay: the inspector has to get in.
    expect(redacted.property.accessInfo).toEqual({ lockbox: "1234" });
    expect(job.fixedPrice).toBe(240);
    expect(withoutRate({ id: "c1", hourlyRate: 40 })).toEqual({ id: "c1", hourlyRate: null });
  });
});

// @vitest-environment node
/**
 * Cleaning focus routes (pilot "Cleaning focus", 2026-11-30): the office
 * routes ask the live guard for ADMIN / OPS_MANAGER (the Quality settings pack
 * is enforced inside requireRole for this path), refuse writes while testing
 * as someone and record the role acted as; the cleaner route needs the live
 * CLEANER role and an assignment and refuses writes while impersonated; an
 * operations manager without the pack is refused by the path rule; a failed
 * read never holds a submit.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { Role } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  role: vi.fn(),
  opsAccess: vi.fn(),
  list: vi.fn(),
  create: vi.fn(),
  patch: vi.fn(),
  jobs: vi.fn(),
  assignment: vi.fn(),
  job: vi.fn(),
  view: vi.fn(),
  seen: vi.fn(),
  change: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({ requireRole: mocks.role }));
vi.mock("@/lib/rbac/ops-access", () => ({ getOpsAccess: mocks.opsAccess }));
vi.mock("@/lib/db", () => ({ db: { jobAssignment: { findFirst: mocks.assignment }, job: { findUnique: mocks.job } } }));
vi.mock("@/lib/cleaning-focus/service", () => {
  class FocusServiceError extends Error {
    constructor(public status: number, message: string, public code: string) {
      super(message);
    }
  }
  return { listFocusPeriods: mocks.list, createFocusPeriod: mocks.create, patchFocusPeriod: mocks.patch, listFocusJobs: mocks.jobs, FocusServiceError };
});
vi.mock("@/lib/cleaning-focus/job", () => {
  class FocusJobError extends Error {
    constructor(public status: number, message: string, public code: string) {
      super(message);
    }
  }
  return { cleanerFocusView: mocks.view, markFocusSeen: mocks.seen, changeFocusProof: mocks.change, FocusJobError };
});

import { GET as listRoute, POST as createRoute } from "@/app/api/admin/settings/cleaning-focus/route";
import { GET as jobsRoute, PATCH as patchRoute } from "@/app/api/admin/settings/cleaning-focus/[focusId]/route";
import { GET as cleanerGet, POST as cleanerPost } from "@/app/api/cleaner/jobs/[id]/cleaning-focus/route";
import { FocusServiceError } from "@/lib/cleaning-focus/service";
import { canUseOpsPath } from "@/lib/rbac/ops-catalog";
import { resolveOpsLevels, EMPTY_OPS_POLICY } from "@/lib/rbac/ops-policy";

function request(method: string, body?: unknown) {
  return new NextRequest("http://localhost/api/x", { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
const session = (role: Role, extra: Record<string, unknown> = {}) => ({ user: { id: `${role}-1`, role }, ...extra });
const valid = { title: "Inside wardrobes", instructions: "Vacuum the floor and shelves, wipe the rail.", startDate: "2026-12-01", endDate: "2026-12-14" };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.list.mockResolvedValue({ periods: [], properties: [], pilot: "OFF", todayKey: "2026-11-30", timeZone: "Australia/Sydney" });
  mocks.create.mockResolvedValue({ id: "f1", updatedAt: "2026-11-30T00:00:00.000Z" });
  mocks.patch.mockResolvedValue({ id: "f1", updatedAt: "2026-11-30T00:00:00.000Z" });
  mocks.view.mockResolvedValue({ status: "none" });
});

describe("office: /api/admin/settings/cleaning-focus", () => {
  it("asks the live guard for ADMIN or OPS_MANAGER and answers 401/403 from it", async () => {
    mocks.role.mockRejectedValueOnce(new Error("UNAUTHORIZED"));
    expect((await listRoute()).status).toBe(401);
    mocks.role.mockRejectedValueOnce(new Error("FORBIDDEN"));
    expect((await createRoute(request("POST", valid))).status).toBe(403);
    mocks.role.mockRejectedValueOnce(new Error("FORBIDDEN"));
    expect((await patchRoute(request("PATCH", { action: "end", expectedUpdatedAt: "2026-11-30T00:00:00.000Z" }), { params: { focusId: "f1" } })).status).toBe(403);
    for (const call of mocks.role.mock.calls) expect(call[0]).toEqual([Role.ADMIN, Role.OPS_MANAGER]);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.patch).not.toHaveBeenCalled();
  });

  it("refuses writes while testing as someone, before anything is saved", async () => {
    mocks.role.mockResolvedValue(session(Role.OPS_MANAGER, { impersonation: { actorId: "admin-1" } }));
    const created = await createRoute(request("POST", valid));
    expect(created.status).toBe(403);
    expect((await created.json()).code).toBe("IMPERSONATION_NOT_ALLOWED");
    expect((await patchRoute(request("PATCH", { action: "end", expectedUpdatedAt: "2026-11-30T00:00:00.000Z" }), { params: { focusId: "f1" } })).status).toBe(403);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.patch).not.toHaveBeenCalled();
  });

  it("records the actual actor and the role acted as; an overlap is a clear 409", async () => {
    mocks.role.mockResolvedValue(session(Role.OPS_MANAGER));
    expect((await createRoute(request("POST", valid))).status).toBe(201);
    expect(mocks.create).toHaveBeenCalledWith({ id: "OPS_MANAGER-1", role: Role.OPS_MANAGER }, valid);
    mocks.create.mockRejectedValueOnce(new FocusServiceError(409, "\"Ovens\" (1 Dec – 14 Dec 2026) already covers some of these days", "FOCUS_OVERLAP"));
    const clash = await createRoute(request("POST", valid));
    expect(clash.status).toBe(409);
    expect(await clash.json()).toMatchObject({ code: "FOCUS_OVERLAP" });
  });

  it("says whether the viewer may manage: ADMIN yes, ops manager only with Quality settings at manage, nobody while testing", async () => {
    mocks.role.mockResolvedValue(session(Role.ADMIN));
    expect((await (await listRoute()).json()).canManage).toBe(true);
    mocks.role.mockResolvedValue(session(Role.OPS_MANAGER));
    mocks.opsAccess.mockResolvedValue({ "quality-settings": "read" });
    expect((await (await listRoute()).json()).canManage).toBe(false);
    mocks.opsAccess.mockResolvedValue({ "quality-settings": "manage" });
    expect((await (await listRoute()).json()).canManage).toBe(true);
    mocks.role.mockResolvedValue(session(Role.ADMIN, { impersonation: { actorId: "admin-1" } }));
    expect((await (await listRoute()).json()).canManage).toBe(false);
  });

  it("lists a period's jobs through the same guard", async () => {
    mocks.role.mockResolvedValue(session(Role.ADMIN));
    mocks.jobs.mockResolvedValue({ focusId: "f1", jobs: [], capped: false });
    expect((await jobsRoute(request("GET"), { params: { focusId: "f1" } })).status).toBe(200);
    expect(mocks.jobs).toHaveBeenCalledWith("f1");
  });
});

describe("the path rule for operations managers (enforced inside requireRole)", () => {
  const levels = (level: "none" | "read" | "manage") => {
    const base = resolveOpsLevels({ ...EMPTY_OPS_POLICY }, "ops-1");
    return { ...base, "quality-settings": level };
  };
  it("needs Quality settings: none → refused, read → view only, manage → changes", () => {
    for (const path of ["/api/admin/settings/cleaning-focus", "/api/admin/settings/cleaning-focus/f1", "/admin/settings/cleaning-focus"]) {
      expect(canUseOpsPath(levels("none"), path, "GET"), path).toBe(false);
      expect(canUseOpsPath(levels("read"), path, "GET"), path).toBe(true);
    }
    expect(canUseOpsPath(levels("read"), "/api/admin/settings/cleaning-focus", "POST")).toBe(false);
    expect(canUseOpsPath(levels("read"), "/api/admin/settings/cleaning-focus/f1", "PATCH")).toBe(false);
    expect(canUseOpsPath(levels("manage"), "/api/admin/settings/cleaning-focus", "POST")).toBe(true);
    expect(canUseOpsPath(levels("manage"), "/api/admin/settings/cleaning-focus/f1", "PATCH")).toBe(true);
  });
});

describe("cleaner: /api/cleaner/jobs/[id]/cleaning-focus", () => {
  const job = { id: "job-1", status: "IN_PROGRESS", propertyId: "p1", scheduledDate: new Date("2026-12-02T00:00:00.000Z") };

  it("needs the live CLEANER role and an assignment", async () => {
    mocks.role.mockResolvedValue(session(Role.CLEANER));
    mocks.assignment.mockResolvedValue(null);
    expect((await cleanerGet(request("GET"), { params: { id: "job-1" } })).status).toBe(403);
    expect(mocks.role).toHaveBeenCalledWith([Role.CLEANER]);
    expect(mocks.view).not.toHaveBeenCalled();
  });

  it("answers the server's decision for this job and cleaner", async () => {
    mocks.role.mockResolvedValue(session(Role.CLEANER));
    mocks.assignment.mockResolvedValue({ id: "a1" });
    mocks.job.mockResolvedValue(job);
    const response = await cleanerGet(request("GET"), { params: { id: "job-1" } });
    expect(await response.json()).toEqual({ jobId: "job-1", status: "none" });
    expect(mocks.view).toHaveBeenCalledWith({ jobId: "job-1", userId: "CLEANER-1", propertyId: "p1", scheduledDate: job.scheduledDate });
  });

  it("refuses Got it and proof while an administrator is testing as the cleaner (reading stays allowed)", async () => {
    mocks.role.mockResolvedValue(session(Role.CLEANER, { impersonation: { actorId: "admin-1" } }));
    mocks.assignment.mockResolvedValue({ id: "a1" });
    mocks.job.mockResolvedValue(job);
    const seen = await cleanerPost(request("POST", { action: "seen", focusId: "f1" }), { params: { id: "job-1" } });
    expect(seen.status).toBe(403);
    expect((await seen.json()).code).toBe("IMPERSONATION_NOT_ALLOWED");
    expect((await cleanerPost(request("POST", { action: "notPossible", focusId: "f1", reason: "No wardrobes" }), { params: { id: "job-1" } })).status).toBe(403);
    expect(mocks.seen).not.toHaveBeenCalled();
    expect(mocks.change).not.toHaveBeenCalled();
    expect((await cleanerGet(request("GET"), { params: { id: "job-1" } })).status).toBe(200);
  });

  it("records Got it and passes proof changes through; a blank reason is refused", async () => {
    mocks.role.mockResolvedValue(session(Role.CLEANER));
    mocks.assignment.mockResolvedValue({ id: "a1" });
    mocks.job.mockResolvedValue(job);
    mocks.seen.mockResolvedValue({ seenAt: "2026-12-02T01:00:00.000Z" });
    expect((await cleanerPost(request("POST", { action: "seen", focusId: "f1" }), { params: { id: "job-1" } })).status).toBe(200);
    expect(mocks.seen).toHaveBeenCalledWith(expect.objectContaining({ jobId: "job-1", userId: "CLEANER-1" }), "f1");
    expect((await cleanerPost(request("POST", { action: "notPossible", focusId: "f1", reason: "  " }), { params: { id: "job-1" } })).status).toBe(400);
    await cleanerPost(request("POST", { action: "addPhotos", focusId: "f1", keys: ["jobs/job-1/cleaning-focus/CLEANER-1/a.jpg"] }), { params: { id: "job-1" } });
    expect(mocks.change).toHaveBeenCalledWith(expect.objectContaining({ jobId: "job-1" }), "f1", "IN_PROGRESS", { action: "addPhotos", keys: ["jobs/job-1/cleaning-focus/CLEANER-1/a.jpg"] });
  });
});

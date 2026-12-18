// @vitest-environment node
/**
 * One cleaner's job form permissions from their profile (2026-12-18): the
 * change edits only that cleaner's entry inside the settings lock, refuses
 * non-cleaners, and is audited; the route lets ADMIN change and OPS_MANAGER read.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  settings: { selectAllAllowedCleanerIds: ["a"], clockOutWithoutFormAllowedCleanerIds: [] as string[], noPhotoExemptCleanerIds: ["c1", "b"] } as Record<string, string[]>,
  user: { id: "c1", role: "CLEANER" } as { id: string; role: string } | null,
  audit: [] as unknown[],
  role: "ADMIN" as string,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({
  db: {
    user: { findUnique: vi.fn(async () => state.user) },
    auditLog: { create: vi.fn(async (args: unknown) => { state.audit.push(args); return {}; }) },
  },
}));
vi.mock("@/lib/settings", () => ({
  getAppSettings: vi.fn(async () => ({ ...state.settings })),
  saveAppSettings: vi.fn(async (input: unknown) => {
    // Applied to the settings as they are at write time, as the real lock does.
    const change = typeof input === "function" ? (input as (current: unknown) => Record<string, string[]>)({ ...state.settings }) : (input as Record<string, string[]>);
    state.settings = { ...state.settings, ...change };
    return { ...state.settings };
  }),
}));
vi.mock("@/lib/auth/session", () => ({
  requireRole: vi.fn(async (roles: string[]) => {
    if (!roles.includes(state.role)) throw new Error("FORBIDDEN");
    return { user: { id: "actor", role: state.role } };
  }),
}));
vi.mock("@/lib/accounts/viewer", () => ({ resolveAccountsViewer: vi.fn(async (user: { role: string }) => ({ isAdmin: user.role === "ADMIN" })) }));

import { setCleanerJobPermission, readCleanerJobPermissions } from "@/lib/accounts/cleaner-job-permissions";
import { cleanerJobPermissionState, withCleaner } from "@/lib/accounts/cleaner-job-permission-types";
import { GET, PATCH } from "@/app/api/admin/accounts/users/[id]/job-permissions/route";

function request(body?: unknown) {
  return new Request("http://local/api", { method: body ? "PATCH" : "GET", headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined }) as never;
}

beforeEach(() => {
  state.settings = { selectAllAllowedCleanerIds: ["a"], clockOutWithoutFormAllowedCleanerIds: [], noPhotoExemptCleanerIds: ["c1", "b"] };
  state.user = { id: "c1", role: "CLEANER" };
  state.audit = [];
  state.role = "ADMIN";
});

describe("list helpers", () => {
  it("adds or removes one cleaner and keeps the others in order", () => {
    expect(withCleaner(["a", "b"], "c", true)).toEqual(["a", "b", "c"]);
    expect(withCleaner(["a", "c", "b"], "c", false)).toEqual(["a", "b"]);
    expect(withCleaner(["a", "c"], "c", true)).toEqual(["a", "c"]);
  });

  it("reads one cleaner's state", () => {
    expect(cleanerJobPermissionState(state.settings as never, "c1")).toEqual({ selectAllAllowedCleanerIds: false, clockOutWithoutFormAllowedCleanerIds: false, noPhotoExemptCleanerIds: true });
  });
});

describe("changing one cleaner's permission", () => {
  it("edits only this cleaner's entry, against the list as it is at write time", async () => {
    const pending = setCleanerJobPermission({ userId: "c1", permission: "selectAllAllowedCleanerIds", allowed: true, actorUserId: "actor", ipAddress: null });
    // Someone else adds a cleaner before the write.
    state.settings.selectAllAllowedCleanerIds = ["a", "z"];
    const result = await pending;
    expect(state.settings.selectAllAllowedCleanerIds).toEqual(["a", "z", "c1"]);
    expect(result.selectAllAllowedCleanerIds).toBe(true);
    expect(state.settings.noPhotoExemptCleanerIds).toEqual(["c1", "b"]);
    expect(state.audit).toHaveLength(1);
  });

  it("refuses an account that is not a cleaner, and a missing one", async () => {
    state.user = { id: "c1", role: "OPS_MANAGER" };
    await expect(readCleanerJobPermissions("c1")).rejects.toMatchObject({ status: 409 });
    state.user = null;
    await expect(setCleanerJobPermission({ userId: "c1", permission: "noPhotoExemptCleanerIds", allowed: false, actorUserId: "actor", ipAddress: null })).rejects.toMatchObject({ status: 404 });
  });
});

describe("the route", () => {
  it("lets an operations manager read but not change", async () => {
    state.role = "OPS_MANAGER";
    const read = await GET(request(), { params: { id: "c1" } });
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({ canEdit: false, permissions: { noPhotoExemptCleanerIds: true } });
    const write = await PATCH(request({ permission: "noPhotoExemptCleanerIds", allowed: false }), { params: { id: "c1" } });
    expect(write.status).toBe(403);
    expect(state.settings.noPhotoExemptCleanerIds).toEqual(["c1", "b"]);
  });

  it("lets an administrator switch a permission off", async () => {
    const write = await PATCH(request({ permission: "noPhotoExemptCleanerIds", allowed: false }), { params: { id: "c1" } });
    expect(write.status).toBe(200);
    expect(await write.json()).toMatchObject({ canEdit: true, permissions: { noPhotoExemptCleanerIds: false } });
    expect(state.settings.noPhotoExemptCleanerIds).toEqual(["b"]);
  });

  it("refuses an unknown permission", async () => {
    const write = await PATCH(request({ permission: "everything", allowed: true }), { params: { id: "c1" } });
    expect(write.status).toBe(400);
  });
});

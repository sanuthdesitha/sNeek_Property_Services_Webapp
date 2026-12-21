// @vitest-environment node
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  role: "ADMIN",
  held: ["ADMIN"] as string[],
  impersonation: undefined as unknown,
  mode: "ON",
  pilotOn: true,
  levels: null as null | { laundry: string },
  applyCatalog: vi.fn(),
  applyProperty: vi.fn(),
  recordReport: vi.fn(),
  recordCount: vi.fn(),
  loadRun: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({
  requireRole: async (roles: string[]) => {
    const allowed = m.held.find((role) => roles.includes(role));
    if (!allowed) throw new Error("FORBIDDEN");
    return { user: { id: "actor", role: roles.includes(m.role) ? m.role : allowed }, impersonation: m.impersonation };
  },
}));
vi.mock("@/lib/rbac/ops-access", () => ({ getOpsAccess: async (user: { role: string }) => (user.role === "OPS_MANAGER" ? m.levels : null) }));
vi.mock("@/lib/pilots/state", () => ({
  loadPilotState: async () => ({ readable: true, pilots: { "linen-tracking": { mode: m.mode } } }),
  isPilotOn: async () => m.pilotOn,
}));
vi.mock("@/lib/laundry/reminders", () => ({ sydneyTodayUtcKey: () => new Date("2026-12-20T00:00:00Z") }));
vi.mock("@/lib/linen/catalog", async () => {
  const { z } = await import("zod");
  class LinenError extends Error {
    constructor(public status: number, message: string) {
      super(message);
    }
  }
  return { LinenError, catalogAction: z.object({ action: z.literal("saveDefaults") }).passthrough(), applyCatalogAction: m.applyCatalog, loadLinenCatalog: async () => ({ kits: [] }) };
});
vi.mock("@/lib/linen/property", async () => {
  const { z } = await import("zod");
  return {
    OVERVIEW_PERIODS: [30, 90, 365],
    propertyAction: z.object({ action: z.literal("setMethod") }).passthrough(),
    applyPropertyAction: m.applyProperty,
    loadPropertyLinen: async () => ({ beds: [] }),
    loadLinenOverview: async (days: number) => ({ days }),
  };
});
vi.mock("@/lib/linen/run", async () => {
  const { z } = await import("zod");
  return {
    linenReportInput: z.object({ jobId: z.string() }),
    pieceCountInput: z.object({ taskId: z.string() }),
    loadRunLinen: m.loadRun,
    recordLinenReport: m.recordReport,
    recordPieceCount: m.recordCount,
  };
});

import * as settings from "@/app/api/admin/linen/settings/route";
import * as property from "@/app/api/admin/linen/properties/[id]/route";
import * as overview from "@/app/api/admin/linen/overview/route";
import * as run from "@/app/api/linen/run/route";
import { LinenError } from "@/lib/linen/catalog";

const post = (url: string, body: unknown) => new NextRequest(`http://localhost${url}`, { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
const get = (url: string) => new NextRequest(`http://localhost${url}`);
const context = { params: { id: "p1" } };

beforeEach(() => {
  m.role = "ADMIN";
  m.held = ["ADMIN"];
  m.impersonation = undefined;
  m.mode = "ON";
  m.pilotOn = true;
  m.levels = null;
  for (const mock of [m.applyCatalog, m.applyProperty, m.recordReport, m.recordCount, m.loadRun]) mock.mockReset();
});

describe("linen settings route", () => {
  it("lets an operations manager read but not change settings", async () => {
    m.role = "OPS_MANAGER";
    m.held = ["OPS_MANAGER"];
    const read = await settings.GET();
    expect(read.status).toBe(200);
    expect((await read.json()).canEdit).toBe(false);
    const write = await settings.POST(post("/api/admin/linen/settings", { action: "saveDefaults" }));
    expect(write.status).toBe(403);
    expect(m.applyCatalog).not.toHaveBeenCalled();
  });

  it("refuses a change while testing as another person or while the pilot is off", async () => {
    m.impersonation = { actorId: "admin" };
    expect((await settings.POST(post("/api/admin/linen/settings", { action: "saveDefaults" }))).status).toBe(403);
    m.impersonation = undefined;
    m.mode = "OFF";
    expect((await settings.POST(post("/api/admin/linen/settings", { action: "saveDefaults" }))).status).toBe(409);
    expect((await (await settings.GET()).json())).toMatchObject({ pilotOn: false, canEdit: false });
    expect(m.applyCatalog).not.toHaveBeenCalled();
  });

  it("saves for an administrator and answers a bad body with 400", async () => {
    expect((await settings.POST(post("/api/admin/linen/settings", { action: "saveDefaults" }))).status).toBe(200);
    expect(m.applyCatalog).toHaveBeenCalledWith("actor", expect.objectContaining({ action: "saveDefaults" }));
    expect((await settings.POST(post("/api/admin/linen/settings", { action: "nope" }))).status).toBe(400);
  });
});

describe("property linen route", () => {
  it("shows nothing and refuses writes while the pilot is off for the property", async () => {
    m.pilotOn = false;
    expect(await (await property.GET(get("/api/admin/linen/properties/p1"), context)).json()).toEqual({ pilotOn: false });
    expect((await property.POST(post("/api/admin/linen/properties/p1", { action: "setMethod" }), context)).status).toBe(409);
    expect(m.applyProperty).not.toHaveBeenCalled();
  });

  it("refuses field roles and writes while testing as another person", async () => {
    m.impersonation = { actorId: "admin" };
    expect((await property.POST(post("/api/admin/linen/properties/p1", { action: "setMethod" }), context)).status).toBe(403);
    m.impersonation = undefined;
    m.role = "CLEANER";
    m.held = ["CLEANER"];
    expect((await property.GET(get("/api/admin/linen/properties/p1"), context)).status).toBe(403);
    expect((await overview.GET(get("/api/admin/linen/overview"))).status).toBe(403);
  });

  it("follows an operations manager's Laundry level: none sees nothing, view reads, manage changes", async () => {
    m.role = "OPS_MANAGER";
    m.held = ["OPS_MANAGER"];
    m.levels = { laundry: "none" };
    expect((await property.GET(get("/api/admin/linen/properties/p1"), context)).status).toBe(403);
    expect((await overview.GET(get("/api/admin/linen/overview"))).status).toBe(403);
    expect((await settings.GET()).status).toBe(403);
    m.levels = { laundry: "read" };
    expect(await (await property.GET(get("/api/admin/linen/properties/p1"), context)).json()).toMatchObject({ pilotOn: true, canEdit: false });
    expect(await (await overview.GET(get("/api/admin/linen/overview"))).json()).toMatchObject({ pilotOn: true, canChange: false });
    const refused = await property.POST(post("/api/admin/linen/properties/p1", { action: "setMethod" }), context);
    expect(refused.status).toBe(403);
    expect((await refused.json()).error).toContain("view linen but not change");
    expect(m.applyProperty).not.toHaveBeenCalled();
    m.levels = { laundry: "manage" };
    expect(await (await property.GET(get("/api/admin/linen/properties/p1"), context)).json()).toMatchObject({ canEdit: true });
    expect((await property.POST(post("/api/admin/linen/properties/p1", { action: "setMethod" }), context)).status).toBe(200);
    expect(m.applyProperty).toHaveBeenCalledTimes(1);
  });

  it("passes the service's own refusal through with its words", async () => {
    m.applyProperty.mockRejectedValue(new LinenError(409, "That report was already answered. Reload to see it."));
    const response = await property.POST(post("/api/admin/linen/properties/p1", { action: "setMethod" }), context);
    expect(response.status).toBe(409);
    expect((await response.json()).error).toContain("already answered");
  });
});

describe("linen overview route", () => {
  it("falls back to 90 days for a period it does not offer", async () => {
    expect((await (await overview.GET(get("/api/admin/linen/overview?days=7"))).json()).overview.days).toBe(90);
    expect((await (await overview.GET(get("/api/admin/linen/overview?days=365"))).json()).overview.days).toBe(365);
    m.mode = "OFF";
    expect(await (await overview.GET(get("/api/admin/linen/overview"))).json()).toEqual({ pilotOn: false });
  });
});

describe("linen run route", () => {
  it("treats a job with no laundry run like the pilot being off", async () => {
    m.loadRun.mockRejectedValue(new LinenError(404, "This job has no laundry run."));
    const response = await run.GET(get("/api/linen/run?jobId=j1"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ pilotOn: false });
    expect((await run.GET(get("/api/linen/run"))).status).toBe(400);
  });

  it("keeps a scope refusal as a refusal", async () => {
    m.loadRun.mockRejectedValue(new LinenError(403, "This job is not assigned to you."));
    expect((await run.GET(get("/api/linen/run?jobId=j1"))).status).toBe(403);
  });

  it("sends each action to its service with the acting role and refuses while testing as another person", async () => {
    m.role = "CLEANER";
    m.held = ["CLEANER"];
    m.recordReport.mockResolvedValue({ id: "r1" });
    m.recordCount.mockResolvedValue({ id: "c1" });
    await run.POST(post("/api/linen/run", { action: "report", jobId: "j1" }));
    expect(m.recordReport).toHaveBeenCalledWith({ id: "actor", role: "CLEANER" }, { jobId: "j1" });
    await run.POST(post("/api/linen/run", { action: "pieceCount", taskId: "t1" }));
    expect(m.recordCount).toHaveBeenCalledWith({ id: "actor", role: "CLEANER" }, { taskId: "t1" });
    m.impersonation = { actorId: "admin" };
    expect((await run.POST(post("/api/linen/run", { action: "report", jobId: "j1" }))).status).toBe(403);
    expect(m.recordReport).toHaveBeenCalledTimes(1);
  });
});

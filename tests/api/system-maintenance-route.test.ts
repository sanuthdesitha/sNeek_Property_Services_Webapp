// @vitest-environment node
/** Settings › System › Maintenance mode route: ADMIN only, live role, no change while testing as someone, input checked. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { Role } from "@prisma/client";

const m = vi.hoisted(() => ({ role: vi.fn(), load: vi.fn(), set: vi.fn(), history: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ requireRole: m.role }));
vi.mock("@/lib/maintenance/system-maintenance", async () => {
  const { z } = await import("zod");
  class SystemMaintenanceError extends Error {
    constructor(readonly status: number, message: string, readonly code: string) {
      super(message);
    }
  }
  return {
    SystemMaintenanceError,
    loadSystemMaintenance: m.load,
    maintenanceHistory: m.history,
    setSystemMaintenance: m.set,
    systemMaintenanceInput: z.object({ enabled: z.boolean(), message: z.string().trim().min(10).max(300) }),
  };
});

import { GET, PUT } from "@/app/api/admin/system-maintenance/route";
import { SystemMaintenanceError } from "@/lib/maintenance/system-maintenance";

const put = (body: unknown) => PUT(new NextRequest("http://localhost/api/admin/system-maintenance", { method: "PUT", body: JSON.stringify(body) }));
const VIEW = { enabled: false, message: "Back soon, thank you.", pilotOn: true, enforcing: false };

beforeEach(() => {
  vi.resetAllMocks();
  m.load.mockResolvedValue(VIEW);
  m.history.mockResolvedValue([]);
  m.set.mockResolvedValue({ ...VIEW, enabled: true, enforcing: true });
});

describe("system maintenance route", () => {
  it("asks for the ADMIN role on every call and answers 401/403 from the live guard", async () => {
    m.role.mockRejectedValueOnce(new Error("UNAUTHORIZED"));
    expect((await GET()).status).toBe(401);
    m.role.mockRejectedValueOnce(new Error("FORBIDDEN"));
    expect((await put({ enabled: true, message: "Back soon, thank you." })).status).toBe(403);
    expect(m.role).toHaveBeenCalledWith([Role.ADMIN]);
    expect(m.set).not.toHaveBeenCalled();
  });

  it("returns the state and history without caching", async () => {
    m.role.mockResolvedValue({ user: { id: "admin", role: Role.ADMIN } });
    const response = await GET();
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ state: VIEW, history: [] });
  });

  it("refuses an administrator testing as someone else", async () => {
    m.role.mockResolvedValue({ user: { id: "admin", role: Role.ADMIN }, impersonation: { actorId: "admin" } });
    const response = await put({ enabled: true, message: "Back soon, thank you." });
    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe("IMPERSONATION_NOT_ALLOWED");
    expect(m.set).not.toHaveBeenCalled();
  });

  it("checks the message and saves as the administrator", async () => {
    m.role.mockResolvedValue({ user: { id: "admin", role: Role.ADMIN } });
    expect((await put({ enabled: true, message: "short" })).status).toBe(400);
    expect((await put({ enabled: "yes", message: "Back soon, thank you." })).status).toBe(400);
    const response = await put({ enabled: true, message: "  Back soon, thank you.  " });
    expect(response.status).toBe(200);
    expect(m.set).toHaveBeenCalledWith({ id: "admin", role: Role.ADMIN }, { enabled: true, message: "Back soon, thank you." });
    expect((await response.json()).state.enforcing).toBe(true);
  });

  it("passes on the pilot-off refusal", async () => {
    m.role.mockResolvedValue({ user: { id: "admin", role: Role.ADMIN } });
    m.set.mockRejectedValue(new SystemMaintenanceError(409, "Turn on the pilot first.", "PILOT_OFF"));
    const response = await put({ enabled: true, message: "Back soon, thank you." });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "Turn on the pilot first.", code: "PILOT_OFF" });
  });
});

// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  role: vi.fn(),
  pilot: vi.fn(),
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  setActive: vi.fn(),
  load: vi.fn(),
  save: vi.fn(),
  choices: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({ requireRole: m.role }));
vi.mock("@/lib/pilots/state", () => ({ isPilotOn: m.pilot }));
vi.mock("@/lib/inventory/cupboard-service", async () => {
  class CupboardError extends Error {
    constructor(public status: number, message: string, public code: string) {
      super(message);
    }
  }
  return {
    CupboardError,
    listCupboardTypes: m.list,
    createCupboardType: m.create,
    updateCupboardType: m.update,
    setCupboardTypeActive: m.setActive,
    loadPropertyCupboard: m.load,
    savePropertyCupboard: m.save,
    cupboardTypeChoices: m.choices,
  };
});

import { GET as typesGET, POST as typesPOST } from "@/app/api/admin/cupboard-types/route";
import { PATCH as typePATCH } from "@/app/api/admin/cupboard-types/[id]/route";
import { GET as propertyGET, PUT as propertyPUT } from "@/app/api/admin/properties/[id]/cupboard/route";
import { CupboardError } from "@/lib/inventory/cupboard-service";

const OPS = { user: { id: "ops", role: "OPS_MANAGER" } };
const TYPE = { name: "KLEPPSTAD", widthCm: 79, depthCm: 55, heightCm: 176, levels: [{ name: "Top", heightCm: 44 }] };
const json = (method: string, body: unknown) => new Request("http://localhost", { method, body: JSON.stringify(body) }) as never;

beforeEach(() => {
  vi.resetAllMocks();
  m.role.mockResolvedValue(OPS);
  m.pilot.mockResolvedValue(true);
  m.list.mockResolvedValue([]);
  m.choices.mockResolvedValue([]);
});

describe("cupboard type routes", () => {
  it("only office roles read; a refused role gets 403 and nothing is read", async () => {
    m.role.mockRejectedValue(new Error("FORBIDDEN"));
    const res = await typesGET();
    expect(res.status).toBe(403);
    expect(m.list).not.toHaveBeenCalled();
    expect(m.role).toHaveBeenCalledWith(["ADMIN", "OPS_MANAGER"]);
  });

  it("reports whether the pilot is on for the reader, privately", async () => {
    m.pilot.mockResolvedValue(false);
    const res = await typesGET();
    expect(await res.json()).toEqual({ types: [], pilotOn: false });
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(m.pilot).toHaveBeenCalledWith("cupboard-view", { userId: "ops" });
  });

  it("refuses to create while the pilot is off (409 PILOT_OFF)", async () => {
    m.pilot.mockResolvedValue(false);
    const res = await typesPOST(json("POST", TYPE));
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("PILOT_OFF");
    expect(m.create).not.toHaveBeenCalled();
  });

  it("creates with the live actor and refuses bad input with 400", async () => {
    m.create.mockResolvedValue({ id: "t1" });
    const ok = await typesPOST(json("POST", TYPE));
    expect(ok.status).toBe(201);
    expect(m.create).toHaveBeenCalledWith({ id: "ops", role: "OPS_MANAGER" }, expect.objectContaining({ name: "KLEPPSTAD" }));
    const bad = await typesPOST(json("POST", { ...TYPE, levels: [] }));
    expect(bad.status).toBe(400);
  });

  it("archives with { isActive } and edits with the time it was read; a stale edit is 409", async () => {
    m.setActive.mockResolvedValue({ id: "t1" });
    await typePATCH(json("PATCH", { isActive: false }), { params: { id: "t1" } });
    expect(m.setActive).toHaveBeenCalledWith({ id: "ops", role: "OPS_MANAGER" }, "t1", false);
    m.update.mockRejectedValue(new CupboardError(409, "Someone else changed it.", "STALE"));
    const res = await typePATCH(json("PATCH", { expectedUpdatedAt: "2026-12-20T00:00:00.000Z", type: TYPE }), { params: { id: "t1" } });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("STALE");
  });
});

describe("property cupboard route", () => {
  it("answers pilotOn:false and reads nothing while the pilot is off for this person and property", async () => {
    m.pilot.mockResolvedValue(false);
    const res = await propertyGET(json("GET", undefined) as never, { params: { id: "p1" } });
    expect(await res.json()).toEqual({ pilotOn: false });
    expect(m.pilot).toHaveBeenCalledWith("cupboard-view", { userId: "ops", propertyId: "p1" });
    expect(m.load).not.toHaveBeenCalled();
  });

  it("404s for a missing property", async () => {
    m.load.mockResolvedValue(null);
    const res = await propertyGET(new Request("http://localhost") as never, { params: { id: "p1" } });
    expect(res.status).toBe(404);
  });

  it("refuses to save while the pilot is off and saves through the service when on", async () => {
    m.pilot.mockResolvedValueOnce(false);
    const off = await propertyPUT(json("PUT", { cupboardTypeId: "t1", placements: [] }), { params: { id: "p1" } });
    expect(off.status).toBe(409);
    expect(m.save).not.toHaveBeenCalled();
    m.save.mockResolvedValue({ propertyId: "p1", cupboardTypeId: "t1", rows: [], view: null });
    const on = await propertyPUT(json("PUT", { cupboardTypeId: "t1", placements: [] }), { params: { id: "p1" } });
    expect(on.status).toBe(200);
    expect(m.save).toHaveBeenCalledWith({ id: "ops", role: "OPS_MANAGER" }, "p1", { cupboardTypeId: "t1", placements: [] });
    expect(m.choices).toHaveBeenCalledWith("t1");
  });
});

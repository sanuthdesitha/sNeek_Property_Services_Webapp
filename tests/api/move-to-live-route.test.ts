import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// Property › Checklist › Compare with standard route (step 5): ADMIN/OPS only,
// validated choices, service refusals passed through with their code.

const m = vi.hoisted(() => ({
  role: "ok" as "ok" | "forbidden" | "anon",
  roles: [] as unknown[],
  move: vi.fn(),
  undo: vi.fn(),
  load: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({
  requireRole: vi.fn(async (roles: unknown) => {
    m.roles.push(roles);
    if (m.role === "anon") throw new Error("UNAUTHORIZED");
    if (m.role === "forbidden") throw new Error("FORBIDDEN");
    return { user: { id: "ops-1", role: "OPS_MANAGER" } };
  }),
}));
vi.mock("@/lib/checklists/live-build-service", () => {
  class ChecklistExtrasConflict extends Error { constructor() { super("This property's checklist was changed by someone else."); } }
  return { ChecklistExtrasConflict };
});
vi.mock("@/lib/checklists/move-to-live-service", () => {
  class MoveToLiveError extends Error { constructor(message: string, readonly status: number, readonly code: string) { super(message); } }
  return { MoveToLiveError, loadMoveToLiveView: m.load, moveToLive: m.move, undoMoveToLive: m.undo };
});

import { GET, POST } from "@/app/api/admin/properties/[id]/checklist/move/route";
import { MoveToLiveError } from "@/lib/checklists/move-to-live-service";
import { ChecklistExtrasConflict } from "@/lib/checklists/live-build-service";

const params = { params: { id: "prop-1" } };
const url = "http://localhost/api/admin/properties/prop-1/checklist/move";
function post(body: unknown) {
  return new NextRequest(url, { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
}
const switchBody = { action: "switch", jobType: "GENERAL_CLEAN", ownTemplateId: "tpl-own", revision: 2, keep: ["own.kettle"], notDoneHere: [] };

beforeEach(() => {
  m.role = "ok";
  m.roles = [];
  m.move.mockReset();
  m.undo.mockReset();
  m.load.mockReset();
});

describe("GET compare", () => {
  it("returns the view for ADMIN or OPS_MANAGER only", async () => {
    m.load.mockResolvedValue({ propertyId: "prop-1", jobType: "GENERAL_CLEAN" });
    const res = await GET(new NextRequest(`${url}?jobType=GENERAL_CLEAN`), params);
    expect(res.status).toBe(200);
    expect(m.load).toHaveBeenCalledWith("prop-1", "GENERAL_CLEAN");
    expect(m.roles[0]).toEqual(["ADMIN", "OPS_MANAGER"]);
  });

  it("refuses other roles and signed-out callers before reading", async () => {
    m.role = "forbidden";
    expect((await GET(new NextRequest(`${url}?jobType=GENERAL_CLEAN`), params)).status).toBe(403);
    m.role = "anon";
    expect((await GET(new NextRequest(`${url}?jobType=GENERAL_CLEAN`), params)).status).toBe(401);
    expect(m.load).not.toHaveBeenCalled();
  });

  it("passes a service refusal through with its code", async () => {
    m.load.mockRejectedValue(new MoveToLiveError("already standard", 409, "NOT_OWN_COPY"));
    const res = await GET(new NextRequest(`${url}?jobType=GENERAL_CLEAN`), params);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "already standard", code: "NOT_OWN_COPY" });
  });
});

describe("POST switch and undo", () => {
  it("switches with the reviewed choices and the actor", async () => {
    m.move.mockResolvedValue({ jobType: "GENERAL_CLEAN", ownTemplateId: "tpl-own", keptTasks: 1, notDoneHere: 0, ownCopyArchived: true });
    const res = await POST(post(switchBody), params);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, keptTasks: 1, ownCopyArchived: true });
    expect(m.move).toHaveBeenCalledWith("prop-1", expect.objectContaining({ jobType: "GENERAL_CLEAN", ownTemplateId: "tpl-own", revision: 2, keep: ["own.kettle"] }), "ops-1");
  });

  it("undoes", async () => {
    const res = await POST(post({ action: "undo", jobType: "GENERAL_CLEAN", ownTemplateId: "tpl-own" }), params);
    expect(await res.json()).toEqual({ ok: true, undone: true });
    expect(m.undo).toHaveBeenCalledWith("prop-1", "GENERAL_CLEAN", "tpl-own", "ops-1");
  });

  it("rejects malformed input without calling the service", async () => {
    for (const body of [null, { action: "delete" }, { ...switchBody, revision: -1 }, { ...switchBody, keep: "own.kettle" }]) {
      expect((await POST(post(body), params)).status).toBe(400);
    }
    expect(m.move).not.toHaveBeenCalled();
  });

  it("maps stale, started-job and extras conflicts to 409 with a code", async () => {
    m.move.mockRejectedValueOnce(new MoveToLiveError("wait", 409, "JOB_STARTED"));
    let res = await POST(post(switchBody), params);
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("JOB_STARTED");
    m.move.mockRejectedValueOnce(new ChecklistExtrasConflict());
    res = await POST(post(switchBody), params);
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("STALE");
  });

  it("hides unexpected errors", async () => {
    m.move.mockRejectedValueOnce(new Error("connection reset by 10.0.0.4"));
    const res = await POST(post(switchBody), params);
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe("The checklist was not switched.");
  });

  it("refuses other roles before parsing", async () => {
    m.role = "forbidden";
    expect((await POST(post(switchBody), params)).status).toBe(403);
    expect(m.move).not.toHaveBeenCalled();
  });
});

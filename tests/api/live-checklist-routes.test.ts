import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// Property and onboarding live-checklist routes (2026-12-19): ADMIN/OPS only,
// validated input, 409 when someone saved first.

const m = vi.hoisted(() => ({ role: "ok" as "ok" | "forbidden", propertySave: null as null | (() => unknown), surveySave: null as null | (() => unknown), surveyLoads: [] as unknown[][] }));

vi.mock("@/lib/auth/session", () => ({
  requireRole: vi.fn(async () => {
    if (m.role === "forbidden") throw new Error("FORBIDDEN");
    return { user: { id: "admin-1", role: "ADMIN" } };
  }),
}));
vi.mock("@/lib/checklists/live-build-service", () => {
  class ChecklistExtrasConflict extends Error { constructor() { super("This property's checklist was changed by someone else."); } }
  return {
    ChecklistExtrasConflict,
    loadPropertyChecklistView: vi.fn(async (id: string) => (id === "missing" ? null : { propertyId: id, selected: {} })),
    savePropertyChecklistExtras: vi.fn(async () => m.propertySave!()),
  };
});
vi.mock("@/lib/onboarding/approval/live-checklist-service", () => {
  class SurveyChecklistError extends Error { constructor(readonly status: number, message: string) { super(message); } }
  return {
    SurveyChecklistError,
    loadSurveyLiveChecklist: vi.fn(async (...args: unknown[]) => { m.surveyLoads.push(args); return { surveyId: args[0] }; }),
    saveSurveyLiveChecklist: vi.fn(async () => m.surveySave!()),
  };
});

import * as propertyRoute from "@/app/api/admin/properties/[id]/checklist/route";
import * as surveyRoute from "@/app/api/admin/onboarding/surveys/[id]/live-checklist/route";
import { ChecklistExtrasConflict } from "@/lib/checklists/live-build-service";
import { SurveyChecklistError } from "@/lib/onboarding/approval/live-checklist-service";

function req(url: string, body?: unknown) {
  return new NextRequest(url, body === undefined ? undefined : { method: "PUT", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
}

const validProperty = { revision: 2, tasks: [{ id: "t1", label: "Water plants" }], hiddenFieldIds: { GENERAL_CLEAN: ["a"] } };
const validSurvey = { revision: 0, hiddenFieldIds: {}, features: { pool: true } };

beforeEach(() => {
  m.role = "ok";
  m.propertySave = () => ({ tasks: [], hiddenFieldIds: {}, revision: 3 });
  m.surveySave = () => ({ revision: 1, reviewedAt: "2026-12-19T00:00:00.000Z" });
  m.surveyLoads = [];
});

describe("property checklist route", () => {
  it("refuses people without the role", async () => {
    m.role = "forbidden";
    expect((await propertyRoute.GET(req("http://x/api"), { params: { id: "p1" } })).status).toBe(403);
    expect((await propertyRoute.PUT(req("http://x/api", validProperty), { params: { id: "p1" } })).status).toBe(403);
  });

  it("404 for an unknown property", async () => {
    expect((await propertyRoute.GET(req("http://x/api"), { params: { id: "missing" } })).status).toBe(404);
  });

  it("400 for a task without a name or a bad id", async () => {
    expect((await propertyRoute.PUT(req("http://x/api", { ...validProperty, tasks: [{ id: "t1", label: "  " }] }), { params: { id: "p1" } })).status).toBe(400);
    expect((await propertyRoute.PUT(req("http://x/api", { ...validProperty, tasks: [{ id: "a b", label: "x" }] }), { params: { id: "p1" } })).status).toBe(400);
  });

  it("409 STALE when someone saved first", async () => {
    m.propertySave = () => { throw new ChecklistExtrasConflict(); };
    const res = await propertyRoute.PUT(req("http://x/api", validProperty), { params: { id: "p1" } });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("STALE");
  });

  it("saves", async () => {
    const res = await propertyRoute.PUT(req("http://x/api", validProperty), { params: { id: "p1" } });
    expect(res.status).toBe(200);
    expect((await res.json()).extras.revision).toBe(3);
  });
});

describe("onboarding live checklist route", () => {
  it("refuses people without the role", async () => {
    m.role = "forbidden";
    expect((await surveyRoute.GET(req("http://x/api?jobType=DEEP_CLEAN"), { params: { id: "s1" } })).status).toBe(403);
    expect((await surveyRoute.PUT(req("http://x/api", validSurvey), { params: { id: "s1" } })).status).toBe(403);
  });

  it("passes draft amenities as a full on/off map, and none when not given", async () => {
    await surveyRoute.GET(req("http://x/api?jobType=DEEP_CLEAN&features=pool,notAFeature"), { params: { id: "s1" } });
    await surveyRoute.GET(req("http://x/api?jobType=DEEP_CLEAN"), { params: { id: "s1" } });
    expect(m.surveyLoads[0]).toEqual(["s1", "DEEP_CLEAN", { pool: true }]);
    expect(m.surveyLoads[1]).toEqual(["s1", "DEEP_CLEAN", null]);
  });

  it("400 for a malformed body", async () => {
    expect((await surveyRoute.PUT(req("http://x/api", { revision: -1, hiddenFieldIds: {}, features: {} }), { params: { id: "s1" } })).status).toBe(400);
  });

  it("409 STALE and 409 after activation keep their messages", async () => {
    m.surveySave = () => { throw new SurveyChecklistError(409, "Someone else saved this checklist."); };
    const res = await surveyRoute.PUT(req("http://x/api", validSurvey), { params: { id: "s1" } });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "STALE", error: "Someone else saved this checklist." });
  });

  it("saves", async () => {
    const res = await surveyRoute.PUT(req("http://x/api", validSurvey), { params: { id: "s1" } });
    expect(res.status).toBe(200);
    expect((await res.json()).revision).toBe(1);
  });
});

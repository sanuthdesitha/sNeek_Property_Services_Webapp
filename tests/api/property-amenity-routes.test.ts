// @vitest-environment node
/**
 * What's here routes (2026-12-16): live session and role on every call; the
 * office routes take ADMIN or OPS_MANAGER and record the role used; the
 * cleaner must hold an assignment, and an administrator testing as a cleaner
 * can read but not send.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { Role } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  role: vi.fn(),
  overview: vi.fn(),
  save: vi.fn(),
  decide: vi.fn(),
  view: vi.fn(),
  suggest: vi.fn(),
  deliver: vi.fn(),
  assignment: vi.fn(),
}));
vi.mock("@/lib/auth/session", () => ({ requireRole: mocks.role }));
vi.mock("@/lib/notifications/inline-dispatch", () => ({ deliverInboxIntentsNow: mocks.deliver }));
vi.mock("@/lib/db", () => ({ db: { jobAssignment: { findFirst: mocks.assignment } } }));
vi.mock("@/lib/properties/amenities-server", async () => {
  const { z } = await import("zod");
  class AmenityError extends Error {
    constructor(public status: number, message: string, public code: string) {
      super(message);
    }
  }
  return {
    AmenityError,
    loadAmenityOverview: mocks.overview,
    saveAmenityAnswers: mocks.save,
    decideAmenitySuggestion: mocks.decide,
    loadCleanerAmenityView: mocks.view,
    suggestAmenity: mocks.suggest,
    saveAmenityAnswersInput: z.object({ answers: z.record(z.string(), z.boolean()).refine((value) => Object.keys(value).length > 0) }),
    decideSuggestionInput: z.object({ decision: z.enum(["ACCEPT", "DECLINE"]) }),
    suggestAmenityInput: z.object({ amenityKey: z.string(), value: z.boolean(), note: z.string().optional(), requestKey: z.string().min(8) }),
  };
});

import { GET as officeGet, PUT as officePut } from "@/app/api/admin/properties/[id]/amenities/route";
import { POST as officeDecide } from "@/app/api/admin/properties/[id]/amenities/suggestions/[suggestionId]/route";
import { GET as cleanerGet, POST as cleanerPost } from "@/app/api/cleaner/jobs/[id]/amenity-suggestions/route";
import { AmenityError } from "@/lib/properties/amenities-server";

function request(method: string, body?: unknown) {
  return new NextRequest("http://localhost/api/x", { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}

const overview = { answers: [], forms: [], suggestions: [] };
const view = { lines: [{ key: "bbq", label: "BBQ", group: "OUTDOOR", office: null }], sent: [] };
const suggestion = { amenityKey: "bbq", value: false, requestKey: "request-key-1" };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.overview.mockResolvedValue(overview);
  mocks.view.mockResolvedValue(view);
  mocks.assignment.mockResolvedValue({ id: "assignment-1" });
  mocks.deliver.mockResolvedValue(new Map([["intent-1", { state: "inbox_available" }]]));
});

describe("office: /api/admin/properties/[id]/amenities", () => {
  it("guards GET, PUT and decisions with the live ADMIN/OPS_MANAGER role", async () => {
    mocks.role.mockRejectedValue(new Error("FORBIDDEN"));
    expect((await officeGet(request("GET"), { params: { id: "p1" } })).status).toBe(403);
    expect((await officePut(request("PUT", { answers: { bbq: true } }), { params: { id: "p1" } })).status).toBe(403);
    expect((await officeDecide(request("POST", { decision: "ACCEPT" }), { params: { id: "p1", suggestionId: "s1" } })).status).toBe(403);
    mocks.role.mockRejectedValue(new Error("UNAUTHORIZED"));
    expect((await officeGet(request("GET"), { params: { id: "p1" } })).status).toBe(401);
    expect(mocks.role).toHaveBeenCalledWith([Role.ADMIN, Role.OPS_MANAGER]);
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.decide).not.toHaveBeenCalled();
  });

  it("saves as the person and role signed in, and refuses an empty save", async () => {
    mocks.role.mockResolvedValue({ user: { id: "ops-1", role: Role.OPS_MANAGER } });
    mocks.save.mockResolvedValue({ changed: ["bbq"] });
    const response = await officePut(request("PUT", { answers: { bbq: true } }), { params: { id: "p1" } });
    expect(response.status).toBe(200);
    expect(mocks.save).toHaveBeenCalledWith("p1", { bbq: true }, { id: "ops-1", role: Role.OPS_MANAGER });
    expect(await response.json()).toEqual({ changed: ["bbq"], overview });
    expect((await officePut(request("PUT", { answers: {} }), { params: { id: "p1" } })).status).toBe(400);
  });

  it("says a property that does not exist is not found", async () => {
    mocks.role.mockResolvedValue({ user: { id: "admin-1", role: Role.ADMIN } });
    mocks.overview.mockResolvedValue(null);
    expect((await officeGet(request("GET"), { params: { id: "missing" } })).status).toBe(404);
  });

  it("passes a decided-twice refusal through as 409", async () => {
    mocks.role.mockResolvedValue({ user: { id: "admin-1", role: Role.ADMIN } });
    mocks.decide.mockRejectedValue(new AmenityError(409, "Someone already decided this suggestion.", "ALREADY_DECIDED"));
    const response = await officeDecide(request("POST", { decision: "DECLINE" }), { params: { id: "p1", suggestionId: "s1" } });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "ALREADY_DECIDED" });
  });
});

describe("cleaner: /api/cleaner/jobs/[id]/amenity-suggestions", () => {
  it("guards with the live CLEANER role and needs an assignment on this job", async () => {
    mocks.role.mockResolvedValue({ user: { id: "cleaner-1", role: Role.CLEANER } });
    mocks.assignment.mockResolvedValue(null);
    expect((await cleanerGet(request("GET"), { params: { id: "job-1" } })).status).toBe(403);
    expect((await cleanerPost(request("POST", suggestion), { params: { id: "job-1" } })).status).toBe(403);
    expect(mocks.role).toHaveBeenCalledWith([Role.CLEANER]);
    expect(mocks.assignment).toHaveBeenCalledWith({ where: { jobId: "job-1", userId: "cleaner-1", removedAt: null }, select: { id: true } });
    expect(mocks.suggest).not.toHaveBeenCalled();
  });

  it("an administrator testing as the cleaner can read but not send", async () => {
    mocks.role.mockResolvedValue({ user: { id: "cleaner-1", role: Role.CLEANER }, impersonation: { actorId: "admin-1" } });
    expect(await (await cleanerGet(request("GET"), { params: { id: "job-1" } })).json()).toMatchObject({ canSend: false });
    const refused = await cleanerPost(request("POST", suggestion), { params: { id: "job-1" } });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: "IMPERSONATION_NOT_ALLOWED" });
    expect(mocks.suggest).not.toHaveBeenCalled();
  });

  it("sends as the cleaner, delivers the office inbox now and reports it honestly", async () => {
    mocks.role.mockResolvedValue({ user: { id: "cleaner-1", role: Role.CLEANER, name: "Casey" } });
    mocks.suggest.mockResolvedValue({ outcome: "CREATED", suggestion: { id: "s1" }, intentIds: ["intent-1", "intent-2"] });
    mocks.deliver.mockResolvedValue(new Map([["intent-1", { state: "inbox_available" }], ["intent-2", { state: "queued" }]]));
    const response = await cleanerPost(request("POST", suggestion), { params: { id: "job-1" } });
    expect(response.status).toBe(201);
    expect(mocks.suggest).toHaveBeenCalledWith("job-1", { id: "cleaner-1", name: "Casey" }, suggestion);
    expect(await response.json()).toMatchObject({ outcome: "CREATED", suggestionId: "s1", office: { queued: 2, inInbox: 1 } });
  });

  it("a replay sends nothing to the office and answers 200", async () => {
    mocks.role.mockResolvedValue({ user: { id: "cleaner-1", role: Role.CLEANER } });
    mocks.suggest.mockResolvedValue({ outcome: "REPLAYED", suggestion: { id: "s1" }, intentIds: [] });
    const response = await cleanerPost(request("POST", suggestion), { params: { id: "job-1" } });
    expect(response.status).toBe(200);
    expect(mocks.deliver).not.toHaveBeenCalled();
    expect(await response.json()).toMatchObject({ outcome: "REPLAYED", office: { queued: 0, inInbox: 0 } });
  });
});

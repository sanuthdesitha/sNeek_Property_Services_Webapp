// @vitest-environment node
/**
 * Checklist suggestion routes (step 5B): the office list/dismiss takes ADMIN
 * or OPS_MANAGER and records the role used; a failed refresh still lists and
 * says so. The cleaner must hold an assignment, and an administrator testing
 * as a cleaner can read but not send.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { Role } from "@prisma/client";

const m = vi.hoisted(() => ({
  role: vi.fn(),
  refresh: vi.fn(),
  list: vi.fn(),
  dismiss: vi.fn(),
  view: vi.fn(),
  suggest: vi.fn(),
  deliver: vi.fn(),
  assignment: vi.fn(),
  warn: vi.fn(),
}));
vi.mock("@/lib/auth/session", () => ({ requireRole: m.role }));
vi.mock("@/lib/logger", () => ({ logger: { warn: m.warn, error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/notifications/inline-dispatch", () => ({ deliverInboxIntentsNow: m.deliver }));
vi.mock("@/lib/db", () => ({ db: { jobAssignment: { findFirst: m.assignment } } }));
vi.mock("@/lib/checklists/suggestions-service", async () => {
  const { z } = await import("zod");
  class ChecklistSuggestionError extends Error {
    constructor(readonly status: number, message: string, readonly code: string) {
      super(message);
    }
  }
  return {
    ChecklistSuggestionError,
    refreshChecklistSuggestions: m.refresh,
    listChecklistSuggestions: m.list,
    dismissChecklistSuggestion: m.dismiss,
    loadCleanerChecklistSuggestView: m.view,
    suggestChecklistChange: m.suggest,
    suggestChecklistInput: z.object({ action: z.enum(["ADD_TASK", "HIDE"]), text: z.string().min(3).optional(), requestKey: z.string().min(8) }),
  };
});

import { GET as officeGet, POST as officePost } from "@/app/api/admin/properties/[id]/checklist/suggestions/route";
import { GET as cleanerGet, POST as cleanerPost } from "@/app/api/cleaner/jobs/[id]/checklist-suggestions/route";
import { ChecklistSuggestionError } from "@/lib/checklists/suggestions-service";

const officeUrl = "http://localhost/api/admin/properties/prop-1/checklist/suggestions";
const cleanerUrl = "http://localhost/api/cleaner/jobs/job-1/checklist-suggestions";
function post(url: string, body: unknown) {
  return new NextRequest(url, { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
}
const office = { params: { id: "prop-1" } };
const job = { params: { id: "job-1" } };

beforeEach(() => {
  Object.values(m).forEach((fn) => fn.mockReset());
  m.role.mockResolvedValue({ user: { id: "ops-1", role: Role.OPS_MANAGER, name: "Omar" } });
  m.list.mockResolvedValue([{ id: "s-1" }]);
  m.view.mockResolvedValue({ items: [], sent: [] });
  m.assignment.mockResolvedValue({ id: "a-1" });
  m.deliver.mockResolvedValue(new Map([["i-1", { state: "inbox_available" }]]));
});

describe("office suggestions", () => {
  it("refreshes, then lists, for ADMIN or OPS_MANAGER", async () => {
    const res = await officeGet(new NextRequest(`${officeUrl}?jobType=GENERAL_CLEAN`), office);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await res.json()).toEqual({ propertyId: "prop-1", jobType: "GENERAL_CLEAN", refreshed: true, suggestions: [{ id: "s-1" }] });
    expect(m.role).toHaveBeenCalledWith([Role.ADMIN, Role.OPS_MANAGER]);
    expect(m.refresh.mock.invocationCallOrder[0]).toBeLessThan(m.list.mock.invocationCallOrder[0]);
  });

  it("still lists what is recorded when the refresh fails, and says so", async () => {
    m.refresh.mockRejectedValue(new Error("db timeout"));
    const res = await officeGet(new NextRequest(`${officeUrl}?jobType=GENERAL_CLEAN`), office);
    expect(await res.json()).toMatchObject({ refreshed: false, suggestions: [{ id: "s-1" }] });
    expect(m.warn).toHaveBeenCalled();
  });

  it("refuses other roles before reading", async () => {
    m.role.mockRejectedValue(new Error("FORBIDDEN"));
    expect((await officeGet(new NextRequest(officeUrl), office)).status).toBe(403);
    m.role.mockRejectedValue(new Error("UNAUTHORIZED"));
    expect((await officePost(post(officeUrl, { action: "dismiss", id: "s-1" }), office)).status).toBe(401);
    expect(m.refresh).not.toHaveBeenCalled();
    expect(m.dismiss).not.toHaveBeenCalled();
  });

  it("dismisses with the actor's own role, and passes refusals through", async () => {
    const res = await officePost(post(officeUrl, { action: "dismiss", id: "s-1" }), office);
    expect(res.status).toBe(200);
    expect(m.dismiss).toHaveBeenCalledWith("prop-1", "s-1", { id: "ops-1", role: Role.OPS_MANAGER });
    m.dismiss.mockRejectedValue(new ChecklistSuggestionError(409, "Already decided.", "ALREADY_DECIDED"));
    const conflict = await officePost(post(officeUrl, { action: "dismiss", id: "s-1" }), office);
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toEqual({ error: "Already decided.", code: "ALREADY_DECIDED" });
  });

  it("rejects an unknown action", async () => {
    expect((await officePost(post(officeUrl, { action: "accept", id: "s-1" }), office)).status).toBe(400);
    expect(m.dismiss).not.toHaveBeenCalled();
  });
});

describe("cleaner suggestions", () => {
  const body = { action: "ADD_TASK", text: "Wipe the outdoor shower", requestKey: "key-12345678" };

  beforeEach(() => {
    m.role.mockResolvedValue({ user: { id: "cl-1", role: Role.CLEANER, name: "Mia" } });
  });

  it("needs an assignment to read or send", async () => {
    m.assignment.mockResolvedValue(null);
    expect((await cleanerGet(new NextRequest(cleanerUrl), job)).status).toBe(403);
    expect((await cleanerPost(post(cleanerUrl, body), job)).status).toBe(403);
    expect(m.suggest).not.toHaveBeenCalled();
    expect(m.role).toHaveBeenCalledWith([Role.CLEANER]);
  });

  it("lets an administrator testing as the cleaner read but not send", async () => {
    m.role.mockResolvedValue({ user: { id: "cl-1", role: Role.CLEANER }, impersonation: { actorId: "admin-1" } });
    const read = await cleanerGet(new NextRequest(cleanerUrl), job);
    expect(await read.json()).toMatchObject({ canSend: false });
    const sent = await cleanerPost(post(cleanerUrl, body), job);
    expect(sent.status).toBe(403);
    expect(await sent.json()).toMatchObject({ code: "IMPERSONATION_NOT_ALLOWED" });
    expect(m.suggest).not.toHaveBeenCalled();
  });

  it("creates with 201, delivers to inboxes now, and reports what reached them", async () => {
    m.suggest.mockResolvedValue({ outcome: "CREATED", suggestion: { id: "s-9" }, intentIds: ["i-1", "i-2"] });
    const res = await cleanerPost(post(cleanerUrl, body), job);
    expect(res.status).toBe(201);
    expect(m.suggest).toHaveBeenCalledWith("job-1", { id: "cl-1", name: "Mia" }, body);
    expect(m.deliver).toHaveBeenCalledWith(["i-1", "i-2"]);
    expect(await res.json()).toMatchObject({ outcome: "CREATED", suggestionId: "s-9", office: { queued: 2, inInbox: 1 }, canSend: true });
  });

  it("answers a replay with 200 and sends nothing again", async () => {
    m.suggest.mockResolvedValue({ outcome: "REPLAYED", suggestion: { id: "s-9" }, intentIds: [] });
    const res = await cleanerPost(post(cleanerUrl, body), job);
    expect(res.status).toBe(200);
    expect(m.deliver).not.toHaveBeenCalled();
    expect(await res.json()).toMatchObject({ office: { queued: 0, inInbox: 0 } });
  });

  it("returns validation and service refusals with a code", async () => {
    const invalid = await cleanerPost(post(cleanerUrl, { action: "ADD_TASK", text: "x", requestKey: "short" }), job);
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ code: "INVALID_INPUT" });
    m.suggest.mockRejectedValue(new ChecklistSuggestionError(409, "That key was used for something else.", "KEY_REUSED"));
    const reused = await cleanerPost(post(cleanerUrl, body), job);
    expect(reused.status).toBe(409);
    expect(await reused.json()).toMatchObject({ code: "KEY_REUSED" });
  });
});

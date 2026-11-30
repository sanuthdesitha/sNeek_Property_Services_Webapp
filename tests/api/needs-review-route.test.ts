// @vitest-environment node
/** Needs review and Review flags settings routes: live role and pack guard, pilot, impersonation, actual actor. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { Role } from "@prisma/client";
import { allOpsLevels } from "@/lib/rbac/ops-catalog";
import { allOff } from "@/lib/pilots/registry";

const m = vi.hoisted(() => ({ role: vi.fn(), state: vi.fn(), ops: vi.fn(), read: vi.fn(), row: vi.fn(), decide: vi.fn(), loadSettings: vi.fn(), saveSettings: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({ requireRole: m.role }));
vi.mock("@/lib/pilots/state", () => ({ loadPilotState: m.state }));
vi.mock("@/lib/rbac/ops-access", () => ({ getOpsAccess: m.ops }));
vi.mock("@/lib/db", () => ({ db: { user: { findUnique: async () => null } } }));
vi.mock("@/lib/quality/review/load", () => ({ readNeedsReview: m.read, readReviewRow: m.row }));
vi.mock("@/lib/quality/review/settings-store", () => ({ loadReviewFlagSettings: m.loadSettings, saveReviewFlagSettings: m.saveSettings }));
vi.mock("@/lib/quality/review/decide", async () => {
  const actual = await vi.importActual<typeof import("@/lib/quality/review/decide")>("@/lib/quality/review/decide");
  return { ...actual, decideReview: m.decide };
});

import { GET, POST } from "@/app/api/admin/quality/needs-review/route";
import { GET as getSettings, PATCH as patchSettings } from "@/app/api/admin/settings/review-flags/route";
import { DEFAULT_REVIEW_FLAG_SETTINGS } from "@/lib/quality/review/settings";

const req = (method: string, query = "", body?: unknown) =>
  new NextRequest(`http://local/api/admin/quality/needs-review${query}`, { method, body: body === undefined ? undefined : JSON.stringify(body) });

function pilot(mode: "OFF" | "ON" | "SCOPED") {
  const state = allOff(true);
  state.pilots["review-flags"] = { mode, userIds: mode === "SCOPED" ? ["cleaner-1"] : [], propertyIds: [], onSince: mode === "OFF" ? null : "2026-11-28T00:00:00.000Z", changedAt: null, changedById: null };
  return state;
}

const row = { submissionId: "s1", jobId: "j1", cleaners: [{ id: "c1", name: "Ana" }], flags: [], unknowns: [], sampled: true };
const reviewed = { action: "reviewed", submissionId: "s1", requestKey: "needs-review-abc12345" };

beforeEach(() => {
  vi.resetAllMocks();
  m.role.mockResolvedValue({ user: { id: "admin-1", role: Role.ADMIN } });
  m.state.mockResolvedValue(pilot("ON"));
  m.ops.mockResolvedValue(null);
  m.read.mockResolvedValue({ rows: [], total: 0, page: 1, pageSize: 25, counts: { open: 0, reviewed: 0, checked: 0 }, truncated: false, thresholds: {}, categories: [], canDecide: true });
  m.row.mockResolvedValue(row);
  m.decide.mockResolvedValue({ outcome: "REVIEWED", replayed: false, qaIssueHref: null });
  m.loadSettings.mockResolvedValue({ readable: true, settings: DEFAULT_REVIEW_FLAG_SETTINGS, changedAt: null, changedById: null });
  m.saveSettings.mockResolvedValue({ readable: true, settings: DEFAULT_REVIEW_FLAG_SETTINGS, changedAt: "2026-11-28T00:00:00.000Z", changedById: "admin-1" });
});

describe("GET /api/admin/quality/needs-review", () => {
  it("live role and pack guard: a refused person (e.g. an ops manager without the Quality pack) gets 403 and nothing is read", async () => {
    m.role.mockRejectedValueOnce(new Error("FORBIDDEN"));
    expect((await GET(req("GET"))).status).toBe(403);
    expect(m.role).toHaveBeenCalledWith([Role.ADMIN, Role.OPS_MANAGER]);
    expect(m.read).not.toHaveBeenCalled();
  });

  it("pilot off or unreadable: 409 PILOT_OFF and nothing is computed", async () => {
    m.state.mockResolvedValue(pilot("OFF"));
    const off = await GET(req("GET"));
    expect(off.status).toBe(409);
    expect((await off.json()).code).toBe("PILOT_OFF");
    m.state.mockResolvedValue(allOff(false));
    expect((await GET(req("GET"))).status).toBe(409);
    expect(m.read).not.toHaveBeenCalled();
  });

  it("on: reads with the pilot's scope; an ops manager with read-only Quality cannot decide; unknown filter → 400", async () => {
    m.state.mockResolvedValue(pilot("SCOPED"));
    m.role.mockResolvedValue({ user: { id: "ops-1", role: Role.OPS_MANAGER } });
    m.ops.mockResolvedValue({ ...allOpsLevels("manage"), quality: "read" });
    expect((await GET(req("GET", "?period=30d&reviewStatus=open"))).status).toBe(200);
    expect(m.read.mock.calls[0][0]).toMatchObject({ setting: { mode: "SCOPED", userIds: ["cleaner-1"] }, canDecide: false, filters: { status: "open" } });
    expect((await GET(req("GET", "?reviewKind=nonsense"))).status).toBe(400);
  });
});

describe("POST /api/admin/quality/needs-review", () => {
  it("refused while testing as someone, before anything is read or written", async () => {
    m.role.mockResolvedValue({ user: { id: "admin-1", role: Role.ADMIN }, impersonation: { actorId: "admin-1" } });
    const response = await POST(req("POST", "", reviewed));
    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe("IMPERSONATION_NOT_ALLOWED");
    expect(m.decide).not.toHaveBeenCalled();
  });

  it("an ops manager with read-only Quality is refused; with manage, decided as the actual actor and role", async () => {
    m.role.mockResolvedValue({ user: { id: "ops-1", role: Role.OPS_MANAGER } });
    m.ops.mockResolvedValue({ ...allOpsLevels("manage"), quality: "read" });
    expect((await POST(req("POST", "", reviewed))).status).toBe(403);
    m.ops.mockResolvedValue(allOpsLevels("manage"));
    expect((await POST(req("POST", "", reviewed))).status).toBe(201);
    expect(m.decide).toHaveBeenCalledWith({ id: "ops-1", role: Role.OPS_MANAGER }, expect.objectContaining({ action: "reviewed", submissionId: "s1" }), row);
  });

  it("ADMIN is independent of packs; pilot off → 409; not in the list → 404; bad input → 400", async () => {
    m.ops.mockResolvedValue(null);
    expect((await POST(req("POST", "", reviewed))).status).toBe(201);
    m.row.mockResolvedValueOnce(null);
    expect((await POST(req("POST", "", reviewed))).status).toBe(404);
    expect((await POST(req("POST", "", { action: "raise", submissionId: "s1" }))).status).toBe(400);
    m.state.mockResolvedValue(pilot("OFF"));
    expect((await POST(req("POST", "", reviewed))).status).toBe(409);
  });
});

describe("/api/admin/settings/review-flags", () => {
  const sreq = (method: string, body?: unknown) => new NextRequest("http://local/api/admin/settings/review-flags", { method, body: body === undefined ? undefined : JSON.stringify(body) });

  it("GET: ADMIN edits, OPS_MANAGER views", async () => {
    expect((await (await getSettings()).json()).canEdit).toBe(true);
    m.role.mockResolvedValue({ user: { id: "ops-1", role: Role.OPS_MANAGER } });
    expect((await (await getSettings()).json()).canEdit).toBe(false);
  });

  it("PATCH: ADMIN only (live guard), refused while testing as someone, saved with the actual actor, 400 on a bad number", async () => {
    const body = { settings: { ...DEFAULT_REVIEW_FLAG_SETTINGS, shortSharePercent: 40 } };
    m.role.mockRejectedValueOnce(new Error("FORBIDDEN"));
    expect((await patchSettings(sreq("PATCH", body))).status).toBe(403);
    expect(m.role).toHaveBeenLastCalledWith([Role.ADMIN]);
    m.role.mockResolvedValueOnce({ user: { id: "admin-1", role: Role.ADMIN }, impersonation: { actorId: "admin-1" } });
    expect((await patchSettings(sreq("PATCH", body))).status).toBe(403);
    expect(m.saveSettings).not.toHaveBeenCalled();
    expect((await patchSettings(sreq("PATCH", body))).status).toBe(200);
    expect(m.saveSettings).toHaveBeenCalledWith({ id: "admin-1", role: Role.ADMIN }, body.settings);
    expect((await patchSettings(sreq("PATCH", { settings: { ...DEFAULT_REVIEW_FLAG_SETTINGS, shortSharePercent: 95 } }))).status).toBe(400);
  });

  it("PATCH from a screen that still sends the removed photo window keys: saved without them", async () => {
    const response = await patchSettings(sreq("PATCH", { settings: { ...DEFAULT_REVIEW_FLAG_SETTINGS, photoBurstMinutes: 5, photoBurstMinPhotos: 10 } }));
    expect(response.status).toBe(200);
    expect(m.saveSettings).toHaveBeenLastCalledWith({ id: "admin-1", role: Role.ADMIN }, DEFAULT_REVIEW_FLAG_SETTINGS);
  });
});

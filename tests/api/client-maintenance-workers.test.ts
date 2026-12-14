// @vitest-environment node
/**
 * Security review 2026-12-14, owner decision "Clients see only their own
 * workers; new ones wait for office approval."
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const m = vi.hoisted(() => ({
  session: vi.fn(),
  role: vi.fn(),
  portal: vi.fn(),
  workersFind: vi.fn(),
  workerFindFirst: vi.fn(),
  workerUpdate: vi.fn(),
  settingRows: vi.fn(),
  userFind: vi.fn(),
  userCreate: vi.fn(),
  clientFind: vi.fn(),
  audit: vi.fn(),
  listAll: vi.fn(),
  createWorker: vi.fn(),
  markAwaiting: vi.fn(),
  createInvite: vi.fn(),
  sendInvite: vi.fn(),
  notifyAdmins: vi.fn(),
  authState: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({ requireSession: m.session, requireRole: m.role }));
vi.mock("@/lib/auth/client-portal", () => ({ requireClientPortal: m.portal }));
vi.mock("@/lib/auth/password-policy", () => ({ hashPassword: async () => "hash" }));
vi.mock("@/lib/auth/account-state", () => ({ upsertAuthUserState: m.authState }));
vi.mock("@/lib/accounts/user-details", () => ({ upsertUserExtendedProfile: vi.fn() }));
vi.mock("@/lib/auth/invitations", () => ({ createUserInvitation: m.createInvite, sendInvitationEmail: m.sendInvite, buildInvitationUrl: (t: string) => `https://app.test/accept-invite/${t}` }));
vi.mock("@/lib/notifications/profile-created", () => ({ notifyAdminsOfNewProfile: m.notifyAdmins }));
vi.mock("@/lib/notifications/wording/render", () => ({
  loadNotificationWording: async () => ({ line: (key: string, _t: string, values: Record<string, string>) => `${key}|${values.clientName}` }),
}));
vi.mock("@/lib/maintenance/workers", () => ({ listMaintenanceWorkers: m.listAll, createMaintenanceWorker: m.createWorker }));
vi.mock("@/lib/auth/signup-approval", () => ({
  markAwaitingApproval: m.markAwaiting,
  readAwaitingApprovals: async (ids: string[]) => {
    const rows: Array<{ userId: string }> = await m.settingRows(ids);
    return new Map(rows.map((row) => [row.userId, { since: "2026-12-14", source: "CLIENT_MAINTENANCE_WORKER" }]));
  },
  awaitingApprovalKey: (id: string) => `signup-awaiting-approval:${id}`,
}));
vi.mock("@/lib/db", () => ({
  db: {
    maintenanceWorker: { findMany: m.workersFind, findFirst: m.workerFindFirst, update: m.workerUpdate },
    user: { findUnique: m.userFind, create: m.userCreate },
    client: { findUnique: m.clientFind },
    auditLog: { create: m.audit },
  },
}));

import { GET, POST } from "@/app/api/maintenance/workers/route";
import { clientWorkerScopeWhere, workerAssignRefusal } from "@/lib/maintenance/client-workers";

const clientSession = { user: { id: "client-user", role: "CLIENT", heldRoles: ["CLIENT"] } };
const post = (body: unknown) => new NextRequest("http://localhost/api/maintenance/workers", { method: "POST", body: JSON.stringify(body) });

beforeEach(() => {
  vi.resetAllMocks();
  m.session.mockResolvedValue(clientSession);
  m.role.mockResolvedValue(clientSession);
  m.portal.mockResolvedValue({ clientId: "client-1" });
  m.settingRows.mockResolvedValue([]);
  m.createWorker.mockResolvedValue({ id: "worker-1" });
  m.userFind.mockResolvedValue(null);
  m.userCreate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: "user-1", name: data.name, email: data.email, role: data.role }));
  m.clientFind.mockResolvedValue({ name: "Harbour Homes" });
});

describe("GET /api/maintenance/workers", () => {
  it("a client sees only workers their own people added, with the waiting state", async () => {
    m.workersFind.mockResolvedValue([
      { id: "w1", name: "Pat", trade: "Plumber", company: null, isPermanent: true, userId: "u-waiting", user: { isActive: false } },
      { id: "w2", name: "Sam", trade: null, company: "Sparks", isPermanent: false, userId: null, user: null },
    ]);
    m.settingRows.mockResolvedValue([{ userId: "u-waiting" }]);
    const res = await GET();
    expect(res.status).toBe(200);
    expect(m.portal).toHaveBeenCalledWith({ permission: "maintenance" });
    expect(m.workersFind.mock.calls[0][0].where).toEqual({ isActive: true, ...clientWorkerScopeWhere("client-1") });
    expect(m.listAll).not.toHaveBeenCalled();
    const { workers } = await res.json();
    expect(workers).toEqual([
      { id: "w1", name: "Pat", trade: "Plumber", company: null, isPermanent: true, loginState: "WAITING_FOR_OFFICE", assignable: false },
      { id: "w2", name: "Sam", trade: null, company: "Sparks", isPermanent: false, loginState: "NO_LOGIN", assignable: true },
    ]);
    expect(JSON.stringify(workers)).not.toContain("@");
  });

  it("the scope is the creator's client (a client login or one of the client's VA teams)", () => {
    expect(clientWorkerScopeWhere("client-1")).toEqual({
      OR: [{ createdBy: { clientId: "client-1" } }, { createdBy: { vaTeam: { clientId: "client-1" } } }],
    });
  });

  it("other portal roles no longer read the worker directory", async () => {
    m.session.mockResolvedValue({ user: { id: "c", role: "CLEANER", heldRoles: ["CLEANER"] } });
    expect((await GET()).status).toBe(403);
    expect(m.listAll).not.toHaveBeenCalled();
    expect(m.workersFind).not.toHaveBeenCalled();
  });

  it("the office still sees every active worker", async () => {
    m.session.mockResolvedValue({ user: { id: "a", role: "ADMIN", heldRoles: ["ADMIN"] } });
    m.listAll.mockResolvedValue([{ id: "w9", name: "Office trade", trade: null, company: null, isPermanent: true }]);
    const { workers } = await (await GET()).json();
    expect(workers).toEqual([{ id: "w9", name: "Office trade", trade: null, company: null, isPermanent: true }]);
  });
});

describe("POST /api/maintenance/workers", () => {
  it("a client's login request is created switched off, waits for approval, tells the office and sends no invitation", async () => {
    const res = await POST(post({ name: "Pat", email: "Pat@Trade.test", trade: "Plumber", invite: true }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, workerId: "worker-1", portalUserId: "user-1", awaitingApproval: true, invitationEmailSent: false, invitationLink: null });
    expect(m.userCreate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ email: "pat@trade.test", role: "MAINTENANCE", isActive: false }) }));
    expect(m.markAwaiting).toHaveBeenCalledWith("user-1", expect.any(Date), {
      source: "CLIENT_MAINTENANCE_WORKER",
      clientId: "client-1",
      requestedById: "client-user",
      workerId: "worker-1",
    });
    expect(m.createInvite).not.toHaveBeenCalled();
    expect(m.sendInvite).not.toHaveBeenCalled();
    expect(m.notifyAdmins).toHaveBeenCalledWith(expect.objectContaining({ userId: "user-1", role: "MAINTENANCE", createdVia: "via-client-maintenance-awaiting|Harbour Homes" }));
    expect(m.workerUpdate).toHaveBeenCalledWith({ where: { id: "worker-1" }, data: { userId: "user-1", isPermanent: true } });
    expect(m.audit).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ after: expect.objectContaining({ isActive: false, awaitingApproval: true, clientId: "client-1" }) }) }));
  });

  it("a failed office notice does not undo the waiting login", async () => {
    m.notifyAdmins.mockRejectedValue(new Error("mail down"));
    const res = await POST(post({ name: "Pat", email: "pat@trade.test", invite: true }));
    expect(res.status).toBe(200);
    expect((await res.json()).awaitingApproval).toBe(true);
    expect(m.markAwaiting).toHaveBeenCalled();
  });

  it("an office caller's login is switched on and invited at once, as before", async () => {
    const office = { user: { id: "admin", role: "ADMIN", heldRoles: ["ADMIN"] } };
    m.role.mockResolvedValue(office);
    m.createInvite.mockResolvedValue({ token: "tok", expiresAt: new Date("2026-12-21") });
    m.sendInvite.mockResolvedValue({ ok: true });
    const body = await (await POST(post({ name: "Pat", email: "pat@trade.test", invite: true }))).json();
    expect(body).toMatchObject({ awaitingApproval: false, invitationEmailSent: true, invitationLink: "https://app.test/accept-invite/tok" });
    expect(m.userCreate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ isActive: true }) }));
    expect(m.markAwaiting).not.toHaveBeenCalled();
    expect(m.portal).not.toHaveBeenCalled();
  });
});

describe("assigning a worker", () => {
  it("a client cannot pick a worker outside their own directory", async () => {
    m.workerFindFirst.mockResolvedValue(null);
    expect(await workerAssignRefusal("office-worker", "client-1")).toMatchObject({ status: 403 });
    expect(m.workerFindFirst.mock.calls[0][0].where).toEqual({ id: "office-worker", ...clientWorkerScopeWhere("client-1") });
  });

  it("nobody can pick a worker whose login waits for office approval", async () => {
    m.workerFindFirst.mockResolvedValue({ id: "w1", isActive: true, userId: "u-waiting", user: { isActive: false } });
    m.settingRows.mockResolvedValue([{ userId: "u-waiting" }]);
    expect(await workerAssignRefusal("w1", "client-1")).toMatchObject({ status: 409, message: expect.stringMatching(/waiting for office approval/) });
    expect(await workerAssignRefusal("w1", null)).toMatchObject({ status: 409 });
  });

  it("a client's own approved or contact-only worker is allowed", async () => {
    m.workerFindFirst.mockResolvedValue({ id: "w2", isActive: true, userId: null, user: null });
    expect(await workerAssignRefusal("w2", "client-1")).toBeNull();
  });
});

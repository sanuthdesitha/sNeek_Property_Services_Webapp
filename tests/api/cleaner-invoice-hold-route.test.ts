// @vitest-environment node
/**
 * POST /api/admin/cleaner-invoices/[id]/hold ("Hold job", 2026-12-20): the live
 * role guard, the actual person passed on, and readable refusals.
 */
import { beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ session: null as unknown, hold: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({
  requireRole: vi.fn(async (roles: string[]) => {
    const session = m.session as { user: { role: string } } | null;
    if (!session) throw new Error("UNAUTHORIZED");
    if (!roles.includes(session.user.role)) throw new Error("FORBIDDEN");
    return session;
  }),
}));
vi.mock("@/lib/cleaner/invoice-amend", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/cleaner/invoice-amend")>();
  return { ...actual, holdUnfinishedJobs: m.hold };
});
vi.mock("@/lib/db", () => ({ db: {} }));
import { POST } from "@/app/api/admin/cleaner-invoices/[id]/hold/route";

const body = { requestKey: "key-12345678", expectedUpdatedAt: "2026-12-20T01:00:00.000Z", expectedRevision: 0, jobIds: ["job-1"] };
const call = (payload: unknown = body) => POST(new Request("http://localhost/hold", { method: "POST", body: JSON.stringify(payload) }) as never, { params: { id: "inv" } });

beforeEach(() => {
  vi.clearAllMocks();
  m.hold.mockResolvedValue({ ok: true, status: 200, replayed: false, revision: 1, beforeTotal: 232, afterTotal: 152, changes: [], needsXeroUpdate: false, notice: null });
});

it("refuses a cleaner, a client, and anyone signed out", async () => {
  for (const role of ["CLEANER", "CLIENT", "LAUNDRY", "QA_INSPECTOR"]) {
    m.session = { user: { id: "u", role } };
    expect((await call()).status).toBe(403);
  }
  m.session = null;
  expect((await call()).status).toBe(401);
  expect(m.hold).not.toHaveBeenCalled();
});

it("passes the actual person, the role and the impersonation to the service", async () => {
  m.session = { user: { id: "ops-subject", role: "OPS_MANAGER" }, impersonation: { actorId: "real-admin" } };
  expect((await call()).status).toBe(200);
  expect(m.hold.mock.calls[0][0]).toMatchObject({ id: "inv", actor: { userId: "real-admin", role: "OPS_MANAGER", impersonating: true }, request: body });
  m.session = { user: { id: "admin", role: "ADMIN" } };
  await call();
  expect(m.hold.mock.calls[1][0].actor).toEqual({ userId: "admin", role: "ADMIN", impersonating: false });
});

it("answers an empty choice and a service refusal with their words", async () => {
  m.session = { user: { id: "admin", role: "ADMIN" } };
  const empty = await call({ ...body, jobIds: [] });
  expect(empty.status).toBe(400);
  expect((await empty.json()).error).toContain("Choose at least one job");
  expect(m.hold).not.toHaveBeenCalled();
  m.hold.mockResolvedValueOnce({ ok: false, status: 409, reason: "A job can be held only while the invoice is Submitted." });
  const refused = await call();
  expect(refused.status).toBe(409);
  expect((await refused.json()).error).toContain("only while the invoice is Submitted");
});

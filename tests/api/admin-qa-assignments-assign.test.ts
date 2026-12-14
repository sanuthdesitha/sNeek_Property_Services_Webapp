// @vitest-environment node
/**
 * Office assignment is now the only way an inspector reaches a job (security
 * review 2026-12-14), so it must work for an inspector who holds QA as a second
 * role, and assigning a submitted job must fill in its unowned OPEN row instead
 * of leaving two active rows side by side.
 */
import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const m = vi.hoisted(() => ({ role: vi.fn(), userFind: vi.fn(), guard: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), audit: vi.fn(), lock: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ requireRole: m.role }));
vi.mock("@/lib/qa/self-review", () => ({ assertNotSelfInspection: m.guard }));
vi.mock("@/lib/db", () => {
  const tx = { $executeRaw: m.lock, qaAssignment: { findFirst: m.findFirst, create: m.create, update: m.update } };
  return { db: { user: { findUnique: m.userFind }, auditLog: { create: m.audit }, $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx) } };
});

import { POST } from "@/app/api/admin/qa/assignments/route";

const assign = (body: unknown) => POST(new NextRequest("http://localhost/api/admin/qa/assignments", { method: "POST", body: JSON.stringify(body) }));

beforeEach(() => {
  vi.resetAllMocks();
  m.role.mockResolvedValue({ user: { id: "office", role: "OPS_MANAGER", heldRoles: ["OPS_MANAGER"] } });
  m.userFind.mockResolvedValue({ role: "QA_INSPECTOR", isActive: true, extraRoles: [] });
  m.findFirst.mockResolvedValue(null);
  m.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: "created", ...data }));
  m.update.mockImplementation(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => ({ id: where.id, ...data }));
});

it("fills in the job's unowned OPEN row rather than adding a second active row", async () => {
  m.findFirst.mockResolvedValue({ id: "auto-open", status: "OPEN", assignedToId: null, pickedUpById: null });
  const res = await assign({ jobIds: ["job-1"], assignedToId: "qa-1" });
  expect(res.status).toBe(200);
  expect(m.findFirst).toHaveBeenCalledWith({ where: { jobId: "job-1", status: "OPEN", assignedToId: null, pickedUpById: null }, orderBy: { createdAt: "asc" } });
  expect(m.update).toHaveBeenCalledWith({ where: { id: "auto-open" }, data: { assignedToId: "qa-1", status: "ASSIGNED" } });
  expect(m.create).not.toHaveBeenCalled();
  expect(m.lock).toHaveBeenCalled();
});

it("creates an assigned row when the job has none", async () => {
  const res = await assign({ jobIds: ["job-2"], assignedToId: "qa-1" });
  expect(res.status).toBe(200);
  expect(m.create).toHaveBeenCalledWith({ data: expect.objectContaining({ jobId: "job-2", assignedToId: "qa-1", status: "ASSIGNED", createdById: "office" }) });
});

it("accepts someone who holds QA_INSPECTOR as an extra role", async () => {
  m.userFind.mockResolvedValue({ role: "CLEANER", isActive: true, extraRoles: [{ role: "QA_INSPECTOR" }] });
  expect((await assign({ jobIds: ["job-3"], assignedToId: "multi" })).status).toBe(200);
});

it("still refuses someone who holds neither QA_INSPECTOR nor OPS_MANAGER, or is switched off", async () => {
  m.userFind.mockResolvedValue({ role: "CLEANER", isActive: true, extraRoles: [] });
  expect((await assign({ jobIds: ["job-4"], assignedToId: "cleaner" })).status).toBe(400);
  m.userFind.mockResolvedValue({ role: "QA_INSPECTOR", isActive: false, extraRoles: [] });
  expect((await assign({ jobIds: ["job-4"], assignedToId: "off" })).status).toBe(400);
  expect(m.create).not.toHaveBeenCalled();
  expect(m.update).not.toHaveBeenCalled();
});

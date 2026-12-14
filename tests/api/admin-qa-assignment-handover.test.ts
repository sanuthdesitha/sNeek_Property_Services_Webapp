// @vitest-environment node
/**
 * Inspectors open only jobs nobody else holds (security review 2026-12-14), so
 * handing an inspection that was already picked up to another inspector clears
 * the previous pick-up; otherwise the new inspector would be locked out.
 */
import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const m = vi.hoisted(() => ({ role: vi.fn(), userFind: vi.fn(), guard: vi.fn(), find: vi.fn(), update: vi.fn(), audit: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ requireRole: m.role }));
vi.mock("@/lib/qa/self-review", () => ({ assertNotSelfInspection: m.guard }));
vi.mock("@/lib/db", () => ({
  db: { user: { findUnique: m.userFind }, qaAssignment: { findUnique: m.find, update: m.update }, auditLog: { create: m.audit } },
}));

import { PATCH } from "@/app/api/admin/qa/assignments/[id]/route";

const patch = (body: unknown) =>
  PATCH(new NextRequest("http://localhost/api/admin/qa/assignments/qa-row", { method: "PATCH", body: JSON.stringify(body) }), { params: { id: "qa-row" } });

beforeEach(() => {
  vi.resetAllMocks();
  m.role.mockResolvedValue({ user: { id: "office", role: "ADMIN" } });
  m.userFind.mockResolvedValue({ role: "QA_INSPECTOR", isActive: true, extraRoles: [] });
  m.update.mockImplementation(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => ({ id: where.id, ...data }));
  m.audit.mockResolvedValue({});
});

it("clears the previous inspector's pick-up when the inspection is handed to someone else", async () => {
  m.find.mockResolvedValue({ id: "qa-row", jobId: "job-1", assignedToId: "qa-old", pickedUpById: "qa-old", status: "IN_PROGRESS" });
  expect((await patch({ assignedToId: "qa-new" })).status).toBe(200);
  expect(m.update).toHaveBeenCalledWith({
    where: { id: "qa-row" },
    data: { assignedToId: "qa-new", status: "ASSIGNED", pickedUpById: null, pickedUpAt: null },
  });
});

it("keeps the pick-up when the same inspector is assigned again", async () => {
  m.find.mockResolvedValue({ id: "qa-row", jobId: "job-1", assignedToId: "qa-old", pickedUpById: "qa-old", status: "IN_PROGRESS" });
  expect((await patch({ assignedToId: "qa-old" })).status).toBe(200);
  expect(m.update.mock.calls[0][0].data).not.toHaveProperty("pickedUpById");
});

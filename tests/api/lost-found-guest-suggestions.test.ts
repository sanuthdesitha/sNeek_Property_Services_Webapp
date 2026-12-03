// @vitest-environment node
/** Guest suggestions route (2026-12-03): live office guard, read-only GET, POST refused while testing as someone. */
import { NextRequest } from "next/server";
import { Role } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  requireRole: vi.fn(), suggestion: vi.fn(), submission: vi.fn(), apply: vi.fn(),
  db: { lostFoundItem: { findUnique: vi.fn() }, lostFoundEvent: { findMany: vi.fn(async () => []) } },
}));
vi.mock("@/lib/auth/session", () => ({ requireRole: m.requireRole }));
vi.mock("@/lib/db", () => ({ db: m.db }));
vi.mock("@/lib/settings", () => ({ getAppSettings: async () => ({ timezone: "Australia/Sydney" }) }));
vi.mock("@/lib/lost-found/booking-picker", async (importOriginal) => ({ ...(await importOriginal<object>()), checkoutDaySuggestion: m.suggestion, latestGuestSubmission: m.submission }));
vi.mock("@/lib/lost-found/mutations", async (importOriginal) => ({ ...(await importOriginal<object>()), applyGuestSubmission: m.apply }));
vi.mock("@/lib/lost-found/service", () => ({ hydrateItemWithEvents: async (item: object) => ({ ...item, events: [] }) }));

import { GET, POST } from "@/app/api/admin/lost-found/[id]/guest-suggestions/route";

const item = { id: "item-1", propertyId: "p", jobId: null, reservationId: null, guestSource: null, guestName: null, guestContact: null, guestEmail: null, createdAt: new Date("2026-12-03T02:00:00Z") };
const params = { params: { id: "item-1" } };
const post = (body: unknown) => POST(new NextRequest("http://localhost/api/admin/lost-found/item-1/guest-suggestions", { method: "POST", body: JSON.stringify(body) }), params);

beforeEach(() => {
  vi.clearAllMocks();
  m.requireRole.mockResolvedValue({ user: { id: "office-1", role: Role.ADMIN } });
  m.db.lostFoundItem.findUnique.mockResolvedValue(item);
  m.suggestion.mockResolvedValue({ id: "booking-1", guestName: "Priya Patel" });
  m.submission.mockResolvedValue({ requestId: "req-1", name: "Ana Ruiz", email: null, phone: "0412345678", submittedAt: "2026-12-03T02:00:00.000Z" });
  m.apply.mockResolvedValue({ ...item, guestName: "Ana Ruiz", guestSource: "MANUAL" });
});

describe("guest suggestions", () => {
  it("GET uses the live office guard and changes nothing", async () => {
    const response = await GET(new NextRequest("http://localhost/x"), params);
    expect(m.requireRole).toHaveBeenCalledWith([Role.ADMIN, Role.OPS_MANAGER]);
    expect(await response.json()).toMatchObject({ booking: { id: "booking-1" }, guestSubmission: { requestId: "req-1" } });
    expect(m.apply).not.toHaveBeenCalled();
  });
  it("GET hides a guest submission the item already holds", async () => {
    m.db.lostFoundItem.findUnique.mockResolvedValue({ ...item, guestName: "Ana Ruiz", guestContact: "0412345678" });
    expect((await (await GET(new NextRequest("http://localhost/x"), params)).json()).guestSubmission).toBeNull();
  });
  it("POST saves the guest's details by the person who clicked", async () => {
    const response = await post({ requestId: "req-1" });
    expect(response.status).toBe(200);
    expect(m.apply).toHaveBeenCalledWith("item-1", "office-1", "req-1");
  });
  it("POST is refused while testing as someone else", async () => {
    m.requireRole.mockResolvedValue({ user: { id: "cleaner-1", role: Role.ADMIN }, impersonation: { actorId: "office-1" } });
    const response = await post({ requestId: "req-1" });
    expect(response.status).toBe(403);
    expect(m.apply).not.toHaveBeenCalled();
  });
  it.each([["UNAUTHORIZED", 401], ["FORBIDDEN", 403]])("%s is refused before any read", async (message, status) => {
    m.requireRole.mockRejectedValue(new Error(message));
    expect((await GET(new NextRequest("http://localhost/x"), params)).status).toBe(status);
    expect((await post({ requestId: "req-1" })).status).toBe(status);
    expect(m.db.lostFoundItem.findUnique).not.toHaveBeenCalled();
    expect(m.apply).not.toHaveBeenCalled();
  });
});

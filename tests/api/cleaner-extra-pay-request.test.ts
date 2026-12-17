/**
 * The job's "+" → Extra payment (owner request 2026-12-17): the request is
 * linked to the job and its property, carries the cleaner's own photos only,
 * stores the explanation without repeating the title, and the cleaner can see
 * what they sent for this job — only their own requests.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  role: vi.fn(),
  foreign: vi.fn(),
  jobFind: vi.fn(),
  payCreate: vi.fn(),
  payFindMany: vi.fn(),
  userFindMany: vi.fn(),
  notify: vi.fn(),
  audit: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({ requireRole: m.role }));
vi.mock("@/lib/uploads/ownership-server", () => ({ findForeignUploadKeys: m.foreign }));
vi.mock("@/lib/notifications/wording/render", () => ({
  loadNotificationWording: async () => ({ render: () => ({ title: "Extra pay", body: "Extra pay requested" }) }),
}));
vi.mock("@/lib/db", () => ({
  db: {
    job: { findUnique: m.jobFind },
    cleanerPayAdjustment: { create: m.payCreate, findMany: m.payFindMany },
    user: { findMany: m.userFindMany },
    notification: { createMany: m.notify },
    auditLog: { create: m.audit },
  },
}));

import { GET, POST } from "@/app/api/cleaner/jobs/[id]/approval-request/route";

const ctx = { params: { id: "job-1" } };
const post = (body: unknown) =>
  POST(new NextRequest("http://localhost/api/cleaner/jobs/job-1/approval-request", { method: "POST", body: JSON.stringify(body) }), ctx);

beforeEach(() => {
  vi.clearAllMocks();
  m.role.mockResolvedValue({ user: { id: "cleaner-1", role: "CLEANER" } });
  m.foreign.mockResolvedValue([]);
  m.jobFind.mockResolvedValue({
    id: "job-1",
    jobNumber: "JOB-0101",
    status: "IN_PROGRESS",
    propertyId: "prop-1",
    assignments: [{ userId: "cleaner-1", removedAt: null }],
    property: { clientId: "client-1", name: "Harbour View", client: { name: "Client" } },
  });
  m.payCreate.mockResolvedValue({ id: "adj-1", requestedAmount: 40 });
  m.userFindMany.mockResolvedValue([{ id: "admin-1" }]);
});

describe("POST — the + Extra payment", () => {
  it("links the request to the job and its property, with the photos and the note", async () => {
    const response = await post({
      title: "Oven deep clean",
      description: "Oven was heavily soiled",
      amount: 40,
      attachmentKeys: ["pay-adjustments/cleaner-1/oven.jpg"],
    });
    expect(response.status).toBe(201);
    const data = m.payCreate.mock.calls[0][0].data;
    expect(data).toMatchObject({
      jobId: "job-1",
      propertyId: "prop-1",
      scope: "JOB",
      title: "Oven deep clean",
      cleanerId: "cleaner-1",
      cleanerNote: "Oven was heavily soiled",
      category: "SERVICE",
      attachmentKeys: ["pay-adjustments/cleaner-1/oven.jpg"],
    });
    expect(m.foreign).toHaveBeenCalledWith({ keys: ["pay-adjustments/cleaner-1/oven.jpg"], callerId: "cleaner-1" });
    expect((await response.json()).jobNumber).toBe("JOB-0101");
  });

  it("leaves the note empty instead of repeating the title", async () => {
    await post({ title: "Oven deep clean", amount: 40 });
    const data = m.payCreate.mock.calls[0][0].data;
    expect(data.cleanerNote).toBeUndefined();
    expect(data.attachmentKeys).toBeUndefined();
  });

  it("refuses a photo the cleaner did not upload, before writing anything", async () => {
    m.foreign.mockResolvedValue(["pay-adjustments/someone-else/x.jpg"]);
    const response = await post({ title: "Oven", amount: 40, attachmentKeys: ["pay-adjustments/someone-else/x.jpg"] });
    expect(response.status).toBe(403);
    expect(m.payCreate).not.toHaveBeenCalled();
  });

  it("refuses more than eight photos", async () => {
    const keys = Array.from({ length: 9 }, (_, index) => `pay-adjustments/cleaner-1/${index}.jpg`);
    expect((await post({ title: "Oven", amount: 40, attachmentKeys: keys })).status).toBe(400);
    expect(m.payCreate).not.toHaveBeenCalled();
  });

  it("refuses a cleaner who is not on the job", async () => {
    m.jobFind.mockResolvedValue({
      id: "job-1",
      jobNumber: "JOB-0101",
      status: "IN_PROGRESS",
      propertyId: "prop-1",
      assignments: [{ userId: "cleaner-2", removedAt: null }],
      property: { clientId: "client-1", name: "Harbour View", client: null },
    });
    expect((await post({ title: "Oven", amount: 40 })).status).toBe(403);
    expect(m.payCreate).not.toHaveBeenCalled();
  });
});

describe("GET — what the cleaner sent for this job", () => {
  it("lists only the caller's own requests on this job, not cached", async () => {
    m.payFindMany.mockResolvedValue([{ id: "adj-1", title: "Oven", status: "PENDING", requestedAmount: 40, approvedAmount: null }]);
    const response = await GET(new NextRequest("http://localhost/api/cleaner/jobs/job-1/approval-request"), ctx);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    const query = m.payFindMany.mock.calls[0][0];
    expect(query.where).toEqual({ jobId: "job-1", cleanerId: "cleaner-1" });
    // Never the office's private note or the client billing.
    expect(query.select).not.toHaveProperty("adminNote");
    expect(query.select).not.toHaveProperty("clientAmount");
    expect(query.select).not.toHaveProperty("billToClient");
    expect((await response.json()).requests).toHaveLength(1);
  });

  it("refuses anyone who is not a cleaner", async () => {
    m.role.mockRejectedValue(new Error("FORBIDDEN"));
    const response = await GET(new NextRequest("http://localhost/api/cleaner/jobs/job-1/approval-request"), ctx);
    expect(response.status).toBe(403);
    expect(m.payFindMany).not.toHaveBeenCalled();
  });
});

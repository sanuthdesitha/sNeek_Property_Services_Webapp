// @vitest-environment node
/**
 * Security review 2026-12-14, owner decision "QA inspector limit to assigned
 * jobs": every QA job route refuses an inspector who owns no assignment on the
 * job, the queue never lists unassigned work to an inspector, and nothing
 * creates an assignment for an inspector out of nothing.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const m = vi.hoisted(() => ({
  role: vi.fn(),
  qaRows: vi.fn(),
  qaFirst: vi.fn(),
  qaCreate: vi.fn(),
  qaUpdate: vi.fn(),
  qaCount: vi.fn(),
  jobFind: vi.fn(),
  jobFindFirst: vi.fn(),
  jobFindMany: vi.fn(),
  transferCount: vi.fn(),
  settings: vi.fn(),
  report: vi.fn(),
  guard: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({ requireRole: m.role }));
vi.mock("@/lib/qa/self-review", () => ({ assertNotSelfInspection: m.guard }));
vi.mock("@/lib/settings", () => ({ getAppSettings: m.settings }));
vi.mock("@/lib/reports/qa-report", () => ({ buildQaReportHtml: m.report }));
vi.mock("@/lib/reports/pdf", () => ({ renderPdfFromHtml: vi.fn() }));
vi.mock("@/lib/s3", () => ({ getPresignedDownloadUrl: vi.fn(), publicUrl: (key: string) => key }));
vi.mock("@/lib/accounts/pay-rate", () => ({ loadPayRateBook: async () => ({ rateFor: (_id: string, _day: unknown, rate: number | null) => rate }) }));
vi.mock("@/lib/db", () => ({
  db: {
    qaAssignment: { findMany: m.qaRows, findFirst: m.qaFirst, create: m.qaCreate, update: m.qaUpdate, updateMany: vi.fn(), count: m.qaCount },
    job: { findUnique: m.jobFind, findFirst: m.jobFindFirst, findMany: m.jobFindMany },
    jobAssignment: { findFirst: vi.fn() },
    qAReview: { findFirst: vi.fn() },
    qaReworkTransfer: { count: m.transferCount },
  },
}));

import { POST as TIMER } from "@/app/api/qa/jobs/[id]/timer/route";
import { POST as CHECKIN } from "@/app/api/qa/jobs/[id]/checkin/route";
import { GET as SELF_REWORK_GET, POST as SELF_REWORK_POST } from "@/app/api/qa/jobs/[id]/self-rework/route";
import { GET as REPORT } from "@/app/api/qa/jobs/[id]/report/route";
import { GET as QUEUE } from "@/app/api/qa/queue/route";
import { GET as COUNTS } from "@/app/api/qa/attention-counts/route";

const inspector = { user: { id: "qa", role: "QA_INSPECTOR", heldRoles: ["QA_INSPECTOR"] } };
const ops = { user: { id: "ops", role: "OPS_MANAGER", heldRoles: ["OPS_MANAGER"] } };
const ctx = { params: { id: "job-1" } };
const post = (body: unknown) => new NextRequest("http://localhost/x", { method: "POST", body: JSON.stringify(body) });

beforeEach(() => {
  vi.resetAllMocks();
  m.role.mockResolvedValue(inspector);
  m.qaRows.mockResolvedValue([]);
  m.qaFirst.mockResolvedValue(null);
  m.guard.mockResolvedValue(undefined);
  m.settings.mockResolvedValue({ qaAutomation: { assignedOnly: false } });
});

describe("an inspector with no assignment of their own on the job", () => {
  it("cannot start the on-site timer, and no assignment is created for them", async () => {
    m.qaRows.mockResolvedValue([{ assignedToId: null, pickedUpById: null, status: "OPEN" }]);
    const res = await TIMER(post({ action: "start" }), ctx);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "QA_NOT_ASSIGNED" });
    expect(m.qaCreate).not.toHaveBeenCalled();
    expect(m.qaUpdate).not.toHaveBeenCalled();
  });

  it("cannot check in", async () => {
    const res = await CHECKIN(post({ lat: -33.8, lng: 151.2 }), ctx);
    expect(res.status).toBe(403);
    expect(m.jobFind).not.toHaveBeenCalled();
  });

  it("cannot read or claim the self-rework checklist", async () => {
    expect((await SELF_REWORK_GET(new NextRequest("http://localhost/x"), ctx)).status).toBe(403);
    const res = await SELF_REWORK_POST(post({ cleanerUserId: "c1", minutes: 10, amount: 20 }), ctx);
    expect(res.status).toBe(403);
    expect(m.jobFindFirst).not.toHaveBeenCalled();
  });

  it("cannot read the internal QA report", async () => {
    const res = await REPORT(new NextRequest("http://localhost/x"), ctx);
    expect(res.status).toBe(403);
    expect(m.report).not.toHaveBeenCalled();
  });

  it("whose only row was cancelled is refused too", async () => {
    // The loader asks only for non-cancelled rows; an empty answer is "not assigned".
    expect((await REPORT(new NextRequest("http://localhost/x"), ctx)).status).toBe(403);
    expect(m.qaRows).toHaveBeenCalledWith(expect.objectContaining({ where: { jobId: "job-1", status: { not: "CANCELLED" } } }));
  });
});

describe("an inspector on their own inspection", () => {
  it("times only their own row and never an unowned one", async () => {
    m.qaRows.mockResolvedValue([{ assignedToId: "qa", pickedUpById: null, status: "ASSIGNED" }]);
    m.qaFirst.mockResolvedValue({ id: "a1", onSiteStartedAt: null, pickedUpById: null, pickedUpAt: null });
    m.qaUpdate.mockResolvedValue({ id: "a1", onSiteStartedAt: new Date() });
    const res = await TIMER(post({ action: "start" }), ctx);
    expect(res.status).toBe(200);
    expect(m.qaFirst.mock.calls[0][0].where).toMatchObject({ OR: [{ assignedToId: "qa" }, { pickedUpById: "qa" }] });
  });

  it("reads the report of a job they inspected", async () => {
    m.qaRows.mockResolvedValue([{ assignedToId: null, pickedUpById: "qa", status: "COMPLETED" }]);
    m.report.mockResolvedValue({ html: "<p>report</p>", filename: "r.pdf" });
    const res = await REPORT(new NextRequest("http://localhost/x?format=html"), ctx);
    expect(res.status).not.toBe(403);
    expect(m.report).toHaveBeenCalledWith("job-1", { mode: "internal" });
  });
});

describe("the queue and badges", () => {
  it("pin an inspector to their own work even when the office default opens the pool", async () => {
    m.qaRows.mockResolvedValue([]);
    const res = await QUEUE(new NextRequest("http://localhost/api/qa/queue?assignedOnly=0"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.filters.assignedOnly).toBe(true);
    expect(body.unassignedJobs).toEqual([]);
    expect(m.jobFindMany).not.toHaveBeenCalled();
    const where = m.qaRows.mock.calls[0][0].where;
    expect(JSON.stringify(where)).not.toContain("\"assignedToId\":null");
  });

  it("the office still sees the unassigned board by its default", async () => {
    m.role.mockResolvedValue(ops);
    m.jobFindMany.mockResolvedValue([]);
    const body = await (await QUEUE(new NextRequest("http://localhost/api/qa/queue"))).json();
    expect(body.filters.assignedOnly).toBe(false);
    expect(m.jobFindMany).toHaveBeenCalled();
  });

  it("count no unclaimed OPEN work for an inspector", async () => {
    m.qaCount.mockResolvedValue(2);
    m.transferCount.mockResolvedValue(0);
    await COUNTS();
    const where = m.qaCount.mock.calls[0][0].where;
    expect(where.OR).toHaveLength(1);
    expect(where.OR[0]).toMatchObject({ OR: [{ assignedToId: "qa" }, { pickedUpById: "qa" }] });
  });
});

describe("the office", () => {
  it("may still start an ad-hoc review with no assignment", async () => {
    m.role.mockResolvedValue(ops);
    m.jobFind.mockResolvedValue({ id: "job-1" });
    m.qaCreate.mockResolvedValue({ id: "new", onSiteStartedAt: null, pickedUpById: "ops", pickedUpAt: new Date() });
    m.qaUpdate.mockResolvedValue({ id: "new", onSiteStartedAt: new Date() });
    const res = await TIMER(post({ action: "start" }), ctx);
    expect(res.status).toBe(200);
    expect(m.qaRows).not.toHaveBeenCalled();
    expect(m.qaCreate).toHaveBeenCalled();
  });
});

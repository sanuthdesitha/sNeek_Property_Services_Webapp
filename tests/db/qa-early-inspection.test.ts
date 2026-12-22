// @vitest-environment node
/**
 * Inspecting before the cleaner submits (owner request 2026-12-22), on a real
 * disposable PostgreSQL (127.0.0.1:55439): the review is saved, the job keeps
 * its status, and the cleaner's submission applies the result exactly once.
 */
import { randomUUID } from "node:crypto";
import { PrismaClient, QaAssignmentStatus, type JobStatus } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ client: null as unknown as PrismaClient, session: vi.fn(), report: vi.fn() }));
vi.mock("@/lib/db", () => ({
  db: new Proxy({}, {
    get(_target, key) {
      const value = (m.client as unknown as Record<string | symbol, unknown>)[key];
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(m.client) : value;
    },
  }),
}));
vi.mock("@/lib/auth/session", () => ({ requireRole: m.session }));
vi.mock("@/lib/reports/generator", () => ({ generateJobReport: m.report }));
vi.mock("@/lib/notifications/web-push", () => ({ sendWebPushToUser: vi.fn() }));
vi.mock("@/lib/notifications/accountability", () => {
  const send = vi.fn().mockResolvedValue(undefined);
  return { notifyQaResultToCleaner: send, notifyManagementReviewFlagged: send, notifyFalseConfirmationSuspected: send, notifyReworkOfferToCleaner: send };
});

import { NextRequest } from "next/server";
import { POST as pickup } from "@/app/api/qa/jobs/[id]/pickup/route";
import { POST as submit } from "@/app/api/qa/jobs/[id]/route";
import { recomputeJobQaOutcome } from "@/lib/qa/authority";
import { readEarlyInspectionMark, retireEarlyInspection, settleEarlyInspection } from "@/lib/qa/early-inspection";

const url = process.env.SNEEK_TEST_DATABASE_URL;
const tag = `qaei-${randomUUID().slice(0, 8)}`;
const id = (name: string) => `${tag}-${name}`;
const REASON = "Guest is arriving soon";

function request(body: unknown) {
  return new NextRequest("http://localhost/api/qa", { method: "POST", body: JSON.stringify(body) });
}
const jobOf = (name: string) => m.client.job.findUniqueOrThrow({ where: { id: id(name) } });
const reviewsOf = (name: string) => m.client.qAReview.findMany({ where: { jobId: id(name) } });
const start = (name: string, reason?: string) => pickup(request(reason ? { reason } : {}), { params: { id: id(name) } });
const send = (name: string, answer: string) =>
  submit(request({ templateId: id("tpl"), data: { floor: answer } }), { params: { id: id(name) } });
/** What the cleaner's submit transaction does: claim SUBMITTED, then settle. */
const cleanerSubmits = (name: string) =>
  m.client.$transaction(async (tx) => {
    await tx.job.update({ where: { id: id(name) }, data: { status: "SUBMITTED" } });
    return settleEarlyInspection(tx, { jobId: id(name), propertyId: id("prop"), actorId: id("cl") });
  });

const JOBS: Array<[string, JobStatus]> = [
  ["pass", "IN_PROGRESS"], ["fail", "PAUSED"], ["noreason", "IN_PROGRESS"], ["late", "SUBMITTED"],
  ["reset", "IN_PROGRESS"], ["cancelled", "CANCELLED"], ["open", "IN_PROGRESS"],
];

describe.skipIf(!url)("inspecting before the cleaner submits (database)", () => {
  beforeAll(async () => {
    if (new URL(url!).hostname !== "127.0.0.1" || new URL(url!).port !== "55439") throw Error("Dedicated loopback fixture database required");
    m.client = new PrismaClient({ datasources: { db: { url } } });
    m.session.mockResolvedValue({ user: { id: id("qa"), role: "QA_INSPECTOR", heldRoles: ["QA_INSPECTOR"] } });
    await m.client.user.createMany({ data: [
      { id: id("qa"), email: `${id("qa")}@test.local`, role: "QA_INSPECTOR", name: "Ins Pector" },
      { id: id("cl"), email: `${id("cl")}@test.local`, role: "CLEANER", name: "Cleaner" },
    ] });
    await m.client.client.create({ data: { id: id("client"), name: `${tag} client` } });
    await m.client.property.create({ data: { id: id("prop"), clientId: id("client"), name: `${tag} prop`, address: "1 St", suburb: "Bondi" } });
    await m.client.qaFormTemplate.create({ data: {
      id: id("tpl"), name: `${tag} template`, serviceType: "AIRBNB_TURNOVER",
      schema: { sections: [{ id: "s", title: "Rooms", fields: [{ id: "floor", type: "radio", label: "Floor", options: ["Pass", "Minor issues", "Fail"], required: true, scoring: { max: 2 } }] }] },
    } });
    for (const [name, status] of JOBS) {
      await m.client.job.create({ data: {
        id: id(name), jobNumber: id(`J-${name}`), propertyId: id("prop"), jobType: "AIRBNB_TURNOVER", scheduledDate: new Date(), status,
        assignments: { create: { userId: id("cl"), isPrimary: true } },
        qaAssignments: { create: { id: id(`as-${name}`), assignedToId: id("qa"), status: QaAssignmentStatus.ASSIGNED } },
      } });
    }
  });

  afterAll(async () => {
    if (!m.client) return;
    const jobId = { startsWith: tag };
    await m.client.auditLog.deleteMany({ where: { userId: { startsWith: tag } } });
    await m.client.notification.deleteMany({ where: { userId: { startsWith: tag } } });
    await m.client.qaFormSubmission.deleteMany({ where: { jobId } });
    await m.client.qaIssue.deleteMany({ where: { jobId } });
    await m.client.qAReview.deleteMany({ where: { jobId } });
    await m.client.qaAssignment.deleteMany({ where: { jobId } });
    await m.client.jobAssignment.deleteMany({ where: { jobId } });
    await m.client.job.deleteMany({ where: { id: jobId } });
    await m.client.qaFormTemplate.deleteMany({ where: { id: jobId } });
    await m.client.property.deleteMany({ where: { id: jobId } });
    await m.client.client.deleteMany({ where: { id: jobId } });
    await m.client.user.deleteMany({ where: { id: jobId } });
    await m.client.$disconnect();
  });

  it("starts with a reason, submits, and leaves the clean open for the cleaner", async () => {
    expect((await start("pass")).status).toBe(409);
    expect((await start("pass", REASON)).status).toBe(200);
    const response = await send("pass", "Pass");
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(body).toMatchObject({ inspectedEarly: true, reportPending: false });
    expect(await jobOf("pass")).toMatchObject({ status: "IN_PROGRESS", completedAt: null });
    expect(m.report).not.toHaveBeenCalled();
    const [review] = await reviewsOf("pass");
    expect(review).toMatchObject({ kind: "QA", passed: true });
    expect(readEarlyInspectionMark(review.flags)).toMatchObject({ jobStatus: "IN_PROGRESS", reworkRequested: false });
    expect((await m.client.qaAssignment.findUniqueOrThrow({ where: { id: id("as-pass") } })).status).toBe("COMPLETED");
  });

  it("does not let a later score recompute close the open clean", async () => {
    expect(await recomputeJobQaOutcome(id("pass"))).toBeNull();
    expect((await jobOf("pass")).status).toBe("IN_PROGRESS");
  });

  it("applies the pass once, when the cleaner submits", async () => {
    expect(await cleanerSubmits("pass")).toBe("COMPLETED");
    expect((await jobOf("pass")).completedAt).not.toBeNull();
    expect(await reviewsOf("pass")).toHaveLength(1);
    expect(await m.client.auditLog.count({ where: { jobId: id("pass"), action: "QA_EARLY_RESULT_APPLIED" } })).toBe(1);
    // Put back and submitted again: the old result must not settle a second time.
    expect(await cleanerSubmits("pass")).toBeNull();
    expect((await jobOf("pass")).status).toBe("SUBMITTED");
  });

  it("holds a failed early inspection for the office after the cleaner submits", async () => {
    await start("fail", REASON);
    expect((await send("fail", "Fail")).status).toBe(200);
    expect((await jobOf("fail")).status).toBe("PAUSED");
    expect(await cleanerSubmits("fail")).toBe("QA_REVIEW");
    expect((await jobOf("fail")).completedAt).toBeNull();
  });

  it("asks for the reason when the inspection was never started early", async () => {
    const response = await send("noreason", "Pass");
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "INSPECTION_REASON_REQUIRED" });
    expect(await reviewsOf("noreason")).toHaveLength(0);
  });

  it("records the reason on a visit already opened by check-in", async () => {
    await m.client.qaAssignment.update({ where: { id: id("as-open") }, data: { status: "IN_PROGRESS", pickedUpById: id("qa"), pickedUpAt: new Date() } });
    expect((await start("open", REASON)).status).toBe(200);
    expect((await m.client.qaAssignment.findUniqueOrThrow({ where: { id: id("as-open") } })).earlyStartReason).toBe(REASON);
    expect((await send("open", "Pass")).status).toBe(200);
  });

  it("keeps the normal path unchanged for a submitted job", async () => {
    expect((await start("late")).status).toBe(200);
    expect(await (await send("late", "Pass")).json()).toMatchObject({ inspectedEarly: false });
    expect((await jobOf("late")).status).toBe("COMPLETED");
    expect(readEarlyInspectionMark((await reviewsOf("late"))[0].flags)).toBeNull();
  });

  it("does not carry an early result across a job reset", async () => {
    await start("reset", REASON);
    await send("reset", "Pass");
    await m.client.$transaction((tx) => retireEarlyInspection(tx, id("reset")));
    expect(await cleanerSubmits("reset")).toBeNull();
    expect((await jobOf("reset")).status).toBe("SUBMITTED");
  });

  it("refuses a cancelled job even with a reason", async () => {
    expect((await start("cancelled", REASON)).status).toBe(409);
    expect(await reviewsOf("cancelled")).toHaveLength(0);
  });
});

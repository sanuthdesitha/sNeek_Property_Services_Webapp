// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Started jobs through the cleaner invoice routes, the claim and the
 * mark-paid step (owner request 2026-12-20).
 */

const m = vi.hoisted(() => ({
  data: vi.fn(),
  claim: vi.fn(),
  update: vi.fn(),
  send: vi.fn(),
  pdf: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ db: { cleanerInvoiceSubmission: { updateMany: m.update } } }));
vi.mock("@/lib/settings", () => ({ getAppSettings: async () => ({ accountsEmail: "accounts@example.test" }) }));
vi.mock("@/lib/notifications/email", () => ({ sendEmailDetailed: m.send }));
vi.mock("@/lib/email-templates", () => ({ renderEmailTemplate: () => ({ subject: "Invoice", html: "" }) }));
vi.mock("@/lib/cleaner/invoice", () => ({
  getCleanerInvoiceData: m.data,
  buildCleanerInvoiceHtml: () => "invoice",
  renderCleanerInvoicePdf: m.pdf,
}));
vi.mock("@/lib/profile/completeness", () => ({
  invoicePayeeMissingFields: () => [],
  invoicePayeeProfileHref: () => "/profile",
}));
vi.mock("@/lib/invoicing/access", () => ({
  requireInvoicePayeeSession: async () => ({ user: { id: "cleaner", role: "CLEANER" } }),
  adaptInvoiceEmailForPayee: (_role: unknown, template: unknown) => template,
  invoiceErrorMessage: (message: unknown) => message,
  invoiceErrorStatus: () => 400,
  invoiceFileStem: () => "cleaner",
}));
vi.mock("@/lib/cleaner/invoice-claim", () => ({ claimCleanerInvoice: m.claim }));

import { POST as sendInvoice } from "@/app/api/cleaner/invoice/send/route";
import { GET as previewGet, POST as previewPost } from "@/app/api/cleaner/invoice/preview/route";
import { POST as downloadPost } from "@/app/api/cleaner/invoice/download/route";

function invoiceData() {
  return {
    cleanerName: "Test",
    start: new Date("2026-12-01T00:00:00Z"),
    end: new Date("2026-12-14T00:00:00Z"),
    rows: [
      { jobId: "done", date: "2026-12-10", property: "Wattle St", jobName: "Wattle St - CLEAN", baseAmount: 100, amount: 100, workState: "FINISHED", alreadyPaidBase: 0 },
      { jobId: "running", date: "2026-12-12", property: "Harbour View", jobName: "Harbour View - CLEAN", baseAmount: 46.67, amount: 56.67, workState: "STARTED", alreadyPaidBase: 0 },
      { jobId: "balance", date: "2026-12-13", property: "Hill Rd", jobName: "Hill Rd - CLEAN", baseAmount: 60, amount: 60, workState: "FINISHED", alreadyPaidBase: 40 },
    ],
    partJobs: { running: { paidBase: 46.67, hours: 1.33, state: "STARTED" } },
    extraLineRows: [],
    qaInspectionRows: [],
    transportAllowanceRows: [],
    expenseRows: [],
    shoppingTimeRows: [],
    includedQaAssignmentIds: [],
    includedAdjustmentIds: [],
    claimableAllowanceDays: [],
    estimatedPay: 216.67,
    hours: 4,
    pendingAdjustmentCount: 0,
  };
}

function post(handler: (req: never) => Promise<Response>, body: Record<string, unknown>) {
  return handler(new Request("http://localhost/invoice", { method: "POST", body: JSON.stringify(body) }) as never);
}

beforeEach(() => {
  vi.resetAllMocks();
  m.data.mockResolvedValue(invoiceData());
  m.claim.mockResolvedValue({ id: "receipt", invoiceNumber: "CL-1", status: "SENDING", reused: false });
  m.pdf.mockResolvedValue(Buffer.from("pdf"));
  m.send.mockResolvedValue({ ok: true });
  m.update.mockResolvedValue({ count: 1 });
});

describe("started work is offered only to the screen that asks for it", () => {
  it("keeps to finished jobs for a screen that does not ask (the older invoice page)", async () => {
    await previewGet(new Request("http://localhost/preview") as never);
    await post(previewPost, {});
    await post(downloadPost, {});
    await post(sendInvoice, { confirmEmail: true });
    expect(m.data).toHaveBeenCalledTimes(4);
    for (const call of m.data.mock.calls) expect(call[0].includeStartedJobs).not.toBe(true);
  });

  it("the first preview includes started jobs when asked, and adds no paused job", async () => {
    await previewGet(new Request("http://localhost/preview?includeStartedJobs=true") as never);
    expect(m.data.mock.calls[0][0]).toMatchObject({ userId: "cleaner", includeStartedJobs: true });
    expect(m.data.mock.calls[0][0].includedPausedJobIds).toBeUndefined();
  });

  it("the preview passes on the paused jobs the cleaner ticked", async () => {
    await post(previewPost, { includeStartedJobs: true, includedPausedJobIds: ["paused-1"] });
    expect(m.data.mock.calls[0][0]).toMatchObject({ includeStartedJobs: true, includedPausedJobIds: ["paused-1"] });
  });

  it("the PDF is built from the same choice as the preview", async () => {
    const response = await post(downloadPost, { includeStartedJobs: true, includedPausedJobIds: ["paused-1"] });
    expect(response.status).toBe(200);
    expect(m.data.mock.calls[0][0]).toMatchObject({ includeStartedJobs: true, includedPausedJobIds: ["paused-1"] });
  });

  it("refuses a paused-job choice that is not a list of ids", async () => {
    const response = await post(previewPost, { includeStartedJobs: true, includedPausedJobIds: "paused-1" });
    expect(response.status).toBe(400);
    expect(m.data).not.toHaveBeenCalled();
  });
});

describe("sending an invoice with a started job", () => {
  const send = () => post(sendInvoice, { confirmEmail: true, requestId: "00000000-0000-4000-8000-000000000001", includeStartedJobs: true, includedPausedJobIds: ["paused-1"] });

  it("sends with an unfinished job on it: the notice never blocks sending", async () => {
    const response = await send();
    expect(response.status).toBe(200);
    expect(m.send).toHaveBeenCalledOnce();
    expect(m.data.mock.calls[0][0]).toMatchObject({ includeStartedJobs: true, includedPausedJobIds: ["paused-1"] });
  });

  it("keeps every job in the job list and records the part payment beside it", async () => {
    await send();
    const lineData = m.claim.mock.calls[0][0].lineData;
    expect(lineData.jobIds).toEqual(["done", "running", "balance"]);
    expect(lineData.partJobs).toEqual({ running: { paidBase: 46.67, hours: 1.33, state: "STARTED" } });
  });

  it("marks only the unfinished job's line, with the extras folded into it", async () => {
    await send();
    const lines = m.claim.mock.calls[0][0].lineData.lines;
    expect(lines[0].partJobId).toBeUndefined();
    expect(lines[1]).toMatchObject({ partJobId: "running", partExtras: 10, unitAmount: 56.67 });
    expect(lines[2].partJobId).toBeUndefined();
  });

  it("says on the bill line that the job is not finished, or that it is a balance", async () => {
    await send();
    const lines = m.claim.mock.calls[0][0].lineData.lines;
    expect(lines[0].description).not.toContain("not finished");
    expect(lines[1].description).toContain("Started, not finished: time recorded so far");
    expect(lines[2].description).toContain("Balance of this job, less $40.00 already invoiced");
  });
});

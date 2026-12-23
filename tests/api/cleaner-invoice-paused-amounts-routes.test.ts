// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The cleaner's own amount for a paused job (owner request 2026-12-23),
 * through the preview, download and send routes.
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
vi.mock("@/lib/invoicing/access", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/invoicing/access")>();
  return {
    ...actual,
    requireInvoicePayeeSession: async () => ({ user: { id: "cleaner", role: "CLEANER" } }),
  };
});
vi.mock("@/lib/cleaner/invoice-claim", () => ({ claimCleanerInvoice: m.claim }));

import { POST as sendInvoice } from "@/app/api/cleaner/invoice/send/route";
import { POST as previewPost } from "@/app/api/cleaner/invoice/preview/route";
import { POST as downloadPost } from "@/app/api/cleaner/invoice/download/route";

function invoiceData() {
  return {
    cleanerName: "Test",
    start: new Date("2026-12-01T00:00:00Z"),
    end: new Date("2026-12-14T00:00:00Z"),
    rows: [
      {
        jobId: "paused-1",
        date: "2026-12-12",
        property: "Harbour View",
        jobName: "Harbour View - CLEAN",
        baseAmount: 35.5,
        amount: 35.5,
        workState: "PAUSED",
        officePayRule: "ASSIGNED_HOURS",
        officeBaseAmount: 100,
      },
    ],
    partJobs: { "paused-1": { paidBase: 35.5, hours: 2, state: "PAUSED", officeBase: 100 } },
    extraLineRows: [],
    qaInspectionRows: [],
    transportAllowanceRows: [],
    expenseRows: [],
    shoppingTimeRows: [],
    includedQaAssignmentIds: [],
    includedAdjustmentIds: [],
    claimableAllowanceDays: [],
    estimatedPay: 35.5,
    hours: 2,
    pendingAdjustmentCount: 0,
  };
}

function post(handler: (req: never) => Promise<Response>, body: Record<string, unknown>) {
  return handler(new Request("http://localhost/invoice", { method: "POST", body: JSON.stringify(body) }) as never);
}

const choice = { includeStartedJobs: true, includedPausedJobIds: ["paused-1"], pausedJobAmounts: { "paused-1": 35.5 } };

beforeEach(() => {
  vi.resetAllMocks();
  m.data.mockResolvedValue(invoiceData());
  m.claim.mockResolvedValue({ id: "receipt", invoiceNumber: "CL-1", status: "SENDING", reused: false });
  m.pdf.mockResolvedValue(Buffer.from("pdf"));
  m.send.mockResolvedValue({ ok: true });
  m.update.mockResolvedValue({ count: 1 });
});

describe("the cleaner's amount reaches the invoice builder", () => {
  it("the preview, the PDF and the send all pass on the same amounts", async () => {
    await post(previewPost, choice);
    await post(downloadPost, choice);
    await post(sendInvoice, { ...choice, confirmEmail: true, requestId: "00000000-0000-4000-8000-000000000002" });
    expect(m.data).toHaveBeenCalledTimes(3);
    for (const call of m.data.mock.calls) expect(call[0]).toMatchObject({ pausedJobAmounts: { "paused-1": 35.5 } });
  });

  it("refuses an amount that is not a number before building anything", async () => {
    const response = await post(previewPost, { ...choice, pausedJobAmounts: { "paused-1": "35" } });
    expect(response.status).toBe(400);
    expect(m.data).not.toHaveBeenCalled();
  });

  it("answers 400 with the builder's words when the amount is above the office's figure", async () => {
    m.data.mockRejectedValue(new Error("The amount for Harbour View (12/12/2026) is more than the office's figure of $100.00. Enter $100.00 or less."));
    for (const handler of [previewPost, downloadPost]) {
      const response = await post(handler, { ...choice, pausedJobAmounts: { "paused-1": 120 } });
      expect(response.status).toBe(400);
      expect((await response.json()).error).toContain("more than the office's figure of $100.00");
    }
    const sent = await post(sendInvoice, { ...choice, pausedJobAmounts: { "paused-1": 120 }, confirmEmail: true });
    expect(sent.status).toBe(400);
    expect(m.claim).not.toHaveBeenCalled();
    expect(m.send).not.toHaveBeenCalled();
  });
});

describe("sending a paused job with the cleaner's amount", () => {
  it("stores the cleaner's amount on the line and the office's figure beside it", async () => {
    const response = await post(sendInvoice, { ...choice, confirmEmail: true, requestId: "00000000-0000-4000-8000-000000000003" });
    expect(response.status).toBe(200);
    const lineData = m.claim.mock.calls[0][0].lineData;
    expect(lineData.partJobs).toEqual({ "paused-1": { paidBase: 35.5, hours: 2, state: "PAUSED", officeBase: 100 } });
    expect(lineData.lines[0]).toMatchObject({ partJobId: "paused-1", unitAmount: 35.5 });
    expect(lineData.lines[0].description).toContain("Paused, not finished: amount set by the payee (office figure $100.00)");
  });
});

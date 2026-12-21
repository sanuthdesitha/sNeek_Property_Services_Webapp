import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { LaundryInvoiceSend } from "@/components/v2/laundry/laundry-invoice-send";
import { LaundryInvoicesOffice } from "@/components/v2/admin/finance/laundry/laundry-invoices-office";
import { bagWords, laundryDayRange } from "@/components/v2/laundry/laundry-day-range";
import { laundryTodayRow } from "@/components/v2/admin/finance/today/money-today";
import type { LaundryInvoiceDraft, OfficeLaundryInvoiceDetail } from "@/lib/laundry/laundry-invoices";

vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));
const nav = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: nav.refresh, push: vi.fn() }) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function json(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
}

const DRAFT: LaundryInvoiceDraft = {
  startDay: "2026-12-01",
  endDay: "2026-12-14",
  todayKey: "2026-12-21",
  summary: {
    billable: [
      { taskId: "t1", propertyId: "p1", propertyName: "Harbour View", droppedAt: "2026-12-02T00:00:00.000Z", bagCount: 6, price: 84 },
      { taskId: "t2", propertyId: "p1", propertyName: "Harbour View", droppedAt: "2026-12-05T00:00:00.000Z", bagCount: null, price: 84 },
    ],
    unpriced: [{ taskId: "t3", propertyId: "p2", propertyName: "Marina Loft", droppedAt: "2026-12-06T00:00:00.000Z", bagCount: 2, price: null }],
    groups: [{ propertyId: "p1", propertyName: "Harbour View", runs: 2, bags: 6, runsWithoutBagCount: 1, amount: 168 }],
    total: 168,
    bags: 6,
    runsWithoutBagCount: 1,
  },
  notReturned: { runs: 1, bags: 2, runsWithoutBagCount: 0 },
  sent: [
    { id: "i1", invoiceNumber: "LN-0031", periodStartDay: "2026-11-17", periodEndDay: "2026-11-30", status: "RETURNED", totalAmount: 392, runCount: 9, submittedAt: "2026-12-01T00:00:00.000Z", returnNote: "Kirra shows 16 bags", returnedAt: "2026-12-02T00:00:00.000Z", paidDay: null },
  ],
};

describe("laundry portal invoice", () => {
  it("shows the returns by property, what is left out and why, and the sent list with the office note", async () => {
    vi.stubGlobal("fetch", vi.fn(() => json(DRAFT)));
    render(<LaundryInvoiceSend />);
    expect(await screen.findByText("1 to 14 December 2026")).toBeInTheDocument();
    expect(screen.getByText("6 bags, 1 return with no bag count · 2 returns")).toBeInTheDocument();
    expect(screen.getAllByText("$168.00").length).toBeGreaterThan(0);
    expect(screen.getByText("1 return with no price recorded")).toBeInTheDocument();
    expect(screen.getByText("1 pickup not returned yet")).toBeInTheDocument();
    expect(screen.getByText("Kirra shows 16 bags")).toBeInTheDocument();
    expect(screen.getByText("Sent back")).toBeInTheDocument();
  });

  it("asks to confirm, keeps the request key through a failed send and sends the runs it showed", async () => {
    const calls: Array<{ method: string; body?: Record<string, unknown> }> = [];
    let attempt = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init?: RequestInit) => {
        if (init?.method === "POST") {
          calls.push({ method: "POST", body: JSON.parse(String(init.body)) });
          attempt += 1;
          if (attempt === 1) return Promise.reject(new Error("offline"));
          return json({ invoice: { ...DRAFT.sent[0], id: "i2", invoiceNumber: "LN-0032", status: "SUBMITTED", totalAmount: 168, periodStartDay: "2026-12-01", periodEndDay: "2026-12-14" } }, 201);
        }
        return json(DRAFT);
      }),
    );
    render(<LaundryInvoiceSend />);
    fireEvent.click(await screen.findByRole("button", { name: "Review and send" }));
    fireEvent.click(screen.getByRole("button", { name: "Send to the office" }));
    expect(await screen.findByText("The invoice was not sent. Nothing was saved; try again.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Send again" }));
    expect(await screen.findByText("LN-0032 sent to the office")).toBeInTheDocument();
    expect(calls).toHaveLength(2);
    expect(calls[0].body).toMatchObject({ startDay: "2026-12-01", endDay: "2026-12-14", taskIds: ["t1", "t2"], expectedTotal: 168 });
    expect(calls[1].body?.requestKey).toBe(calls[0].body?.requestKey);
  });

  it("offers to check again when the runs changed, and never shows an empty invoice on a failed read", async () => {
    let posted = false;
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init?: RequestInit) => {
        if (init?.method === "POST") {
          posted = true;
          return json({ error: "The runs changed since you checked." }, 409);
        }
        return posted ? json({ error: "Down" }, 500) : json(DRAFT);
      }),
    );
    render(<LaundryInvoiceSend />);
    fireEvent.click(await screen.findByRole("button", { name: "Review and send" }));
    fireEvent.click(screen.getByRole("button", { name: "Send to the office" }));
    fireEvent.click(await screen.findByRole("button", { name: "Check again" }));
    expect(await screen.findByText("Down")).toBeInTheDocument();
    expect(screen.queryByText("Invoice total")).not.toBeInTheDocument();
  });

  it("shows no total when there is nothing to invoice, and offers no send", async () => {
    const empty = { ...DRAFT, summary: { ...DRAFT.summary, billable: [], groups: [], total: 0, bags: 0, runsWithoutBagCount: 0 } };
    vi.stubGlobal("fetch", vi.fn(() => json(empty)));
    render(<LaundryInvoiceSend />);
    expect(await screen.findByText("No returns with a price in this period, so there is nothing to invoice.")).toBeInTheDocument();
    expect(screen.queryByText("Invoice total")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Review and send" })).not.toBeInTheDocument();
  });
});

const DETAIL: OfficeLaundryInvoiceDetail = {
  id: "i9",
  invoiceNumber: "LN-0032",
  periodStartDay: "2026-12-08",
  periodEndDay: "2026-12-14",
  status: "SUBMITTED",
  totalAmount: 860,
  runCount: 2,
  submittedAt: "2026-12-15T01:00:00.000Z",
  returnNote: null,
  returnedAt: null,
  paidDay: null,
  senderName: "Fresh Fold Laundry",
  bagCount: 43,
  runsWithoutBagCount: 0,
  approvedWithMismatch: false,
  paymentReference: null,
  mismatchCount: 1,
  lines: [
    { id: "l1", taskId: "t1", propertyName: "Kirra Beach House", droppedAt: "2026-12-09T01:00:00.000Z", bagCount: 18, amount: 360, differences: ["BAGS_CHANGED"] },
    { id: "l2", taskId: "t2", propertyName: "Bondi Studio", droppedAt: "2026-12-10T01:00:00.000Z", bagCount: 14, amount: 500, differences: [] },
  ],
};

const LIST = {
  figures: { toCheck: { count: 1, amount: 860 }, approvedNotPaid: { count: 0, amount: 0 }, sentBack: 0, paidThisMonth: { count: 0, amount: 0 } },
  rows: [{ ...DETAIL, lines: undefined }],
};

describe("office laundry invoices", () => {
  it("checks a line against our records and asks the administrator to confirm before approving a mismatch", async () => {
    const patches: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        if (init?.method === "PATCH") {
          patches.push(JSON.parse(String(init.body)));
          return json({ status: "APPROVED" });
        }
        return url.includes("/i9") ? json(DETAIL) : json(LIST);
      }),
    );
    render(<LaundryInvoicesOffice filter="SUBMITTED" isAdmin />);
    fireEvent.click(await screen.findByRole("button", { name: "Check LN-0032" }));
    expect(await screen.findByText("The bag count changed since it was sent")).toBeInTheDocument();
    const approve = screen.getByRole("button", { name: "Approve $860.00" });
    expect(approve).toBeDisabled();
    fireEvent.click(screen.getByLabelText("Approve anyway: I checked the returns that do not match."));
    fireEvent.click(approve);
    await waitFor(() => expect(patches).toEqual([{ action: "approve", expectedStatus: "SUBMITTED", confirmMismatch: true }]));
    // The tab count and the Today row are re-read after a decision.
    await waitFor(() => expect(nav.refresh).toHaveBeenCalled());
  });

  it("lets an operations manager send back with a note but not approve, and keeps the note when sending fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        if (init?.method === "PATCH") return json({ error: "This invoice has moved on." }, 409);
        return url.includes("/i9") ? json(DETAIL) : json(LIST);
      }),
    );
    render(<LaundryInvoicesOffice filter="SUBMITTED" isAdmin={false} />);
    fireEvent.click(await screen.findByRole("button", { name: "Check LN-0032" }));
    await screen.findByText("Kirra Beach House");
    expect(screen.queryByRole("button", { name: /Approve/ })).not.toBeInTheDocument();
    const sendBack = screen.getByRole("button", { name: "Send back" });
    expect(sendBack).toBeDisabled();
    const note = screen.getByLabelText("Note to the laundry (needed to send back)");
    fireEvent.change(note, { target: { value: "Kirra shows 16 bags" } });
    fireEvent.click(sendBack);
    expect(await screen.findByText("This invoice has moved on.")).toBeInTheDocument();
    expect(note).toHaveValue("Kirra shows 16 bags");
  });

  it("shows the four figures and a failed read as a failure, not as nothing to check", async () => {
    vi.stubGlobal("fetch", vi.fn(() => json(LIST)));
    render(<LaundryInvoicesOffice filter="SUBMITTED" isAdmin />);
    const figures = await screen.findByRole("region", { name: "Laundry invoice figures" });
    expect(within(figures).getByText("1 invoice sent by the laundry")).toBeInTheDocument();
    cleanup();
    vi.stubGlobal("fetch", vi.fn(() => json({ error: "Could not load laundry invoices." }, 500)));
    render(<LaundryInvoicesOffice filter="SUBMITTED" isAdmin />);
    expect(await screen.findByText("Could not load laundry invoices.")).toBeInTheDocument();
    expect(screen.queryByText("No laundry invoices are waiting to be checked.")).not.toBeInTheDocument();
  });
});

describe("laundry invoice words", () => {
  it("words calendar days without shifting them and never counts unknown bags as zero", () => {
    expect(laundryDayRange("2026-12-08", "2026-12-14")).toBe("8 to 14 Dec");
    expect(laundryDayRange("2026-11-24", "2026-12-02")).toBe("24 Nov to 2 Dec");
    expect(laundryDayRange("2026-12-30", "2027-01-02")).toBe("30 Dec 2026 to 2 Jan 2027");
    expect(bagWords(4, 0)).toBe("4 bags");
    expect(bagWords(1, 2)).toBe("1 bag, 2 returns with no bag count");
  });

  it("adds the Today row only when invoices are waiting", () => {
    expect(laundryTodayRow(null)).toBeNull();
    expect(laundryTodayRow({ state: "failed" })).toBeNull();
    expect(laundryTodayRow({ state: "ok", count: 0, amount: 0 })).toBeNull();
    expect(laundryTodayRow({ state: "ok", count: 2, amount: 900 })).toMatchObject({ title: "Laundry invoices to check", href: "/v2/admin/finance?tab=laundry-invoices&stage=SUBMITTED" });
  });
});

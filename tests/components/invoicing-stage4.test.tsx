import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ToPayCard } from "@/components/v2/client/money/to-pay-card";
import { InvoiceCleanList } from "@/components/v2/client/money/invoice-breakdown";
import { ReadyToBillPanel, readyDayRange } from "@/components/v2/admin/finance/invoices/ready-to-bill-panel";
import { InvoiceStats } from "@/components/v2/admin/finance/invoices/invoice-stats";
import { jobCountLabel } from "@/components/v2/admin/finance/invoices/invoice-columns";
import type { ClientMoneyRow, ClientMoneyToPay } from "@/lib/billing/client-portal-money";
import type { ClientInvoiceBreakdown } from "@/lib/billing/client-invoice-breakdown";

vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const PRIMARY = {
  id: "inv1", invoiceNumber: "INV-0042", state: "OVERDUE", totalAmount: 880, owing: 880, payable: true, dueDay: "2026-12-11", dueProvisional: false,
  paidOn: null, periodStart: null, periodEnd: null, createdAt: new Date("2026-11-27T00:00:00Z"), cleanLineCount: 6, otherLineCount: 1,
} as unknown as ClientMoneyRow;

const TO_PAY: ClientMoneyToPay = { total: 3370, primary: PRIMARY, outstandingCount: 2, overdueCount: 1, overdueTotal: 880 };

const BREAKDOWN: ClientInvoiceBreakdown = {
  invoiceId: "inv1",
  groups: [
    { key: "p1", label: "Kirra Beach House", cleans: 4, otherItems: 0, amount: 520 },
    { key: "other", label: "Other charges", cleans: 0, otherItems: 1, amount: 280 },
  ],
  subtotal: 800, gst: 80, total: 880, cleans: 4,
  cleanList: [{ jobId: "j1", propertyName: "Kirra Beach House", day: "2026-12-03" }],
};

describe("client To pay card", () => {
  it("shows what is owed, what is overdue and what the first invoice is made of", () => {
    render(<ToPayCard toPay={TO_PAY} breakdown={BREAKDOWN} canDownload askHref="/v2/client/messages" />);
    expect(screen.getByText("$3,370.00")).toBeInTheDocument();
    expect(screen.getByText("2 invoices to pay. $880.00 is overdue.")).toBeInTheDocument();
    const parts = within(screen.getByLabelText("What INV-0042 is made of"));
    expect(parts.getByText("Kirra Beach House").closest("div")).toHaveTextContent("Kirra Beach House · 4 cleans$520.00");
    expect(parts.getByText("GST").closest("div")).toHaveTextContent("$80.00");
    expect(parts.getByText("Total, GST included").closest("div")).toHaveTextContent("$880.00");
    expect(screen.getByRole("link", { name: "Download PDF" })).toHaveAttribute("href", "/api/client/invoices/inv1/pdf");
    expect(screen.getByRole("link", { name: "See the 4 cleans on this invoice" })).toHaveAttribute("href", "/v2/client/finance/invoices/inv1");
    expect(screen.getByRole("link", { name: "Ask about this invoice" })).toHaveAttribute("href", "/v2/client/messages");
  });

  it("offers no download or question link to someone who may not use them, and no parts from another invoice", () => {
    render(<ToPayCard toPay={TO_PAY} breakdown={{ ...BREAKDOWN, invoiceId: "other" }} />);
    expect(screen.queryByRole("link", { name: "Download PDF" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Ask about this invoice" })).toBeNull();
    expect(screen.queryByLabelText("What INV-0042 is made of")).toBeNull();
    expect(screen.getByRole("link", { name: "Open this invoice" })).toBeInTheDocument();
  });

  it("says the detail is on the PDF when the lines do not match the total", () => {
    render(<ToPayCard toPay={TO_PAY} breakdown={{ ...BREAKDOWN, groups: null }} />);
    expect(screen.getByText("The line by line detail is on the invoice PDF.")).toBeInTheDocument();
    expect(screen.queryByText("Kirra Beach House")).toBeNull();
  });

  it("links a clean to its page only when the portal shows jobs", () => {
    const { rerender } = render(<InvoiceCleanList cleans={BREAKDOWN.cleanList} linkToJobs />);
    expect(screen.getByRole("link", { name: "See the clean at Kirra Beach House on 3 Dec" })).toHaveAttribute("href", "/v2/client/jobs/j1");
    rerender(<InvoiceCleanList cleans={BREAKDOWN.cleanList} linkToJobs={false} />);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("Kirra Beach House")).toBeInTheDocument();
  });
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

describe("office Ready to bill by client", () => {
  it("reads nothing until it is opened, then lists each client with a Make invoice link", async () => {
    const fetchMock = vi.fn(async () => json({ byClient: [
      { clientId: "c1", clientName: "Acme Stays", jobs: 6, total: 1320, unratedJobs: 0, firstDay: "2026-12-01", lastDay: "2026-12-14" },
      { clientId: "c 2", clientName: "Bay Homes", jobs: 2, total: 100, unratedJobs: 1, firstDay: null, lastDay: null },
    ] }));
    vi.stubGlobal("fetch", fetchMock);
    render(<ReadyToBillPanel reloadToken={0} />);
    const toggle = screen.getByRole("button", { name: "Ready to bill, by client" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(toggle);
    expect(await screen.findByText("6 finished jobs · 1 to 14 Dec · $1,320.00")).toBeInTheDocument();
    expect(screen.getByText("2 finished jobs · $100.00")).toBeInTheDocument();
    expect(screen.getByText("1 job has no rate")).toBeInTheDocument();
    const links = screen.getAllByRole("link", { name: "Make invoice" });
    expect(links[0]).toHaveAttribute("href", "/v2/admin/finance/invoices/new?kind=jobs&clientId=c1");
    expect(links[1]).toHaveAttribute("href", "/v2/admin/finance/invoices/new?kind=jobs&clientId=c%202");
  });

  it("says the read failed and retries, never an empty list", async () => {
    const fetchMock = vi.fn<() => Promise<Response>>().mockResolvedValueOnce(json({ error: "Forbidden" }, 403)).mockResolvedValueOnce(json({ byClient: [] }));
    vi.stubGlobal("fetch", fetchMock);
    render(<ReadyToBillPanel reloadToken={0} />);
    fireEvent.click(screen.getByRole("button", { name: "Ready to bill, by client" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Forbidden");
    expect(screen.queryByText("No finished jobs are waiting to be invoiced.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("No finished jobs are waiting to be invoiced.")).toBeInTheDocument();
  });

  it("words the day range without shifting the stored day", () => {
    expect(readyDayRange("2026-12-01", "2026-12-14")).toBe("1 to 14 Dec");
    expect(readyDayRange("2026-11-28", "2026-12-04")).toBe("28 Nov to 4 Dec");
    expect(readyDayRange("2026-12-14", "2026-12-14")).toBe("14 Dec");
    expect(readyDayRange(null, "2026-12-14")).toBeNull();
  });
});

describe("office client invoice figures", () => {
  it("shows waiting for payment and overdue apart, and counts started jobs that are not finished", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({
      readyToBill: { total: 0, jobs: 0, clients: 0, unratedJobs: 0, blockedClients: 0 },
      drafts: { count: 0, total: 0, missingRateDrafts: 0, missingRateJobs: 0 },
      outstanding: { count: 3, owing: 4090, overdue: 1, overdueOwing: 880, oldest: null },
      paidThisMonth: { count: 0, total: 0, monthStart: "2026-12-01" },
      invoicedThisMonth: { total: 0, invoiceCount: 0, invoiceTotal: 0, creditNoteCount: 0, creditTotal: 0, monthStart: "2026-12-01" },
      startedNotFinishedJobs: 4,
    })));
    render(<InvoiceStats reloadToken={0} canCreate onCreateDrafts={() => undefined} />);
    await waitFor(() => expect(screen.getByText("Waiting for payment")).toBeInTheDocument());
    expect(screen.getByText("Waiting for payment").parentElement).toHaveTextContent("$4,090.00");
    expect(screen.getByText("Overdue").parentElement).toHaveTextContent("$880.00");
    expect(screen.getByText("Overdue").parentElement).toHaveTextContent("1 invoice");
    expect(screen.getByText(/4 started jobs are not finished\. A job is billed once it is finished/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open Jobs" })).toHaveAttribute("href", "/v2/admin/jobs");
  });

  it("labels the job count under the period", () => {
    expect(jobCountLabel(6)).toBe("6 jobs");
    expect(jobCountLabel(1)).toBe("1 job");
    expect(jobCountLabel(0)).toBeNull();
    expect(jobCountLabel(null)).toBeNull();
  });
});

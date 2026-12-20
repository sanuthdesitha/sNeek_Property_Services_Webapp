import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { MoneyTodayView } from "@/components/v2/admin/finance/today/money-today";
import { ReadyToPayPanel } from "@/components/v2/admin/finance/ready-to-pay-panel";
import { FinanceTabNavV2 } from "@/components/v2/admin/finance-tab-nav";
import type { MoneyToday } from "@/lib/finance/money-today";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const today = (over: Partial<MoneyToday> = {}): MoneyToday => ({
  clients: {
    state: "ok",
    value: {
      owed: { count: 3, amount: 4090 },
      overdue: { count: 1, amount: 880 },
      notDue: { count: 2, amount: 3210 },
      drafts: { count: 2, amount: 3795 },
      readyToBill: { jobs: 14, clients: 3, amount: 3175, unratedJobs: 0 },
      paidThisMonth: { count: 2, amount: 3780, monthStart: "2026-12-01" },
    },
  },
  cleaners: {
    state: "ok",
    value: {
      toCheck: { count: 4, amount: 2731.67, unfinishedJobs: 4 },
      toPay: { count: 6, amount: 2412.5 },
      paidClaims: { count: 0, amount: 0 },
    },
  },
  payChanges: { state: "ok", value: { payRequests: { count: 1, amount: 52.5 }, timeRequests: 1 } },
  ...over,
});

describe("Invoices and payments, Today", () => {
  it("shows the queue with amounts and a link to each filtered list", () => {
    render(<MoneyTodayView today={today()} canOpenPayRuns notSent={null} />);
    const queue = screen.getByRole("list", { name: "Needs you today" });
    const rows = within(queue).getAllByRole("listitem");
    expect(rows).toHaveLength(5);
    expect(rows[0]).toHaveTextContent("Client invoice overdue");
    expect(rows[0]).toHaveTextContent("$880.00");
    expect(within(rows[0]).getByRole("link", { name: /See overdue/ })).toHaveAttribute("href", "/v2/admin/finance?tab=invoices&status=overdue");
    expect(rows[1]).toHaveTextContent("4 jobs on them are not finished.");
    expect(within(rows[1]).getByRole("link", { name: /Check invoices/ })).toHaveAttribute(
      "href",
      "/v2/admin/finance?tab=cleaner-invoices&view=submitted&status=SUBMITTED",
    );
  });

  it("shows money in and money out from the figures it was given", () => {
    render(<MoneyTodayView today={today()} canOpenPayRuns notSent={null} />);
    expect(screen.getByText("Money in · clients").closest("div")).toHaveTextContent("$4,090.00owed");
    expect(screen.getByRole("link", { name: "Sent, not due yet" }).closest("li")).toHaveTextContent("2 invoices$3,210.00");
    expect(screen.getByRole("link", { name: "Paid in December" }).closest("li")).toHaveTextContent("$3,780.00");
    expect(screen.getByText("Money out · cleaners").closest("div")).toHaveTextContent("$2,412.50to pay");
    expect(screen.getByRole("link", { name: "Cleaner invoices approved" }).closest("li")).toHaveTextContent("6 invoices, not recorded as paid");
    expect(screen.getByRole("link", { name: "Waiting for your check" }).closest("li")).toHaveTextContent("not in the amount to pay");
    expect(screen.getByRole("link", { name: "Open pay runs" })).toHaveAttribute("href", "/v2/admin/finance?tab=payroll");
  });

  it("says which figures could not be read and shows no card or zero for them", () => {
    render(<MoneyTodayView today={today({ clients: { state: "failed" } })} canOpenPayRuns notSent={null} />);
    expect(screen.getByText("Some figures could not be read")).toBeInTheDocument();
    expect(screen.getByText(/The client invoices figures could not be read/)).toBeInTheDocument();
    expect(screen.queryByText("Money in · clients")).not.toBeInTheDocument();
    expect(screen.queryByText("Client invoice overdue")).not.toBeInTheDocument();
    expect(screen.getByText("Money out · cleaners")).toBeInTheDocument();
  });

  it("shows only the client side to a viewer without the payroll pack", () => {
    render(<MoneyTodayView today={today({ cleaners: { state: "hidden" }, payChanges: { state: "hidden" } })} canOpenPayRuns={false} notSent={null} />);
    expect(screen.queryByText("Money out · cleaners")).not.toBeInTheDocument();
    expect(screen.queryByText(/Cleaner invoices to check/)).not.toBeInTheDocument();
    expect(screen.queryByText("Some figures could not be read")).not.toBeInTheDocument();
    expect(screen.getByText("Money in · clients")).toBeInTheDocument();
  });

  it("says nothing is waiting when the queue is empty", () => {
    const empty = today({
      clients: {
        state: "ok",
        value: {
          owed: { count: 0, amount: 0 },
          overdue: { count: 0, amount: 0 },
          notDue: { count: 0, amount: 0 },
          drafts: { count: 0, amount: 0 },
          readyToBill: { jobs: 0, clients: 0, amount: 0, unratedJobs: 0 },
          paidThisMonth: { count: 0, amount: 0, monthStart: "2026-12-01" },
        },
      },
      cleaners: { state: "ok", value: { toCheck: { count: 0, amount: 0, unfinishedJobs: 0 }, toPay: { count: 0, amount: 0 }, paidClaims: { count: 0, amount: 0 } } },
      payChanges: { state: "ok", value: { payRequests: { count: 0, amount: 0 }, timeRequests: 0 } },
    });
    render(<MoneyTodayView today={empty} canOpenPayRuns notSent={null} />);
    expect(screen.getByText("No invoice, payment or pay change is waiting for you.")).toBeInTheDocument();
  });
});

describe("Ready to pay panel", () => {
  const row = { id: "sub1", invoiceNumber: "CI-0042", cleanerName: "Jane Cleaner", periodStart: "2026-12-01T00:00:00.000Z", periodEnd: "2026-12-14T00:00:00.000Z", totalAmount: 310, status: "APPROVED" };

  it("lists approved invoices with the stored total and says pay runs do not read them", () => {
    render(<ReadyToPayPanel data={{ rows: [row], total: { count: 3, amount: 1200 }, toCheck: 2 }} />);
    expect(screen.getByRole("link", { name: "Jane Cleaner" })).toHaveAttribute("href", "/v2/admin/finance/cleaner-invoices/sub1");
    expect(screen.getByText(/CI-0042 · 1 Dec to 14 Dec · Approved/)).toBeInTheDocument();
    expect(screen.getByText("$310.00")).toBeInTheDocument();
    expect(screen.getByText("$1,200.00")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "see all" })).toHaveAttribute("href", "/v2/admin/finance?tab=cleaner-invoices&view=submitted&status=APPROVED");
    expect(screen.getByText(/does not read these\s+invoices/)).toBeInTheDocument();
    expect(screen.getByText(/2 invoices are still to check\. They are not paid until\s+approved\./)).toBeInTheDocument();
  });

  it("says so when nothing is waiting", () => {
    render(<ReadyToPayPanel data={{ rows: [], total: { count: 0, amount: 0 }, toCheck: 0 }} />);
    expect(screen.getByText("No approved cleaner invoice is waiting to be paid.")).toBeInTheDocument();
  });

  it("says the list could not be read instead of showing it empty", () => {
    render(<ReadyToPayPanel data="failed" />);
    expect(screen.getByText("Approved cleaner invoices could not be read")).toBeInTheDocument();
    expect(screen.queryByText("No approved cleaner invoice is waiting to be paid.")).not.toBeInTheDocument();
  });
});

describe("Invoices and payments sections", () => {
  it("offers the same tabs as links and as the phone Section selector, with counts", () => {
    render(<FinanceTabNavV2 active="today" tabs={["today", "invoices", "cleaner-invoices", "overview"]} badges={{ clientToSend: 2, cleanerToReview: 4 }} />);
    const nav = screen.getByRole("navigation", { name: "Invoices and payments sections" });
    expect(within(nav).getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([
      "/v2/admin/finance?tab=today",
      "/v2/admin/finance?tab=invoices",
      "/v2/admin/finance?tab=cleaner-invoices",
      "/v2/admin/finance?tab=overview",
    ]);
    expect(within(nav).getByRole("link", { name: "Today" })).toHaveAttribute("aria-current", "page");
    expect(within(nav).getByRole("link", { name: /Reports/ })).toBeInTheDocument();
    const select = within(nav).getByRole("combobox", { name: "Section" });
    expect(within(select).getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Today",
      "Client invoices (2 to send)",
      "Cleaner invoices (4 to review)",
      "Reports",
    ]);
  });
});

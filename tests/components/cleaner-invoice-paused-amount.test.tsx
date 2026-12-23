/**
 * A paused job's amount (owner request 2026-12-23): the payee sees how the
 * office set the job to be paid and may lower the amount; the office's review
 * shows the office's figure beside a changed amount.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), useSearchParams: () => new URLSearchParams("") }));

import {
  PausedJobAmountField,
  PausedJobsDialog,
  officeFigureOf,
  pausedAmountProblem,
  type PausedAmountRow,
} from "@/components/v2/cleaner/invoice-started-jobs";
import { CleanerInvoiceReviewPage } from "@/components/v2/admin/cleaner-invoices/review/cleaner-invoice-review-page";
import { changedAmountText } from "@/components/v2/admin/cleaner-invoices/review/unfinished-jobs";
import { cleanerInvoiceStages, type CleanerInvoiceReview } from "@/lib/cleaner/invoice-review";
import type { CleanerLineWork } from "@/lib/cleaner/invoice-review-extras";

afterEach(() => cleanup());

const hoursRow: PausedAmountRow = { jobId: "p1", jobName: "Harbour View - CLEAN", hours: 2, baseAmount: 100, officePayRule: "ASSIGNED_HOURS" };

function renderField(row: PausedAmountRow, value = "") {
  const onChange = vi.fn();
  const onApply = vi.fn();
  render(<PausedJobAmountField row={row} value={value} onChange={onChange} onApply={onApply} />);
  return { onChange, onApply, input: screen.getByLabelText("Amount for this work ($)") };
}

describe("the amount field on a paused job", () => {
  it("says how the office pays the job and its figure", () => {
    renderField(hoursRow);
    expect(screen.getByText(/Pay hours set by the office · office figure/)).toBeVisible();
    expect(screen.getByText("$100.00")).toBeVisible();
    expect(screen.getByText(/for 2.00 h/)).toBeVisible();
    expect(screen.getByText(/Empty uses the office's figure/)).toBeVisible();
  });

  it("shows no hours for a fixed pay", () => {
    renderField({ ...hoursRow, officePayRule: "FIXED_PAY", baseAmount: 80 });
    expect(screen.getByText(/Fixed pay set by the office · office figure/)).toBeVisible();
    expect(screen.queryByText(/ h$/)).toBeNull();
  });

  it("names clocked time when the office set no pay hours", () => {
    renderField({ ...hoursRow, officePayRule: "CLOCKED_TIME", hours: 1.5, baseAmount: 75 });
    expect(screen.getByText(/Clocked time \(the office set no pay hours\)/)).toBeVisible();
  });

  it("passes typing up and applies a valid amount when the field is left or Enter is pressed", () => {
    const { onChange, onApply, input } = renderField(hoursRow, "60");
    fireEvent.change(input, { target: { value: "55" } });
    expect(onChange).toHaveBeenCalledWith("55");
    fireEvent.blur(input);
    expect(onApply).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onApply).toHaveBeenCalledTimes(2);
  });

  it("says an amount above the office's figure is too much and does not apply it", () => {
    const { onApply, input } = renderField(hoursRow, "120");
    expect(screen.getByText("Up to $100.00, the office's figure.")).toBeVisible();
    expect(input).toHaveAttribute("aria-invalid", "true");
    fireEvent.blur(input);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onApply).not.toHaveBeenCalled();
  });

  it("says a zero amount is not accepted", () => {
    const { onApply, input } = renderField(hoursRow, "0");
    expect(screen.getByText("Enter an amount above $0.00, or leave the job out.")).toBeVisible();
    fireEvent.blur(input);
    expect(onApply).not.toHaveBeenCalled();
  });

  it("measures a changed amount against the office's figure the server kept", () => {
    const changed: PausedAmountRow = { ...hoursRow, baseAmount: 35.5, officeBaseAmount: 100 };
    expect(officeFigureOf(changed)).toBe(100);
    renderField(changed, "35.5");
    expect(screen.getByText("Changed by you from $100.00. The office sees both. Clear it to use the office's figure.")).toBeVisible();
  });

  it("disables the field while the invoice is being worked out", () => {
    render(<PausedJobAmountField row={hoursRow} value="" disabled onChange={vi.fn()} onApply={vi.fn()} />);
    expect(screen.getByLabelText("Amount for this work ($)")).toBeDisabled();
  });
});

describe("the check before the request", () => {
  it("accepts empty, the figure and less, to the cent", () => {
    expect(pausedAmountProblem("", 100)).toBeNull();
    expect(pausedAmountProblem("  ", 100)).toBeNull();
    expect(pausedAmountProblem("100", 100)).toBeNull();
    expect(pausedAmountProblem("0.01", 100)).toBeNull();
    expect(pausedAmountProblem("100.01", 100)).toBe("Up to $100.00, the office's figure.");
    expect(pausedAmountProblem("-1", 100)).toBe("Enter an amount above $0.00, or leave the job out.");
    expect(pausedAmountProblem("abc", 100)).toBe("Enter an amount above $0.00, or leave the job out.");
  });
});

describe("the paused-jobs popup", () => {
  it("says how the office pays each job and that the amount can be lowered once added", () => {
    render(
      <PausedJobsDialog
        open
        jobs={[{ jobId: "p1", date: "2026-12-12", property: "Harbour View", jobType: "CLEAN", recordedHours: 1, amount: 80, officePayRule: "FIXED_PAY" }]}
        addedIds={[]}
        currentTotal={0}
        payload={{}}
        willGenerate={false}
        onConfirm={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText("Fixed pay set by the office · you can lower the amount once added")).toBeVisible();
    expect(screen.getByText("$80.00")).toBeVisible();
  });
});

describe("the office's review of a changed amount", () => {
  const work = (extra: Partial<CleanerLineWork>): CleanerLineWork => ({
    jobId: "paused",
    partJob: true,
    addedByCleaner: true,
    officeBaseAmount: null,
    state: "PAUSED",
    formSubmitted: false,
    recordedMinutes: 60,
    ...extra,
  });

  it("names the office's figure only when the cleaner changed the amount", () => {
    expect(changedAmountText(work({ officeBaseAmount: 100 }))).toBe("Amount changed by the cleaner · office figure $100.00");
    expect(changedAmountText(work({}))).toBeNull();
  });

  it("shows it on the line in the review table", () => {
    const row = {
      id: "inv", invoiceNumber: "CL-0150", cleanerId: "c", cleanerName: "Sam Lee", cleanerRole: "CLEANER", periodStart: "2026-12-01T00:00:00Z", periodEnd: "2026-12-15T00:00:00Z",
      createdAt: "2026-12-16T00:00:00Z", updatedAt: "2026-12-16T00:00:00.000Z", hours: 2, totalAmount: 35.5, jobCount: 1, status: "SUBMITTED", xeroBillId: null, xeroExportedAt: null, amendmentCount: 0,
      lineData: {}, paidAt: null, paidAmount: null, paidBankAccount: null, paidNote: null, paymentMethod: null, paidDate: null,
      paidClaimedAt: null, paidClaimedNote: null, paidClaimedProofUrls: [], changesRequestedAt: null, changesRequestedNote: null,
    } as CleanerInvoiceReview["row"];
    const review: CleanerInvoiceReview = {
      row,
      stages: cleanerInvoiceStages(row, null),
      history: [],
      comparison: { status: "not-applicable", reason: "Shown only while waiting." },
      lines: [{ index: 0, description: "12 Dec · Harbour View", hours: null, rateSnapshot: 50, amount: 35.5, jobId: "paused", jobNumber: "J-3", work: work({ officeBaseAmount: 100 }) }],
      payRequests: [],
      xero: { state: "none", billId: null, exportedAt: null, lastFailure: null, connection: { status: "not-connected" } },
      paymentRecordedBy: null,
      timezone: "Australia/Sydney",
      unfinished: { count: 1, amount: 35.5, jobIds: ["paused"], totalWithoutUnfinished: 0, held: [] },
    } as CleanerInvoiceReview;
    render(<CleanerInvoiceReviewPage review={review} role="ADMIN" backHref="/v2/admin/finance?tab=cleaner-invoices" canManage />);
    const table = screen.getByRole("table");
    expect(within(table).getByText("Amount changed by the cleaner · office figure $100.00")).toBeVisible();
    expect(within(table).getAllByText("$35.50").length).toBeGreaterThan(0);
  });
});

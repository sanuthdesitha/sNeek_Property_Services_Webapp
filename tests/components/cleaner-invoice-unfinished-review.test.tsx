/**
 * Unfinished jobs on the office's cleaner-invoice review and list, and on the
 * payee's own list (2026-12-20): the notice, the job, form and time cells,
 * "Hold job", "Approve finished jobs only", and who is offered what.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
const m = vi.hoisted(() => ({ toast: vi.fn(), refresh: vi.fn() }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: m.toast }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: m.refresh }), useSearchParams: () => new URLSearchParams("") }));
import { CleanerInvoiceReviewPage } from "@/components/v2/admin/cleaner-invoices/review/cleaner-invoice-review-page";
import { UnfinishedPill } from "@/components/v2/admin/cleaner-invoices/cleaner-invoice-columns";
import { InvoiceSteps, UnfinishedJobsLine } from "@/components/v2/cleaner/invoice-history-parts";
import { cleanerInvoiceStages, type CleanerInvoiceReview } from "@/lib/cleaner/invoice-review";
import type { CleanerLineWork } from "@/lib/cleaner/invoice-review-extras";

const row = (status = "SUBMITTED", extra = {}) => ({
  id: "inv", invoiceNumber: "CL-0148", cleanerId: "c", cleanerName: "Sam Lee", cleanerRole: "CLEANER", periodStart: "2026-12-01T00:00:00Z", periodEnd: "2026-12-15T00:00:00Z",
  createdAt: "2026-12-16T00:00:00Z", updatedAt: "2026-12-16T00:00:00.000Z", hours: 6, totalAmount: 220, jobCount: 3, status, xeroBillId: null, xeroExportedAt: null, amendmentCount: 0,
  lineData: {}, paidAt: null, paidAmount: null, paidBankAccount: null, paidNote: null, paymentMethod: null, paidDate: null,
  paidClaimedAt: null, paidClaimedNote: null, paidClaimedProofUrls: [], changesRequestedAt: null, changesRequestedNote: null, ...extra,
}) as CleanerInvoiceReview["row"];
const work = (jobId: string, extra: Partial<CleanerLineWork>): CleanerLineWork => ({ jobId, partJob: false, addedByCleaner: false, state: "FINISHED", formSubmitted: true, recordedMinutes: 180, ...extra });
const review = (status = "SUBMITTED", held: CleanerInvoiceReview["unfinished"] = null): CleanerInvoiceReview => ({
  row: row(status),
  stages: cleanerInvoiceStages(row(status), null),
  history: [],
  comparison: { status: "not-applicable", reason: "Shown only while waiting." },
  lines: [
    { index: 0, description: "1 Dec · Bondi", hours: null, rateSnapshot: 35, amount: 105, jobId: "done", jobNumber: "J-1", work: work("done", {}) },
    { index: 1, description: "2 Dec · Manly", hours: null, rateSnapshot: 35, amount: 80, jobId: "started", jobNumber: "J-2", work: work("started", { partJob: true, state: "IN_PROGRESS", formSubmitted: false, recordedMinutes: 80 }) },
    { index: 2, description: "3 Dec · Coogee", hours: null, rateSnapshot: 35, amount: 35, jobId: "paused", jobNumber: "J-3", work: work("paused", { partJob: true, addedByCleaner: true, state: "PAUSED", formSubmitted: false, recordedMinutes: null }) },
  ],
  payRequests: [],
  xero: { state: "none", billId: null, exportedAt: null, lastFailure: null, connection: { status: "not-connected" } },
  paymentRecordedBy: null,
  timezone: "Australia/Sydney",
  unfinished: held ?? { count: 2, amount: 115, jobIds: ["started", "paused"], totalWithoutUnfinished: 105, held: [] },
});
const page = (role: string, status = "SUBMITTED", canManage = true) =>
  render(<CleanerInvoiceReviewPage review={review(status)} role={role} backHref="/v2/admin/finance?tab=cleaner-invoices" canManage={canManage} />);
const fetchMock = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ ok: true }) });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("tells the office what is not finished, with each job's state, form and time", () => {
  page("ADMIN");
  expect(screen.getByText("2 jobs on this invoice are not finished ($115.00)")).toBeVisible();
  expect(screen.getByText(/finishing the jobs and submitting the forms is compulsory/)).toBeVisible();
  const table = screen.getByRole("table");
  expect(within(table).getByText("In progress")).toBeVisible();
  expect(within(table).getByText("Paused · cleaner added")).toBeVisible();
  expect(within(table).getByText("Finished")).toBeVisible();
  expect(within(table).getAllByText("Form not submitted")).toHaveLength(2);
  expect(within(table).getByText("Form submitted")).toBeVisible();
  expect(within(table).getByText("1 h 20 min")).toBeVisible();
  expect(within(table).getByText("No time recorded")).toBeVisible();
  // Hold is offered on unfinished lines only.
  expect(within(table).getAllByRole("button", { name: /^Hold job/ })).toHaveLength(2);
  expect(screen.getByRole("button", { name: "Approve finished jobs only · $105.00…" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Approve all · $220.00…" })).toBeVisible();
});

it("holds one job after asking, with the stale-write guard, and reloads", async () => {
  page("ADMIN");
  fireEvent.click(within(screen.getByRole("table")).getByRole("button", { name: "Hold job: 2 Dec · Manly" }));
  expect(screen.getByText(/goes back to Sam/)).toBeVisible();
  expect(fetchMock).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Hold job" }));
  await waitFor(() => expect(m.refresh).toHaveBeenCalled());
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, init] = fetchMock.mock.calls[0];
  expect(url).toBe("/api/admin/cleaner-invoices/inv/hold");
  expect(JSON.parse(init.body)).toMatchObject({ expectedUpdatedAt: "2026-12-16T00:00:00.000Z", expectedRevision: 0, jobIds: ["started"] });
});

it("approves finished jobs only: holds every unfinished job, then approves", async () => {
  page("ADMIN");
  fireEvent.click(screen.getByRole("button", { name: "Approve finished jobs only · $105.00…" }));
  fireEvent.click(screen.getByRole("button", { name: "Hold and approve" }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  expect(JSON.parse(fetchMock.mock.calls[0][1].body).jobIds).toEqual(["started", "paused"]);
  expect(fetchMock.mock.calls[1][0]).toBe("/api/admin/cleaner-invoices/inv");
  expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ status: "APPROVED" });
});

it("keeps the same request key on a retry, shows the refusal and does not approve after a failed hold", async () => {
  fetchMock.mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ error: "This invoice changed since you opened it." }) });
  page("ADMIN");
  fireEvent.click(screen.getByRole("button", { name: "Approve finished jobs only · $105.00…" }));
  fireEvent.click(screen.getByRole("button", { name: "Hold and approve" }));
  await waitFor(() => expect(m.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "The job was not held", description: "This invoice changed since you opened it." })));
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(m.refresh).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Hold and approve" }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
  expect(JSON.parse(fetchMock.mock.calls[1][1].body).requestKey).toBe(JSON.parse(fetchMock.mock.calls[0][1].body).requestKey);
});

it("lets an operations manager hold but not approve, and offers no hold after approval or when read-only", () => {
  page("OPS_MANAGER");
  expect(screen.getByRole("button", { name: "Hold all unfinished jobs…" })).toBeVisible();
  expect(screen.queryByRole("button", { name: /Approve all/ })).toBeNull();
  expect(screen.queryByRole("button", { name: /Approve finished jobs only/ })).toBeNull();
  cleanup();
  page("ADMIN", "APPROVED");
  expect(screen.getByText("2 jobs on this invoice are not finished ($115.00)")).toBeVisible();
  expect(screen.queryByRole("button", { name: /Hold/ })).toBeNull();
  cleanup();
  page("ADMIN", "SUBMITTED", false);
  expect(screen.queryByRole("button", { name: /Hold/ })).toBeNull();
  expect(screen.queryByRole("button", { name: /Approve finished/ })).toBeNull();
});

it("says which jobs the office held, and never shows an unknown amount as zero", () => {
  const held = { count: 1, amount: null, jobIds: ["paused"], totalWithoutUnfinished: null, held: [{ jobId: "started", amount: 80, description: "2 Dec · Manly", revision: 1, at: "2026-12-17T00:00:00.000Z" }] };
  render(<CleanerInvoiceReviewPage review={review("SUBMITTED", held)} role="ADMIN" backHref="/back" />);
  expect(screen.getByText("1 job on this invoice is not finished")).toBeVisible();
  expect(screen.getByRole("button", { name: "Approve finished jobs only…" })).toBeVisible();
  expect(screen.getByText("1 unfinished job was held by the office")).toBeVisible();
  expect(screen.getByText("2 Dec · Manly · $80.00 taken off")).toBeVisible();
});

it("marks the list row only when the invoice billed an unfinished job", () => {
  const { rerender, container } = render(<UnfinishedPill row={row("SUBMITTED", { startedJobCount: 2, unfinishedJobCount: 2 })} />);
  expect(screen.getByText("2 not finished")).toBeVisible();
  rerender(<UnfinishedPill row={row("APPROVED", { startedJobCount: 2, unfinishedJobCount: 0 })} />);
  expect(screen.getByText("All finished")).toBeVisible();
  rerender(<UnfinishedPill row={row("SUBMITTED", { startedJobCount: 2, unfinishedJobCount: null })} />);
  expect(screen.getByText("Unfinished jobs not checked")).toBeVisible();
  rerender(<UnfinishedPill row={row("SUBMITTED", { startedJobCount: 0, unfinishedJobCount: 0 })} />);
  expect(container).toBeEmptyDOMElement();
  rerender(<UnfinishedPill row={row("VOID", { startedJobCount: 2, unfinishedJobCount: 2 })} />);
  expect(container).toBeEmptyDOMElement();
});

it("tells the payee which jobs still need finishing, that it is compulsory, and where to finish them", () => {
  const jobs = [
    { jobId: "j1", jobNumber: "J-2", propertyName: "Manly", state: "IN_PROGRESS" as const },
    { jobId: "j2", jobNumber: null, propertyName: "Coogee", state: "PAUSED" as const },
  ];
  const { rerender, container } = render(<UnfinishedJobsLine jobs={jobs} heldJobCount={1} canOpenJobs />);
  expect(screen.getByText("2 jobs still to finish")).toBeVisible();
  expect(screen.getByText(/is compulsory/)).toBeVisible();
  expect(screen.getByText("Manly · J-2 · in progress")).toBeVisible();
  expect(screen.getAllByRole("link", { name: "Finish job" })[0]).toHaveAttribute("href", "/v2/cleaner/jobs/j1");
  expect(screen.getByText(/The office took 1 unfinished job off this invoice/)).toBeVisible();
  rerender(<UnfinishedJobsLine jobs={jobs} canOpenJobs={false} />);
  expect(screen.queryByRole("link", { name: "Finish job" })).toBeNull();
  rerender(<UnfinishedJobsLine jobs={null} canOpenJobs />);
  expect(screen.getByText(/could not be checked just now/)).toBeVisible();
  rerender(<UnfinishedJobsLine jobs={[]} canOpenJobs />);
  expect(container).toBeEmptyDOMElement();
});

it("shows the payee's four steps, and none for an invoice sent back", () => {
  const { container, rerender } = render(<InvoiceSteps invoice={{ status: "APPROVED" }} />);
  for (const label of ["1 Sent", "2 Checked", "3 Approved", "4 Paid"]) expect(screen.getByText(label)).toBeVisible();
  rerender(<InvoiceSteps invoice={{ status: "CHANGES_REQUESTED" }} />);
  expect(container).toBeEmptyDOMElement();
});

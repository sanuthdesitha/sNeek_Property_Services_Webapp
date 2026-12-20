import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  FinishJobsNotice,
  PausedJobsCard,
  PausedJobsDialog,
  recordedTimeText,
  type PausedJobChoice,
} from "@/components/v2/cleaner/invoice-started-jobs";

/**
 * The paused-jobs popup on the payee's new invoice (owner request
 * 2026-12-20): paused jobs are added only when ticked, the total comes from
 * the preview route, and the "must finish" rule is always said.
 */

const fetchMock = vi.fn();

const jobs: PausedJobChoice[] = [
  { jobId: "p1", date: "2026-12-12", property: "Harbour View", jobType: "CLEAN", recordedHours: 1.3333, amount: 46.67 },
  { jobId: "p2", date: "2026-12-14", property: "12 Wattle Street", jobType: "CLEAN", recordedHours: 2, amount: 70 },
];

type Deferred = { resolve: (total: number) => void };

/** A preview answer the test settles when it chooses. */
function deferredAnswer(): Deferred & { promise: Promise<unknown> } {
  let resolve!: (total: number) => void;
  const promise = new Promise((done) => {
    resolve = (total: number) => done({ ok: true, json: async () => ({ estimatedPay: total }) });
  });
  return { promise, resolve };
}

function renderDialog(over: Partial<Parameters<typeof PausedJobsDialog>[0]> = {}) {
  const onConfirm = vi.fn();
  const onClose = vi.fn();
  render(
    <PausedJobsDialog
      open
      jobs={jobs}
      addedIds={[]}
      currentTotal={630}
      payload={{ startDate: "2026-12-01", includeStartedJobs: true }}
      willGenerate
      onConfirm={onConfirm}
      onClose={onClose}
      {...over}
    />
  );
  return { onConfirm, onClose };
}

function sentBody(call: number): Record<string, unknown> {
  return JSON.parse(fetchMock.mock.calls[call][1].body as string);
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("recorded time", () => {
  it("reads as hours and minutes", () => {
    expect(recordedTimeText(1.3333)).toBe("1 h 20 min");
    expect(recordedTimeText(2)).toBe("2 h");
    expect(recordedTimeText(0.5)).toBe("30 min");
    expect(recordedTimeText(0)).toBe("0 min");
  });
});

describe("the compulsory notice", () => {
  it("says finishing is compulsory and that the invoice can still be sent", () => {
    render(<FinishJobsNotice />);
    expect(screen.getByText("Finish every job and submit its form")).toBeTruthy();
    expect(screen.getByText(/This is compulsory\. You can still send this invoice now\./)).toBeTruthy();
  });
});

describe("the paused jobs card", () => {
  it("is not shown when no job is paused", () => {
    const { container } = render(<PausedJobsCard count={0} onChoose={() => undefined} />);
    expect(container.innerHTML).toBe("");
  });

  it("says paused jobs are not added and opens the popup", () => {
    const onChoose = vi.fn();
    render(<PausedJobsCard count={2} onChoose={onChoose} />);
    expect(screen.getByText("2 jobs · not added")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Choose paused jobs" }));
    expect(onChoose).toHaveBeenCalledOnce();
  });
});

describe("the paused jobs popup", () => {
  it("lists each paused job unticked, with the time recorded and the rule", () => {
    renderDialog();
    expect(screen.getByText("2 jobs are paused")).toBeTruthy();
    expect(screen.getByText("2026-12-12 · paused after 1 h 20 min")).toBeTruthy();
    expect(screen.getByText("You must still finish these jobs")).toBeTruthy();
    for (const box of screen.getAllByRole("checkbox")) expect((box as HTMLInputElement).checked).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByText("$630.00")).toBeTruthy();
  });

  it("continues without paused jobs when none is ticked", () => {
    const { onConfirm } = renderDialog();
    fireEvent.click(screen.getByRole("button", { name: "Continue without paused jobs" }));
    expect(onConfirm).toHaveBeenCalledWith([]);
  });

  it("asks the preview for the total of the ticked jobs and shows it", async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ estimatedPay: 676.67 }) });
    renderDialog();
    fireEvent.click(screen.getByLabelText(/Harbour View/));
    await waitFor(() => expect(screen.getByText("$676.67")).toBeTruthy());
    expect(fetchMock.mock.calls[0][0]).toBe("/api/cleaner/invoice/preview");
    // Cancelled whenever the ticks change, so it stays out of the progress bar.
    expect(fetchMock.mock.calls[0][1].headers["x-progress-toast"]).toBe("off");
    expect(sentBody(0)).toMatchObject({ startDate: "2026-12-01", includeStartedJobs: true, includedPausedJobIds: ["p1"] });
  });

  it("hands back exactly the ticked jobs", async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ estimatedPay: 700 }) });
    const { onConfirm } = renderDialog();
    fireEvent.click(screen.getByLabelText(/12 Wattle Street/));
    fireEvent.click(screen.getByRole("button", { name: "Add 1 job and continue" }));
    expect(onConfirm).toHaveBeenCalledWith(["p2"]);
  });

  it("ignores a late total for an earlier set of ticks", async () => {
    const first = deferredAnswer();
    const second = deferredAnswer();
    fetchMock.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    renderDialog();
    fireEvent.click(screen.getByLabelText(/Harbour View/));
    fireEvent.click(screen.getByLabelText(/12 Wattle Street/));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    second.resolve(746.67);
    await waitFor(() => expect(screen.getByText("$746.67")).toBeTruthy());
    first.resolve(676.67);
    await new Promise((done) => setTimeout(done, 20));
    expect(screen.queryByText("$676.67")).toBeNull();
    expect(screen.getByText("$746.67")).toBeTruthy();
  });

  it("says when the total could not be worked out, and still lets the payee continue", async () => {
    fetchMock.mockResolvedValue({ ok: false, json: async () => ({ error: "nope" }) });
    const { onConfirm } = renderDialog();
    fireEvent.click(screen.getByLabelText(/Harbour View/));
    await waitFor(() => expect(screen.getByText("Not worked out")).toBeTruthy());
    expect(screen.queryByText("$0.00")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add 1 job and continue" }));
    expect(onConfirm).toHaveBeenCalledWith(["p1"]);
  });

  it("starts from the paused jobs already on the invoice", () => {
    renderDialog({ addedIds: ["p2"], currentTotal: 700 });
    expect((screen.getByLabelText(/12 Wattle Street/) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText(/Harbour View/) as HTMLInputElement).checked).toBe(false);
    expect(screen.getByText("$700.00")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("goes back to the invoice without choosing", () => {
    const { onConfirm, onClose } = renderDialog();
    fireEvent.click(screen.getByRole("button", { name: "Back to the invoice" }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("does not promise a PDF when it was opened from the paused card", () => {
    renderDialog({ willGenerate: false });
    expect(screen.getByRole("button", { name: "Add none" })).toBeTruthy();
  });
});

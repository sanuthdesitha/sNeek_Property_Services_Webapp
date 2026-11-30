/**
 * Cleaning focus on the cleaner's job screen (pilot "Cleaning focus"): nothing
 * when the server says none, the popup until "Got it" (sent once), the Wrap up
 * proof area with "Not possible at this property" (a failed save keeps the
 * reason), "could not be loaded" on a failed read, and a late answer for the
 * previous job never fills the next one.
 */
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CleaningFocusDialog, FocusProofCard, focusProofMissing, useCleaningFocus, type CleaningFocusApi } from "@/components/v2/cleaner/cleaning-focus";

const active = (jobId: string, patch: Record<string, unknown> = {}) => ({
  jobId,
  status: "active",
  focus: { id: "f1", title: "Inside wardrobes", instructions: "Vacuum the floor and shelves, wipe the rail.", startDate: "2026-12-01", endDate: "2026-12-14", proofRequired: true, heading: "This fortnight's focus" },
  seen: false,
  proof: { photos: [], notPossibleReason: null, updatedAt: null },
  gate: true,
  ...patch,
});

function respond(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
}

let latest: CleaningFocusApi | null = null;
function Harness({ jobId, suppressed = false }: { jobId: string; suppressed?: boolean }) {
  const api = useCleaningFocus(jobId);
  latest = api;
  return (
    <>
      <CleaningFocusDialog api={api} suppressed={suppressed} />
      <FocusProofCard api={api} />
    </>
  );
}

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  latest = null;
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const posts = () => fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "POST").map(([, init]) => JSON.parse(String((init as RequestInit).body)));

describe("cleaning focus on the job", () => {
  it("draws nothing when the server says none (pilot off or no focus)", async () => {
    fetchMock.mockImplementation(() => respond({ jobId: "job-1", status: "none" }));
    const { container } = render(<Harness jobId="job-1" />);
    await waitFor(() => expect(latest?.state.status).toBe("ready"));
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(focusProofMissing(latest!)).toBe(false);
  });

  it("shows the popup until Got it, sends it once, and waits while another popup is open", async () => {
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => (init?.method === "POST" ? respond({ ok: true, seenAt: "2026-12-02T01:00:00.000Z" }) : respond(active("job-1"))));
    const { rerender } = render(<Harness jobId="job-1" suppressed />);
    await waitFor(() => expect(latest?.state.status).toBe("ready"));
    expect(screen.queryByRole("button", { name: /Got it/ })).toBeNull();
    rerender(<Harness jobId="job-1" />);
    expect(await screen.findByText("This fortnight's focus")).toBeInTheDocument();
    expect(screen.getAllByText("Vacuum the floor and shelves, wipe the rail.").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: /Got it/ }));
    await waitFor(() => expect(posts()).toEqual([{ action: "seen", focusId: "f1" }]));
    expect(screen.queryByRole("button", { name: /Got it/ })).toBeNull();
  });

  it("does not show the popup again once read on this job", async () => {
    fetchMock.mockImplementation(() => respond(active("job-1", { seen: true })));
    render(<Harness jobId="job-1" />);
    expect(await screen.findByRole("heading", { name: /Focus proof/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Got it/ })).toBeNull();
  });

  it("Not possible at this property: a failed save keeps the reason; a saved reason satisfies the proof", async () => {
    fetchMock.mockImplementationOnce(() => respond(active("job-1", { seen: true })));
    render(<Harness jobId="job-1" />);
    expect(await screen.findByText("Needed before you submit: a photo, or why it is not possible here.")).toBeInTheDocument();
    expect(focusProofMissing(latest!)).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Not possible at this property" }));
    fireEvent.change(screen.getByLabelText(/Why is it not possible here/), { target: { value: "There are no wardrobes" } });
    fetchMock.mockImplementationOnce(() => respond({ error: "Not saved. Try again." }, 500));
    fireEvent.click(screen.getByRole("button", { name: /Save the reason/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Not saved. Try again.");
    expect(screen.getByLabelText(/Why is it not possible here/)).toHaveValue("There are no wardrobes");
    fetchMock.mockImplementationOnce(() => respond(active("job-1", { seen: true, proof: { photos: [], notPossibleReason: "There are no wardrobes", updatedAt: "2026-12-02T01:00:00.000Z" } })));
    fireEvent.click(screen.getByRole("button", { name: /Save the reason/ }));
    expect(await screen.findByText("Proof saved")).toBeInTheDocument();
    expect(posts().at(-1)).toEqual({ action: "notPossible", focusId: "f1", reason: "There are no wardrobes" });
    expect(focusProofMissing(latest!)).toBe(false);
  });

  it("a failed read says could not be loaded and never counts as missing proof", async () => {
    fetchMock.mockImplementation(() => respond({ error: "boom" }, 500));
    render(<Harness jobId="job-1" />);
    expect(await screen.findByText(/The cleaning focus could not be loaded. You can still submit./)).toBeInTheDocument();
    expect(focusProofMissing(latest!)).toBe(false);
  });

  it("a late answer for the previous job never fills the next job", async () => {
    let releaseFirst: (value: Response) => void = () => undefined;
    fetchMock.mockImplementationOnce((_url: string, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
      releaseFirst = resolve;
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    }));
    fetchMock.mockImplementationOnce(() => respond({ jobId: "job-2", status: "none" }));
    const { rerender } = render(<Harness jobId="job-1" />);
    rerender(<Harness jobId="job-2" />);
    await waitFor(() => expect(latest?.state).toEqual({ status: "ready", view: { status: "none" } }));
    await act(async () => releaseFirst(new Response(JSON.stringify(active("job-1")), { status: 200 })));
    expect(latest?.state).toEqual({ status: "ready", view: { status: "none" } });
    expect(screen.queryByText("Inside wardrobes")).toBeNull();
  });
});

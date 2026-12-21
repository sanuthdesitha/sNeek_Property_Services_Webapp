import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RunLinen } from "@/components/v2/linen/run-linen";

// Linen on the cleaner's wrap-up and the laundry stop: nothing while the pilot
// is off, a save elsewhere in the block never clears a half-written report, a
// failed send keeps the draft and its request id, and a failed refresh keeps
// the data on screen and says it is stale.

type Call = { url: string; method: string; body: any };

const m = vi.hoisted(() => ({
  calls: [] as Call[],
  view: null as any,
  runGetFails: false,
  reportReply: null as null | { status: number; body: unknown },
}));

vi.mock("@/components/v2/cleaner/media-capture", () => ({ MediaCapture: () => <div data-testid="media-capture" /> }));

const kitView = () => ({
  pilotOn: true,
  taskId: "task-1",
  jobId: "job-1",
  propertyId: "prop-1",
  propertyName: "Bondi Studio",
  method: "KIT",
  beds: [
    { id: "bed-1", name: "Bed 1", kitName: "Queen kit", kitItems: [{ pieceTypeId: "sheet", pieceName: "Fitted sheet", quantity: 1 }, { pieceTypeId: "case", pieceName: "Pillowcase", quantity: 4 }], level: "ENOUGH", cleanOnSite: 1 },
  ],
  pieces: [{ id: "sheet", name: "Fitted sheet" }, { id: "case", name: "Pillowcase" }],
  bags: [] as unknown[],
  counts: [],
  usual: null,
  reports: [],
});

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

beforeEach(() => {
  m.calls = [];
  m.view = kitView();
  m.runGetFails = false;
  m.reportReply = null;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    m.calls.push({ url, method, body });
    if (url.startsWith("/api/linen/run") && method === "GET") return m.runGetFails ? json(500, { error: "Down" }) : json(200, m.view);
    if (url === "/api/linen/run" && method === "POST") return m.reportReply ? json(m.reportReply.status, m.reportReply.body) : json(200, { report: { id: "r1" }, count: { id: "c1", compared: false, differences: [], exceptionId: null } });
    if (url === "/api/laundry/bag-custody" && method === "POST") {
      m.view = { ...m.view, bags: [{ bagId: body.bagId, bedId: body.bedId, status: "REGISTERED", version: 1, thisRun: true }] };
      return json(200, { record: { bagId: body.bagId } });
    }
    return json(404, { error: "Not mocked" });
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const openReportWithPillowcase = async () => {
  fireEvent.click(await screen.findByRole("button", { name: "Report a short kit" }));
  const pieces = screen.getByRole("radiogroup", { name: "Which piece" });
  fireEvent.click(within(pieces).getByRole("radio", { name: "Pillowcase" }));
  return pieces;
};

describe("RunLinen", () => {
  it("renders nothing while the pilot is off", async () => {
    m.view = { pilotOn: false };
    const { container } = render(<RunLinen query={{ jobId: "job-1" }} side="CLEANER" />);
    await waitFor(() => expect(m.calls.length).toBe(1));
    await act(async () => {});
    expect(container).toBeEmptyDOMElement();
  });

  it("keeps a half-written report when a bag is saved and the block refreshes", async () => {
    render(<RunLinen query={{ jobId: "job-1" }} side="CLEANER" />);
    const pieces = await openReportWithPillowcase();
    fireEvent.change(screen.getByPlaceholderText("Bag number"), { target: { value: "bag-7" } });
    fireEvent.click(screen.getByRole("button", { name: "Bag packed" }));
    await screen.findByText(/BAG-7/);
    expect(m.calls.find((call) => call.url === "/api/laundry/bag-custody")?.body).toMatchObject({ bagId: "BAG-7", bedId: "bed-1", taskId: "task-1", status: "REGISTERED", expectedVersion: 0 });
    expect(within(pieces).getByRole("radio", { name: "Pillowcase" })).toHaveAttribute("aria-checked", "true");
  });

  it("keeps the draft and the same request id when sending fails, then sends it", async () => {
    render(<RunLinen query={{ jobId: "job-1" }} side="CLEANER" />);
    const pieces = await openReportWithPillowcase();
    m.reportReply = { status: 409, body: { error: "Linen tracking is switched off for this property." } };
    fireEvent.click(screen.getByRole("button", { name: "Send to the office" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("switched off for this property");
    expect(within(pieces).getByRole("radio", { name: "Pillowcase" })).toHaveAttribute("aria-checked", "true");
    m.reportReply = null;
    fireEvent.click(screen.getByRole("button", { name: "Send to the office" }));
    await screen.findByText(/Sent to the office: 1 × Pillowcase, not there/);
    const sends = m.calls.filter((call) => call.url === "/api/linen/run" && call.method === "POST");
    expect(sends).toHaveLength(2);
    expect(sends[0].body.requestId).toBe(sends[1].body.requestId);
    expect(sends[1].body).toMatchObject({ action: "report", jobId: "job-1", bedId: "bed-1", pieceTypeId: "case", quantity: 1, reason: "NOT_THERE", photoKey: null });
  });

  it("asks for a photo before sending a stained piece", async () => {
    render(<RunLinen query={{ jobId: "job-1" }} side="CLEANER" />);
    await openReportWithPillowcase();
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "What is wrong" })).getByRole("radio", { name: "Stained" }));
    fireEvent.click(screen.getByRole("button", { name: "Send to the office" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Add a photo of the piece.");
    expect(m.calls.some((call) => call.method === "POST")).toBe(false);
  });

  it("keeps what is on screen and says so when the refresh after a save fails", async () => {
    render(<RunLinen query={{ jobId: "job-1" }} side="CLEANER" />);
    await openReportWithPillowcase();
    m.runGetFails = true;
    fireEvent.click(screen.getByRole("button", { name: "Send to the office" }));
    expect(await screen.findByText(/Could not refresh\. This is what was loaded earlier\./)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Bags going out" })).toBeInTheDocument();
    m.runGetFails = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByText(/Could not refresh/)).not.toBeInTheDocument());
  });

  it("does not send a piece count of nothing", async () => {
    m.view = { ...kitView(), method: "PIECE_COUNT" };
    render(<RunLinen query={{ jobId: "job-1" }} side="CLEANER" />);
    fireEvent.click(await screen.findByRole("button", { name: "Save piece count" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Count the pieces before saving. Nothing was counted.");
    expect(m.calls.some((call) => call.method === "POST")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "One more Pillowcase" }));
    fireEvent.click(screen.getByRole("button", { name: "Save piece count" }));
    await waitFor(() => expect(m.calls.find((call) => call.method === "POST")?.body).toMatchObject({ action: "pieceCount", taskId: "task-1", stage: "CLEANER_PACKED", lines: [{ pieceTypeId: "sheet", count: 0 }, { pieceTypeId: "case", count: 1 }], reason: null, photoKey: null }));
  });

  it("starts from loading for a different job instead of showing the last job's linen", async () => {
    const { rerender } = render(<RunLinen key="job-1" query={{ jobId: "job-1" }} side="CLEANER" />);
    await screen.findByRole("heading", { name: "Bags going out" });
    m.view = { pilotOn: false };
    rerender(<RunLinen key="job-2" query={{ jobId: "job-2" }} side="CLEANER" />);
    expect(screen.queryByRole("heading", { name: "Bags going out" })).not.toBeInTheDocument();
  });
});

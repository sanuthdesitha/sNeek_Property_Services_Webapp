import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EARLY_START_REASONS, EarlyStartDialog } from "@/components/v2/qa/today/early-start-dialog";

const fetchMock = vi.fn();
beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function show(onStarted = vi.fn()) {
  render(<EarlyStartDialog open jobId="j1" propertyName="Bondi" message="" onCancel={vi.fn()} onStarted={onStarted} />);
  return onStarted;
}

it("starts with one tapped reason", async () => {
  fetchMock.mockResolvedValue(new Response("{}", { status: 200 }));
  const onStarted = show();
  expect(screen.getByRole("button", { name: "Start anyway" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: EARLY_START_REASONS[1] }));
  fireEvent.click(screen.getByRole("button", { name: "Start anyway" }));
  await waitFor(() => expect(onStarted).toHaveBeenCalledTimes(1));
  expect(fetchMock).toHaveBeenCalledWith("/api/qa/jobs/j1/pickup", expect.objectContaining({ body: JSON.stringify({ reason: EARLY_START_REASONS[1] }) }));
});

it("keeps the reason when starting fails", async () => {
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: "This inspection is assigned to another inspector." }), { status: 403 }));
  const onStarted = show();
  fireEvent.change(screen.getByLabelText("Why are you inspecting now?"), { target: { value: "Cleaner left the site early" } });
  fireEvent.click(screen.getByRole("button", { name: "Start anyway" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("assigned to another inspector");
  expect(screen.getByLabelText("Why are you inspecting now?")).toHaveValue("Cleaner left the site early");
  expect(onStarted).not.toHaveBeenCalled();
});

it("offers only reasons long enough for the server's rule", () => {
  EARLY_START_REASONS.forEach((reason) => expect(reason.length).toBeGreaterThanOrEqual(10));
});

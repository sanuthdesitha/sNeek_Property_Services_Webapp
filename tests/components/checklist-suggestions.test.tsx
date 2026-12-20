import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChecklistSuggestionsList, useChecklistSuggestions, type SuggestionsLoad } from "@/components/v2/admin/properties/checklist-suggestions";
import { ChecklistSuggestionReport } from "@/components/v2/cleaner/checklist-suggestion-report";

// Checklist learning suggestions (step 5B): the office list's Use and Dismiss,
// the read ignoring a late answer for another job type, and the cleaner's box
// keeping its draft and request key through a failed send.

const suggestion = (id: string, kind: "REPEATED_NA" | "QA_FAILURES" | "CLEANER", action: "HIDE" | "ADD_TASK", label: string) => ({
  id, kind, action, jobType: "GENERAL_CLEAN", fieldId: action === "HIDE" ? "kitchen.dishwasher" : null, label,
  instructions: null, requiresPhoto: kind === "QA_FAILURES", why: `${label} because`, createdAt: "2026-12-20T00:00:00.000Z",
});

function json(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
}

afterEach(() => vi.unstubAllGlobals());

describe("office suggestions list", () => {
  const ready: SuggestionsLoad = {
    state: "ready",
    refreshed: true,
    suggestions: [suggestion("s-1", "REPEATED_NA", "HIDE", "Dishwasher emptied"), suggestion("s-2", "QA_FAILURES", "ADD_TASK", "Extra check: Bathroom detail")] as never,
  };

  it("shows why, puts a suggestion into the draft, and marks it used", () => {
    const onUse = vi.fn();
    const { rerender } = render(<ChecklistSuggestionsList propertyId="prop-1" load={ready} reload={vi.fn()} usedIds={new Set()} canUse disabled={false} onUse={onUse} />);
    expect(screen.getByRole("heading", { name: "Suggestions (2)" })).toBeTruthy();
    expect(screen.getByText("Not done here: Dishwasher emptied")).toBeTruthy();
    expect(screen.getByText("QA keeps failing")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Use" })[0]);
    expect(onUse).toHaveBeenCalledWith(expect.objectContaining({ id: "s-1" }));
    rerender(<ChecklistSuggestionsList propertyId="prop-1" load={ready} reload={vi.fn()} usedIds={new Set(["s-1"])} canUse disabled={false} onUse={onUse} />);
    expect((screen.getByRole("button", { name: "In your draft" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("dismisses, reloads, and shows a refusal", async () => {
    const fetchMock = vi.fn(() => json({ error: "Already decided." }, 409));
    vi.stubGlobal("fetch", fetchMock);
    const reload = vi.fn();
    render(<ChecklistSuggestionsList propertyId="prop-1" load={ready} reload={reload} usedIds={new Set()} canUse disabled={false} onUse={vi.fn()} />);
    fireEvent.click(screen.getAllByRole("button", { name: "Dismiss" })[1]);
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)).toEqual({ action: "dismiss", id: "s-2" });
    expect(screen.getByRole("alert").textContent).toContain("Already decided.");
  });

  it("offers no Use on a property's own form copy", () => {
    render(<ChecklistSuggestionsList propertyId="prop-1" load={ready} reload={vi.fn()} usedIds={new Set()} canUse={false} disabled={false} onUse={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Use" })).toBeNull();
    expect(screen.getByText(/uses its own form copy/)).toBeTruthy();
  });

  it("ignores an answer for a job type no longer selected", async () => {
    const replies: Array<(value: Response) => void> = [];
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => replies.push(resolve))));
    const { result, rerender } = renderHook(({ jobType }) => useChecklistSuggestions("prop-1", jobType), { initialProps: { jobType: "GENERAL_CLEAN" } });
    rerender({ jobType: "DEEP_CLEAN" });
    await act(async () => {
      replies[0](new Response(JSON.stringify({ propertyId: "prop-1", jobType: "GENERAL_CLEAN", refreshed: true, suggestions: [suggestion("old", "CLEANER", "ADD_TASK", "Old")] })));
    });
    expect(result.current.load.state).toBe("loading");
    await act(async () => {
      replies[1](new Response(JSON.stringify({ propertyId: "prop-1", jobType: "DEEP_CLEAN", refreshed: true, suggestions: [] })));
    });
    await waitFor(() => expect(result.current.load).toEqual({ state: "ready", suggestions: [], refreshed: true }));
  });
});

describe("cleaner Suggest a checklist change", () => {
  const view = (jobId: string) => ({ jobId, items: [{ id: "kitchen.bench", label: "Wipe benches", section: "Kitchen" }], sent: [], canSend: true });

  it("keeps the draft and request key after a failed send, and sends once on retry", async () => {
    const posts: Array<Record<string, unknown>> = [];
    let fail = true;
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
      if (init?.method !== "POST") return json(view("job-a"));
      posts.push(JSON.parse(init.body as string));
      if (fail) return json({ error: "Could not reach the office." }, 500);
      return json({ ...view("job-a"), outcome: "CREATED", office: { queued: 1, inInbox: 1 }, sent: [{ id: "s-1", action: "ADD_TASK", label: "Wipe the outdoor shower", status: "PENDING", createdAt: "2026-12-20T00:00:00.000Z" }] }, 201);
    }));
    render(<ChecklistSuggestionReport jobId="job-a" />);
    const input = await screen.findByPlaceholderText(/outdoor shower/);
    fireEvent.change(input, { target: { value: "Wipe the outdoor shower" } });
    fireEvent.click(screen.getByRole("button", { name: "Send to the office" }));
    await screen.findByText("Could not reach the office.");
    expect((screen.getByPlaceholderText(/outdoor shower/) as HTMLInputElement).value).toBe("Wipe the outdoor shower");
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Send to the office" }));
    await screen.findByText(/It is in the office inbox/);
    expect(posts).toHaveLength(2);
    expect(posts[1].requestKey).toBe(posts[0].requestKey);
    expect(posts[1]).toMatchObject({ action: "ADD_TASK", text: "Wipe the outdoor shower" });
    expect(screen.getByText("Waiting for the office")).toBeTruthy();
  });

  it("sends an item that is not needed, by its checklist id", async () => {
    const posts: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", vi.fn((_url: string, init?: RequestInit) => {
      if (init?.method !== "POST") return json(view("job-b"));
      posts.push(JSON.parse(init.body as string));
      return json({ ...view("job-b"), outcome: "ALREADY_OPEN", office: { queued: 0, inInbox: 0 } });
    }));
    render(<ChecklistSuggestionReport jobId="job-b" />);
    const [choice] = await screen.findAllByRole("combobox");
    fireEvent.change(choice, { target: { value: "HIDE" } });
    fireEvent.change(screen.getAllByRole("combobox")[1], { target: { value: "kitchen.bench" } });
    fireEvent.click(screen.getByRole("button", { name: "Send to the office" }));
    await screen.findByText(/already asked this/);
    expect(posts[0]).toMatchObject({ action: "HIDE", fieldId: "kitchen.bench" });
  });

  it("lets a viewer testing as the cleaner read but not send", async () => {
    vi.stubGlobal("fetch", vi.fn(() => json({ ...view("job-c"), canSend: false })));
    render(<ChecklistSuggestionReport jobId="job-c" />);
    await screen.findByText("Only the cleaner can send this to the office.");
    expect((screen.getByRole("button", { name: "Send to the office" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

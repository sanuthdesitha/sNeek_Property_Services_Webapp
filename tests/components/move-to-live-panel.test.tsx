import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PropertyChecklistCard } from "@/components/v2/admin/properties/property-checklist-card";

// Property › Checklist › Compare with standard (step 5): the own-copy job type
// is compared, the choices are sent, the result offers Undo, a refusal keeps
// the choices, and work in progress blocks the switch.

type Call = { url: string; method: string; body: any };

const m = vi.hoisted(() => ({ calls: [] as Call[], source: "own-copy" as "own-copy" | "live", startedJobs: [] as string[], switchReply: null as null | { status: number; body: unknown } }));

const checklistView = (source: "own-copy" | "live") => ({
  propertyId: "prop-1",
  extras: source === "live" ? { revision: 1, tasks: [{ id: "mv-1", label: "Descale kettle", instructions: null, requiresPhoto: false, jobTypes: ["GENERAL_CLEAN"] }], hiddenFieldIds: {} } : null,
  jobTypes: [{ jobType: "GENERAL_CLEAN", label: "General clean", jobsAtProperty: 2 }],
  selected: {
    jobType: "GENERAL_CLEAN",
    label: "General clean",
    source,
    template: source === "own-copy" ? { id: "tpl-own", name: "Bondi general", version: 3 } : { id: "tpl-std", name: "General clean", version: 7 },
    sections: [],
  },
});

const moveView = () => ({
  propertyId: "prop-1",
  jobType: "GENERAL_CLEAN",
  label: "General clean",
  ownCopy: { id: "tpl-own", name: "Bondi general", version: 3 },
  standard: { id: "tpl-std", name: "General clean", version: 7 },
  revision: null,
  difference: {
    matched: 4,
    onlyInCopy: [
      { key: "own.kettle", label: "Descale kettle", section: "Kitchen", instructions: null, requiresPhoto: false },
      { key: "own.view", label: "Balcony view", section: "Outside", instructions: null, requiresPhoto: true },
    ],
    onlyInLive: [{ id: "std.oven", label: "Clean oven", section: "Kitchen", origin: "standard" }],
  },
  startedJobs: m.startedJobs,
});

function reply(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

beforeEach(() => {
  m.calls = [];
  m.source = "own-copy";
  m.startedJobs = [];
  m.switchReply = null;
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const call = { url: String(input), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null };
    m.calls.push(call);
    if (call.url.includes("/checklist/move") && call.method === "GET") return reply(200, moveView());
    if (call.url.includes("/checklist/move") && call.body?.action === "switch") {
      if (m.switchReply) return reply(m.switchReply.status, m.switchReply.body);
      m.source = "live";
      return reply(200, { ok: true, jobType: "GENERAL_CLEAN", ownTemplateId: "tpl-own", keptTasks: 1, notDoneHere: 1, ownCopyArchived: true });
    }
    if (call.url.includes("/checklist/move") && call.body?.action === "undo") {
      m.source = "own-copy";
      return reply(200, { ok: true, undone: true });
    }
    return reply(200, checklistView(m.source));
  }));
});

afterEach(() => vi.unstubAllGlobals());

async function openCompare() {
  render(<PropertyChecklistCard propertyId="prop-1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Compare with standard" }));
  return screen.findByRole("region", { name: "Compare with the standard" });
}

describe("Compare with standard", () => {
  it("is offered only for a job type on its own copy", async () => {
    m.source = "live";
    render(<PropertyChecklistCard propertyId="prop-1" />);
    await screen.findByText("Built live");
    expect(screen.queryByRole("button", { name: "Compare with standard" })).toBeNull();
  });

  it("switches with the chosen items, then offers Undo", async () => {
    const panel = await openCompare();
    expect(within(panel).getByText("Only in this property's copy (2)")).toBeTruthy();
    expect(within(panel).getByText("Only in the standard (1)")).toBeTruthy();
    // Keep the kettle, drop the balcony photo; the oven is not done here.
    fireEvent.click(within(panel).getByRole("checkbox", { name: /Balcony view/ }));
    fireEvent.click(within(panel).getByRole("checkbox", { name: /Not done here.*Clean oven/ }));
    expect(within(panel).getByText(/1 kept as tasks · 1 not done here/)).toBeTruthy();
    fireEvent.click(within(panel).getByRole("button", { name: "Switch to standard + extras" }));

    await screen.findByText(/now uses the standard \+ this property's extras: 1 kept as task, 1 not done here/);
    const sent = m.calls.find((call) => call.body?.action === "switch")!;
    expect(sent.body).toEqual({ action: "switch", jobType: "GENERAL_CLEAN", ownTemplateId: "tpl-own", revision: null, keep: ["own.kettle"], notDoneHere: ["std.oven"] });
    await screen.findByText("Built live");
    expect(screen.queryByRole("region", { name: "Compare with the standard" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await screen.findByText(/uses its own copy “Bondi general v3” again/);
    expect(m.calls.find((call) => call.body?.action === "undo")!.body).toEqual({ action: "undo", jobType: "GENERAL_CLEAN", ownTemplateId: "tpl-own" });
    await screen.findByRole("button", { name: "Compare with standard" });
  });

  it("keeps the choices when the switch is refused as stale, and compares again on request", async () => {
    m.switchReply = { status: 409, body: { error: "This property's checklist changed since you compared it.", code: "STALE" } };
    const panel = await openCompare();
    fireEvent.click(within(panel).getByRole("checkbox", { name: /Balcony view/ }));
    fireEvent.click(within(panel).getByRole("button", { name: "Switch to standard + extras" }));
    await within(panel).findByText(/changed since you compared it/);
    expect((within(panel).getByRole("checkbox", { name: /Balcony view/ }) as HTMLInputElement).checked).toBe(false);
    const gets = () => m.calls.filter((call) => call.url.includes("/checklist/move") && call.method === "GET").length;
    const before = gets();
    await act(async () => { fireEvent.click(within(panel).getByRole("button", { name: "Compare again" })); });
    await waitFor(() => expect(gets()).toBe(before + 1));
  });

  it("blocks the switch while a job is in progress", async () => {
    m.startedJobs = ["JOB-0042"];
    const panel = await openCompare();
    expect(within(panel).getByText(/JOB-0042 has started on the own copy/)).toBeTruthy();
    expect((within(panel).getByRole("button", { name: "Switch to standard + extras" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("Checklist suggestions in the card (step 5B)", () => {
  it("Use puts a suggestion into the draft, and the save accepts it", async () => {
    m.source = "live";
    const base = (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).getMockImplementation()!;
    vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
      if (String(input).includes("/checklist/suggestions")) {
        m.calls.push({ url: String(input), method: init?.method ?? "GET", body: null });
        return reply(200, {
          propertyId: "prop-1", jobType: "GENERAL_CLEAN", refreshed: true,
          suggestions: [{ id: "sg-1", kind: "QA_FAILURES", action: "ADD_TASK", jobType: "GENERAL_CLEAN", fieldId: null, label: "Extra check: Bathroom detail", instructions: "Check again.", requiresPhoto: true, why: "QA failed 3 times", createdAt: "2026-12-20T00:00:00.000Z" }],
        });
      }
      return base(input, init);
    }));
    render(<PropertyChecklistCard propertyId="prop-1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Use" }));
    expect(await screen.findByRole("button", { name: "In your draft" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save checklist" }));
    await waitFor(() => expect(m.calls.some((call) => call.method === "PUT")).toBe(true));
    const saved = m.calls.find((call) => call.method === "PUT")!;
    expect(saved.body.acceptedSuggestionIds).toEqual(["sg-1"]);
    expect(saved.body.tasks.map((task: { label: string }) => task.label)).toContain("Extra check: Bathroom detail");
  });
});

/**
 * The job + menu sheet on phones (bug 2026-11-30): "Maintenance issue" opened a
 * card whose button opened a second dialog INSIDE the sheet. The sheet's
 * entrance animation kept a transform, which makes it the containing block of
 * every position: fixed child, so that dialog was laid out inside the sheet and
 * only its bottom ~300px could be seen at 390×700.
 *
 * Now the maintenance form renders inline in the sheet (like Report damage,
 * Lost item found and Extra pay request), and the sheet's animation leaves no
 * transform behind, so a dialog or photo viewer opened from any action is
 * positioned against the screen again.
 */
import React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/v2/cleaner/media-capture", () => ({ MediaCapture: () => <p>Photo picker</p> }));
vi.mock("@/components/v2/cleaner/damage-report-form", () => ({ DamageReportForm: () => <p>Damage form</p> }));
vi.mock("@/components/v2/cleaner/lost-found-form", () => ({ LostFoundForm: () => <p>Lost form</p> }));
vi.mock("@/components/inventory/urgent-stock-workspace", () => ({ UrgentStockWorkspace: () => null }));
vi.mock("@/components/v2/cleaner/unused-check", () => ({ UnusedCheckRequest: () => null }));
vi.mock("@/components/v2/cleaner/attendance-notice-form", () => ({ AttendanceNoticeForm: () => null }));
vi.mock("@/components/v2/cleaner/job-actions", () => ({ ExtraPayRequest: () => <p>Pay form</p>, ContinuationRequest: () => null, SafetyCheckin: () => null }));

import { ActionFab, SHEET_ENTRANCE_STYLE } from "@/components/v2/cleaner/job-stages/action-fab";
import { QuickActionsButton } from "@/components/v2/cleaner/job-stages/stage-footer";
import { ReportMaintenance } from "@/components/v2/cleaner/report-maintenance";

const formPayload = { job: { propertyId: "property-1", jobType: "AIRBNB_TURNOVER", property: { address: "42 Campbell Parade", suburb: "Bondi Beach" } } };

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(formPayload), { status: 200, headers: { "Content-Type": "application/json" } })));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** The workspace's wiring: the dock's + opens the controlled sheet (batch A). */
function QuickActionsHarness() {
  const [open, setOpen] = React.useState(false);
  const api = { ...(fabApi() as object), openQuickActions: () => setOpen(true) } as never;
  return (
    <>
      <QuickActionsButton api={api} />
      <ActionFab api={api} open={open} onOpenChange={setOpen} />
    </>
  );
}

function fabApi() {
  return {
    locked: false,
    needsAcceptance: false,
    activeStage: 4,
    job: { jobType: "AIRBNB_TURNOVER", propertyId: "property-1" },
    jobId: "job-1",
    payload: {},
    laundryEnabled: false,
    load: vi.fn(),
    setActiveStage: vi.fn(),
  } as never;
}

describe("job + menu: Maintenance issue", () => {
  it("shows the whole form inline in the sheet, from the first field to Submit report, with no second dialog", async () => {
    render(<QuickActionsHarness />);
    fireEvent.click(screen.getByRole("button", { name: "Quick actions" }));
    fireEvent.click(screen.getByRole("button", { name: /Maintenance issue/ }));
    const sheet = screen.getByRole("dialog", { name: "Quick actions" });
    expect(await within(sheet).findByText("What needs attention?")).toBeInTheDocument();
    for (const label of ["Category", "Area / room (optional)", "Recommended action", "Priority", "Details (optional)", "Photos (optional)"]) {
      expect(within(sheet).getByText(label)).toBeInTheDocument();
    }
    expect(within(sheet).getByRole("button", { name: /Submit report/ })).toBeInTheDocument();
    expect(within(sheet).queryByRole("button", { name: /Report something to fix \/ replace/ })).toBeNull();
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
  });

  it("the sheet animates in without keeping a transform (no containing block for fixed dialogs)", () => {
    render(<QuickActionsHarness />);
    fireEvent.click(screen.getByRole("button", { name: "Quick actions" }));
    const panel = screen.getByRole("dialog", { name: "Quick actions" }).querySelector(".e-rise") as HTMLElement;
    expect(SHEET_ENTRANCE_STYLE.animationFillMode).toBe("backwards");
    expect(panel.style.animationFillMode).toBe("backwards");
  });

  it("the neighbouring sheets still render their forms inline", () => {
    render(<QuickActionsHarness />);
    for (const [row, text] of [[/Report damage/, "Damage form"], [/Lost item found/, "Lost form"], [/Extra pay request/, "Pay form"]] as const) {
      fireEvent.click(screen.getByRole("button", { name: "Quick actions" }));
      fireEvent.click(screen.getByRole("button", { name: row }));
      expect(within(screen.getByRole("dialog", { name: "Quick actions" })).getByText(text)).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
    }
  });
});

describe("ReportMaintenance outside the sheet", () => {
  it("keeps the card with its button that opens the dialog", async () => {
    render(<ReportMaintenance jobId="job-1" />);
    const open = await screen.findByRole("button", { name: /Report something to fix \/ replace/ });
    expect(screen.queryByText("What needs attention?")).toBeNull();
    await act(async () => {
      fireEvent.click(open);
    });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText("What needs attention?")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
  });

  it("embedded: freezes the fields while the report is being sent", async () => {
    let finish: (value: Response) => void = () => undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).startsWith("/api/maintenance")) return new Promise<Response>((resolve) => { finish = resolve; });
      return new Response(JSON.stringify(formPayload), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<ReportMaintenance jobId="job-1" embedded />);
    const title = await screen.findByPlaceholderText("e.g. Cracked bedside lamp");
    fireEvent.change(title, { target: { value: "Cracked bedside lamp" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Submit report/ }));
    });
    expect(title).toBeDisabled();
    expect(screen.getByPlaceholderText("e.g. Master bedroom")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    await act(async () => {
      finish(new Response(JSON.stringify({ error: "Could not submit. Please retry." }), { status: 500, headers: { "Content-Type": "application/json" } }));
    });
    // A failed send keeps what was typed.
    expect(screen.getByPlaceholderText("e.g. Cracked bedside lamp")).toHaveValue("Cracked bedside lamp");
    expect(screen.getByText("Could not submit. Please retry.")).toBeInTheDocument();
  });
});

describe("job + menu: Escape (F16, walk 2026-12-03)", () => {
  it("goes back from an open action to the list, then closes and returns focus to the + button", () => {
    render(<QuickActionsHarness />);
    const fab = screen.getByRole("button", { name: "Quick actions" });
    fireEvent.click(fab);
    fireEvent.click(screen.getByRole("button", { name: /Lost item found/ }));
    expect(screen.getByText("Lost form")).toBeInTheDocument();
    const sheet = screen.getByRole("dialog", { name: "Quick actions" });
    fireEvent.keyDown(within(sheet).getByRole("button", { name: "Back" }), { key: "Escape" });
    expect(screen.queryByText("Lost form")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Report damage/ })).toBeInTheDocument();
    fireEvent.keyDown(within(sheet).getByRole("button", { name: /Report damage/ }), { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Quick actions" })).not.toBeInTheDocument();
    expect(document.activeElement).toBe(fab);
  });
  it("leaves an Escape pressed inside a dialog opened outside the sheet to that dialog", () => {
    render(<QuickActionsHarness />);
    fireEvent.click(screen.getByRole("button", { name: "Quick actions" }));
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    fireEvent.keyDown(outside, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: "Quick actions" })).toBeInTheDocument();
    outside.remove();
  });
});

describe("job + in the dock (batch A, 2026-12-17)", () => {
  it("the sheet is closed until the dock's + opens it, and the + carries the tour target", () => {
    render(<QuickActionsHarness />);
    expect(screen.queryByRole("dialog", { name: "Quick actions" })).toBeNull();
    const plus = screen.getByRole("button", { name: "Quick actions" });
    expect(plus).toHaveAttribute("data-tour", "cleaner.job.quickActions");
    expect(plus).toHaveAttribute("aria-haspopup", "dialog");
    expect(plus.className).not.toMatch(/\bfixed\b/);
    fireEvent.click(plus);
    expect(screen.getByRole("dialog", { name: "Quick actions" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog", { name: "Quick actions" })).toBeNull();
    expect(document.activeElement).toBe(plus);
  });

  it("no + before the job is accepted, on Accept, or once the job is locked", () => {
    for (const patch of [{ needsAcceptance: true }, { activeStage: 1 }, { locked: true }]) {
      const api = { ...(fabApi() as object), ...patch, openQuickActions: vi.fn() } as never;
      const { unmount } = render(<QuickActionsButton api={api} />);
      expect(screen.queryByRole("button", { name: "Quick actions" })).toBeNull();
      unmount();
    }
  });
});

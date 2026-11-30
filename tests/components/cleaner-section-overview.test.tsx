/**
 * Pilot "New cleaner job flow" on the Clean stage after the owner decision of
 * 2026-11-30 ("take pictures as you wish"): the arrival video lock stays;
 * after it every section is on screen in any order, with an overview that
 * only informs and navigates (no "Room done", nothing held back). Pilot off =
 * the accordion exactly as before, with no overview.
 */
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const rendered = vi.hoisted(() => ({ props: null as null | { onlySectionIds?: readonly string[]; hideExtras?: boolean } }));
vi.mock("@/components/v2/cleaner/job-actions", () => ({ EarlyCheckoutStatus: () => null }));
vi.mock("@/components/v2/cleaner/purchase-asks-card", () => ({ PurchaseAsksCard: () => null }));
vi.mock("@/components/v2/cleaner/bulk-photo-assign", () => ({ BulkPhotoAssign: () => null }));
vi.mock("@/components/v2/cleaner/media-capture", () => ({ MediaCapture: () => null }));
vi.mock("@/components/v2/cleaner/form-renderer", () => ({
  FormRenderer: (props: { onlySectionIds?: readonly string[]; hideExtras?: boolean }) => {
    rendered.props = props;
    return <output aria-label="Sections shown">{props.onlySectionIds ? props.onlySectionIds.join(",") : "all"}</output>;
  },
}));

import { StageClean } from "@/components/v2/cleaner/job-stages/stage-clean";

const schema = {
  sections: [
    { id: "arrival-evidence", title: "Arrival evidence", fields: [{ id: "arrival-walkthrough-video", type: "video", label: "Arrival walkthrough video", required: true, walkthroughVideo: "arrival" }] },
    { id: "kitchen", title: "Kitchen", fields: [{ id: "kitchen-bench", type: "photo", label: "Bench photo", required: true }] },
    { id: "bathroom", title: "Bathroom", fields: [{ id: "bath-mirror", type: "photo", label: "Mirror photo", required: true }] },
  ],
};

type Uploads = Record<string, Array<{ key: string; kind: string }>>;

function api(pilot: boolean | undefined, uploads: Uploads, options: { allowed?: string[]; reminderConfirm?: unknown } = {}) {
  return {
    schema,
    answers: {},
    uploads,
    jobTasks: [{ id: "task", title: "Water plants", source: "ADMIN", metadata: {} }],
    taskDrafts: {},
    locked: false,
    property: {},
    jobId: "job-1",
    template: { name: "Turnover" },
    bulkPool: [],
    payload: pilot === undefined ? {} : { pilots: { cleanerJobFlow: pilot }, evidenceOverride: { allowedFieldIds: options.allowed ?? [] } },
    reminderConfirm: options.reminderConfirm,
    setTask: vi.fn(),
    setActiveStage: vi.fn(),
    openBulkAssign: vi.fn(),
  } as never;
}

const video = { key: "v.mp4", kind: "video" };
const photo = (key: string) => ({ key, kind: "image" });

let events: Array<{ type: string; detail: unknown }> = [];
function record(event: Event) {
  events.push({ type: event.type, detail: (event as CustomEvent).detail });
}

beforeEach(() => {
  events = [];
  rendered.props = null;
  window.addEventListener("sneek:open-form-section", record);
  window.addEventListener("sneek:focus-field", record);
});
afterEach(() => {
  window.removeEventListener("sneek:open-form-section", record);
  window.removeEventListener("sneek:focus-field", record);
  cleanup();
});

describe("Clean stage, New cleaner job flow pilot", () => {
  it("off (or absent): every section in the accordion, no lock, no overview, the checklist shown", () => {
    for (const pilot of [false, undefined]) {
      render(<StageClean api={api(pilot, {})} />);
      expect(screen.getByLabelText("Sections shown")).toHaveTextContent("all");
      expect(screen.queryByText(/Upload the arrival video first/)).toBeNull();
      expect(screen.queryByRole("heading", { name: "Checklist sections" })).toBeNull();
      expect(screen.getByText("Water plants")).toBeInTheDocument();
      expect(rendered.props?.hideExtras).toBe(false);
      cleanup();
    }
  });

  it("on without the arrival video: only the arrival section, the checklist and extras locked (unchanged)", () => {
    render(<StageClean api={api(true, {})} />);
    expect(screen.getByText(/Upload the arrival video first/)).toBeInTheDocument();
    expect(screen.getByLabelText("Sections shown")).toHaveTextContent("arrival-evidence");
    expect(screen.queryByText("Water plants")).toBeNull();
    expect(rendered.props?.hideExtras).toBe(true);
    expect(screen.queryByRole("heading", { name: "Checklist sections" })).toBeNull();
  });

  it("on with the video: every section on screen, no one-room-at-a-time stepper and no Room done", () => {
    render(<StageClean api={api(true, { "arrival-walkthrough-video": [video] })} />);
    expect(screen.getByLabelText("Sections shown")).toHaveTextContent("all");
    expect(rendered.props?.onlySectionIds).toBeUndefined();
    expect(screen.getByText("Water plants")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Checklist sections" })).toBeInTheDocument();
    expect(screen.getByText("1 of 3 with nothing missing")).toBeInTheDocument();
    expect(screen.getByText(/Take the photos whenever it suits you, in any order/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Room done|next room|Previous room|wrap up/i })).toBeNull();
    expect(screen.queryByRole("heading", { name: /of 3$/ })).toBeNull();
  });

  it("any section can be opened in any order from Go to section, whatever is still missing elsewhere", () => {
    render(<StageClean api={api(true, { "arrival-walkthrough-video": [video] })} />);
    const select = screen.getByLabelText("Go to section");
    expect(within(select).getByRole("option", { name: "Kitchen — 1 missing" })).toBeInTheDocument();
    fireEvent.change(select, { target: { value: "bathroom" } });
    fireEvent.change(select, { target: { value: "arrival-evidence" } });
    fireEvent.change(select, { target: { value: "kitchen" } });
    expect(events.filter((event) => event.type === "sneek:open-form-section").map((event) => event.detail)).toEqual([
      { sectionId: "bathroom" },
      { sectionId: "arrival-evidence" },
      { sectionId: "kitchen" },
    ]);
    // Still the same view: nothing narrowed the form to one section.
    expect(rendered.props?.onlySectionIds).toBeUndefined();
  });

  it("a later section filled before an earlier one counts as having nothing missing; missing items jump to their question", () => {
    render(<StageClean api={api(true, { "arrival-walkthrough-video": [video], "bath-mirror": [photo("b.jpg")] })} />);
    expect(screen.getByText("2 of 3 with nothing missing")).toBeInTheDocument();
    expect(within(screen.getByLabelText("Go to section")).getByRole("option", { name: "Bathroom — nothing missing" })).toBeInTheDocument();
    expect(screen.getByText("Still missing: 1 item in 1 section")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Bench photo" }));
    expect(events).toContainEqual({ type: "sneek:focus-field", detail: { fieldId: "kitchen-bench" } });
  });

  it("everything filled: nothing missing is said, still no step to press", () => {
    const uploads = { "arrival-walkthrough-video": [video], "kitchen-bench": [photo("k.jpg")], "bath-mirror": [photo("b.jpg")] };
    render(<StageClean api={api(true, uploads)} />);
    expect(screen.getByText("3 of 3 with nothing missing")).toBeInTheDocument();
    expect(screen.getByText("Nothing missing in the checklist.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Room done|wrap up/i })).toBeNull();
  });

  it("photos the office allowed are not missing: the video lock opens and the section has nothing missing", () => {
    render(<StageClean api={api(true, {}, { allowed: ["arrival-walkthrough-video", "kitchen-bench"] })} />);
    expect(screen.queryByText(/Upload the arrival video first/)).toBeNull();
    expect(screen.getByText("2 of 3 with nothing missing")).toBeInTheDocument();
    expect(screen.getByLabelText("Sections shown")).toHaveTextContent("all");
  });

  it("an unconfirmed must-confirm room reminder shows as missing in its section and jumps to the section, not a question", () => {
    const reminderConfirm = {
      plan: { status: "ok", rooms: [{ sectionId: "kitchen", roomKey: "kitchen", items: [{ key: "office:r1", text: "Check under the sink", why: "From the office", mustConfirm: true, moment: "ROOM" }] }], leaving: [], more: [], confirmedKeys: [] },
      confirmed: new Set<string>(),
      busyKey: null,
      error: null,
      confirm: vi.fn(),
    };
    const uploads = { "arrival-walkthrough-video": [video], "kitchen-bench": [photo("k.jpg")], "bath-mirror": [photo("b.jpg")] };
    render(<StageClean api={api(true, uploads, { reminderConfirm })} />);
    expect(screen.getByText("2 of 3 with nothing missing")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Tap Done on the reminder: Check under the sink" }));
    expect(events).toContainEqual({ type: "sneek:open-form-section", detail: { sectionId: "kitchen" } });
    expect(events.some((event) => event.type === "sneek:focus-field")).toBe(false);
  });
});

/**
 * "Take pictures as you wish" (owner decision 2026-11-30), with the real form
 * renderer and Wrap up:
 * - any section opens on request (the overview's "Go to section") and can be
 *   filled while an earlier section still has something missing;
 * - Wrap up lists an unconfirmed must-confirm room reminder among the
 *   blockers, each a jump to its section, and does not disable Submit for it
 *   (the submit route decides at the time).
 */
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FormRenderer } from "@/components/v2/cleaner/form-renderer";
import { StageWrapup } from "@/components/v2/cleaner/job-stages/stage-wrapup";
import type { WorkspaceApi } from "@/components/v2/cleaner/job-stages/shared";

vi.mock("@/components/v2/cleaner/use-submission-preflight", () => ({ useSubmissionPreflight: () => [] }));
vi.mock("@/components/v2/cleaner/media-capture", () => ({ MediaCapture: () => null }));

afterEach(cleanup);

const schema = {
  sections: [
    { id: "kitchen", title: "Kitchen", fields: [{ id: "kitchen-note", type: "text", label: "Kitchen note", required: true }] },
    { id: "bathroom", title: "Bathroom", fields: [{ id: "bath-note", type: "text", label: "Bathroom note", required: true }] },
    { id: "bedroom", title: "Bedroom", fields: [{ id: "bed-note", type: "text", label: "Bedroom note", required: true }] },
  ],
};

describe("form renderer: any section, any order", () => {
  it("opens a later section on request and takes its answer while the first section is still empty", async () => {
    const onAnswer = vi.fn();
    render(
      <FormRenderer schema={schema as never} answers={{}} uploads={{}} property={{}} onAnswer={onAnswer} onUpload={vi.fn()} collapsibleSections hideExtras mode="preview" />,
    );
    // The accordion opens the first incomplete section only.
    expect(screen.queryByLabelText(/Bedroom note/)).toBeNull();
    await act(async () => {
      window.dispatchEvent(new CustomEvent("sneek:open-form-section", { detail: { sectionId: "bedroom" } }));
    });
    fireEvent.change(screen.getByLabelText(/Bedroom note/), { target: { value: "Fresh linen on both beds" } });
    expect(onAnswer).toHaveBeenCalledWith("bed-note", "Fresh linen on both beds");
    await act(async () => {
      window.dispatchEvent(new CustomEvent("sneek:open-form-section", { detail: { sectionId: "bathroom" } }));
    });
    fireEvent.change(screen.getByLabelText(/Bathroom note/), { target: { value: "Mirror polished" } });
    expect(onAnswer).toHaveBeenCalledWith("bath-note", "Mirror polished");
    // Every section header stays usable: tapping one opens it, nothing is locked.
    const headers = Array.from(document.querySelectorAll<HTMLButtonElement>("button[aria-expanded]"));
    expect(headers.map((header) => header.textContent?.trim())).toEqual(["Kitchen", "Bathroom", "Bedroom"]);
    for (const header of headers) expect(header).toBeEnabled();
  });
});

function wrapupApi(patch: Partial<WorkspaceApi> = {}): WorkspaceApi {
  return {
    timeState: { isRunning: true, completedSeconds: 0 }, locked: false, status: "IN_PROGRESS", laundryEnabled: false,
    schema, answers: { "kitchen-note": "ok", "bath-note": "ok", "bed-note": "ok" }, uploads: {}, property: {}, jobTasks: [], taskDrafts: {}, allTasksDecided: true,
    busy: null, addressLine: "Test property", jobId: "job", carryHasNew: false, finalCheckupItems: [], bulkPool: [], laundryPhoto: [], carryPhotos: [], carryNotes: [],
    requestSubmit: vi.fn(), setActiveStage: vi.fn(), ...patch,
  } as unknown as WorkspaceApi;
}

function reminderApi(confirmed: string[]) {
  return {
    plan: {
      status: "ok",
      rooms: [{ sectionId: "bathroom", roomKey: "bathroom", items: [{ key: "office:r1", text: "Check the shower drain", why: "From the office", mustConfirm: true, moment: "ROOM" }, { key: "office:r2", text: "Soft note", why: "From the office", mustConfirm: false, moment: "ROOM" }] }],
      leaving: [],
      more: [],
      confirmedKeys: [],
    },
    confirmed: new Set(confirmed),
    busyKey: null,
    error: null,
    confirm: vi.fn(),
  };
}

describe("Wrap up: must-confirm room reminders", () => {
  it("lists an unconfirmed one as a blocker that jumps to its section; Submit stays for the server to decide", () => {
    vi.useFakeTimers();
    try {
      const opened: unknown[] = [];
      const listen = (event: Event) => opened.push((event as CustomEvent).detail);
      window.addEventListener("sneek:open-form-section", listen);
      const model = wrapupApi({ reminderConfirm: reminderApi([]) as never });
      render(<StageWrapup api={model} />);
      expect(screen.getByText("1 check to finish")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: /Tap Done on the reminder: Check the shower drain/ }));
      expect(model.setActiveStage).toHaveBeenCalledWith(4);
      act(() => vi.runOnlyPendingTimers());
      expect(opened).toEqual([{ sectionId: "bathroom" }]);
      expect(screen.queryByText(/Soft note/)).toBeNull();
      expect(screen.getByRole("button", { name: "Submit & clock out" })).toBeEnabled();
      window.removeEventListener("sneek:open-form-section", listen);
    } finally {
      vi.useRealTimers();
    }
  });

  it("confirmed, in a hidden section, or no reminder plan (pilot off): nothing listed", () => {
    render(<StageWrapup api={wrapupApi({ reminderConfirm: reminderApi(["office:r1"]) as never })} />);
    expect(screen.getByText("Nothing stops the submit.")).toBeInTheDocument();
    cleanup();
    const hidden = { sections: schema.sections.map((section) => (section.id === "bathroom" ? { ...section, conditional: { fieldId: "kitchen-note", operator: "equals", value: "never" } } : section)) };
    render(<StageWrapup api={wrapupApi({ schema: hidden as never, reminderConfirm: reminderApi([]) as never })} />);
    expect(screen.queryByText(/Check the shower drain/)).toBeNull();
    cleanup();
    render(<StageWrapup api={wrapupApi({ reminderConfirm: { plan: null, confirmed: new Set(), busyKey: null, error: null, confirm: vi.fn() } as never })} />);
    expect(screen.getByText("Nothing stops the submit.")).toBeInTheDocument();
  });
});

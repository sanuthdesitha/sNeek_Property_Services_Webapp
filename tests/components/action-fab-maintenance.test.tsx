/**
 * + menu › Maintenance issue (2026-11-30). The form used to open as a second
 * dialog from a launcher card inside the Quick actions sheet, where the sheet
 * clipped it to its own box on a phone. It is now the sheet's own content, and
 * it still posts the same payload to POST /api/maintenance.
 */
import React from "react";
import fs from "node:fs";
import path from "node:path";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/components/v2/cleaner/media-capture", () => ({ MediaCapture: () => <div data-testid="media-capture" /> }));

import { ActionFab } from "@/components/v2/cleaner/job-stages/action-fab";
import { ReportMaintenance } from "@/components/v2/cleaner/report-maintenance";
import type { WorkspaceApi } from "@/components/v2/cleaner/job-stages/shared";

const AIRBNB_JOB = {
  propertyId: "prop-1",
  jobType: "AIRBNB_TURNOVER",
  property: { address: "1 Harbour St", suburb: "Sydney", state: "NSW", postcode: "2000" },
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

let fetchMock: ReturnType<typeof vi.fn>;
let load: ReturnType<typeof vi.fn>;

function workspaceApi(): WorkspaceApi {
  const api = {
    jobId: "job-1",
    locked: false,
    needsAcceptance: false,
    activeStage: 3,
    job: { jobType: "AIRBNB_TURNOVER", propertyId: "prop-1" },
    payload: { pilots: {} },
    laundryEnabled: false,
    ownStarted: true,
    hasStarted: true,
    load,
    setActiveStage: vi.fn(),
  };
  return api as unknown as WorkspaceApi;
}

function maintenancePosts(): RequestInit[] {
  return fetchMock.mock.calls.filter(([url]) => url === "/api/maintenance").map(([, init]) => init as RequestInit);
}

beforeEach(() => {
  load = vi.fn();
  fetchMock = vi.fn(async (url: string) => {
    if (url === "/api/jobs/job-1/form") return json({ job: AIRBNB_JOB });
    if (url === "/api/maintenance") return json({ id: "m-1" }, 201);
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function openMaintenanceFromFab() {
  render(<ActionFab api={workspaceApi()} />);
  fireEvent.click(screen.getByRole("button", { name: "Quick actions" }));
  fireEvent.click(screen.getByRole("button", { name: /Maintenance issue/ }));
  await screen.findByLabelText("What needs attention?");
}

it("shows the whole maintenance form inside the Quick actions sheet, with no second dialog", async () => {
  await openMaintenanceFromFab();
  const dialogs = screen.getAllByRole("dialog");
  expect(dialogs).toHaveLength(1);
  const sheet = within(dialogs[0]);
  for (const label of ["What needs attention?", "Category", "Area / room (optional)", "Recommended action", "Priority", "Details (optional)"]) {
    expect(sheet.getByLabelText(label)).toBeInTheDocument();
  }
  expect(sheet.getByRole("button", { name: "Submit report" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Report something to fix/ })).not.toBeInTheDocument();
});

it("refuses an empty title, then posts the same payload to /api/maintenance and reloads the job", async () => {
  await openMaintenanceFromFab();
  fireEvent.click(screen.getByRole("button", { name: "Submit report" }));
  expect(screen.getByText(/Add a short title/)).toBeInTheDocument();
  expect(maintenancePosts()).toHaveLength(0);

  fireEvent.change(screen.getByLabelText("What needs attention?"), { target: { value: " Cracked bedside lamp " } });
  fireEvent.change(screen.getByLabelText("Category"), { target: { value: "LIGHTING" } });
  fireEvent.change(screen.getByLabelText("Area / room (optional)"), { target: { value: "Master bedroom" } });
  fireEvent.change(screen.getByLabelText("Recommended action"), { target: { value: "REPAIR" } });
  fireEvent.change(screen.getByLabelText("Priority"), { target: { value: "HIGH" } });
  fireEvent.change(screen.getByLabelText("Details (optional)"), { target: { value: "Shade is split." } });
  fireEvent.click(screen.getByRole("button", { name: "Submit report" }));

  expect(await screen.findByText("Reported. Added to the maintenance tracker.")).toBeInTheDocument();
  const posts = maintenancePosts();
  expect(posts).toHaveLength(1);
  expect(posts[0].method).toBe("POST");
  expect(JSON.parse(String(posts[0].body))).toEqual({
    propertyId: "prop-1",
    jobId: "job-1",
    category: "LIGHTING",
    area: "Master bedroom",
    title: "Cracked bedside lamp",
    description: "Shade is split.",
    recommendedAction: "REPAIR",
    priority: "HIGH",
  });
  expect(screen.getByLabelText("What needs attention?")).toHaveValue("");
  expect(load).toHaveBeenCalledTimes(1);
});

it("keeps what was typed when the server refuses the report", async () => {
  await openMaintenanceFromFab();
  fetchMock.mockImplementationOnce(async () => json({ error: "Maintenance reports are for Airbnb turnovers." }, 400));
  fireEvent.change(screen.getByLabelText("What needs attention?"), { target: { value: "Loose tap" } });
  fireEvent.click(screen.getByRole("button", { name: "Submit report" }));
  expect(await screen.findByText("Maintenance reports are for Airbnb turnovers.")).toBeInTheDocument();
  expect(screen.getByLabelText("What needs attention?")).toHaveValue("Loose tap");
  expect(screen.queryByText("Reported. Added to the maintenance tracker.")).not.toBeInTheDocument();
  expect(load).not.toHaveBeenCalled();
});

it("says so when the job cannot be read, and Try again reads it again", async () => {
  fetchMock.mockImplementationOnce(async () => json({ error: "nope" }, 500));
  render(<ReportMaintenance jobId="job-1" embedded />);
  expect(screen.getByRole("status")).toHaveTextContent("Loading this job");
  expect(await screen.findByText(/Could not load this job's property/)).toBeInTheDocument();
  expect(screen.queryByLabelText("What needs attention?")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByLabelText("What needs attention?")).toBeInTheDocument();
});

it("the job page card still opens the form in its own dialog", async () => {
  render(<ReportMaintenance jobId="job-1" />);
  fireEvent.click(await screen.findByRole("button", { name: /Report something to fix/ }));
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).getByLabelText("What needs attention?")).toBeInTheDocument();
  expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeInTheDocument();
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/jobs/job-1/form", { cache: "no-store" }));
});

it("the rise animation does not stay applied, so a sheet never becomes the box its fixed dialogs are clipped to", () => {
  const css = fs.readFileSync(path.resolve("app/v2/estate.css"), "utf8");
  const rule = css.match(/\[data-skin="estate"\] \.e-rise \{ animation: e-rise ([^}]*)\}/);
  expect(rule).not.toBeNull();
  expect(rule![1]).toMatch(/\bbackwards\b/);
  expect(rule![1]).not.toMatch(/\b(both|forwards)\b/);
});

/**
 * Batch A, "Job page shell" (2026-12-17): the cleaner job screen's gold hero
 * (compact once the clean has started), the five-segment progress bar and the
 * one bottom dock (timer, Pause / Resume, the next step and +).
 *
 * Every header tool survives the move: Back to Today, status, Navigate, Call,
 * Property info with its count, the copyable address, the date and job number.
 * Pause / Resume moved from the header to the dock.
 */
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a>,
}));

import { JobHeader, heroIsCompact } from "@/components/v2/cleaner/job-stages/job-header";
import { StageNav } from "@/components/v2/cleaner/job-stages/stage-nav";
import { StageFooterNav } from "@/components/v2/cleaner/job-stages/stage-footer";
import type { WorkspaceApi } from "@/components/v2/cleaner/job-stages/shared";

afterEach(() => cleanup());

function shellApi(patch: Partial<WorkspaceApi> = {}): WorkspaceApi {
  return {
    jobId: "job-1",
    status: "ASSIGNED",
    locked: false,
    needsAcceptance: false,
    hasStarted: false,
    ownStarted: false,
    hasCheckin: false,
    propertyCode: "The Bondi Studio",
    addressLine: "42 Campbell Parade, Bondi Beach NSW 2026",
    navUrl: "https://www.google.com/maps/dir/?api=1&destination=42",
    jobTypeLabel: "Airbnb turnover",
    expectedDurationMinutes: 180,
    formatDurationMinutes: (minutes: number) => `${minutes / 60} h`,
    job: { jobNumber: "JOB-000001", scheduledDate: "2026-12-17T00:00:00.000Z", startTime: "10:00", dueTime: "14:00" },
    payload: { keyPickupLocation: "Lockbox by the gate" },
    readFirstItems: [{ id: "r1" }],
    timingRules: null,
    timeState: null,
    busy: null,
    activeStage: 3,
    setActiveStage: vi.fn(),
    startGateBlocks: false,
    clockInDisabled: false,
    clockInStatus: null,
    propertyCodeConfirmed: true,
    laundryBagConfirmRequired: false,
    laundryBagConfirmed: false,
    clockIn: vi.fn(),
    pauseClock: vi.fn(),
    openInfoDrawer: vi.fn(),
    openContactSheet: vi.fn(),
    openQuickActions: vi.fn(),
    ...patch,
  } as unknown as WorkspaceApi;
}

describe("job hero", () => {
  it("before clock-in: the full gold hero keeps every header tool", () => {
    const api = shellApi();
    render(<JobHeader api={api} />);
    expect(screen.getByRole("heading", { level: 1, name: "The Bondi Studio" })).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByRole("link", { name: "Back to Today" })).toHaveAttribute("href", "/v2/cleaner");
    expect(screen.getByText("Assigned")).toBeInTheDocument();
    const hero = screen.getByRole("region", { name: "Job summary" });
    expect(within(hero).getByText("10:00")).toBeInTheDocument();
    expect(within(hero).getByText("to 14:00")).toBeInTheDocument();
    expect(within(hero).getByText("Airbnb turnover · 3 h")).toBeInTheDocument();
    expect(within(hero).getByText(/JOB-000001/)).toBeInTheDocument();
    expect(within(hero).getByRole("link", { name: "Navigate" })).toHaveAttribute("href", api.navUrl);
    fireEvent.click(within(hero).getByRole("button", { name: "Call" }));
    expect(api.openContactSheet).toHaveBeenCalledTimes(1);
    const info = within(hero).getByRole("button", { name: "Property info" });
    expect(info).toHaveTextContent("2"); // one read-first item + key pickup
    fireEvent.click(info);
    expect(api.openInfoDrawer).toHaveBeenCalledTimes(1);
    expect(within(hero).getByRole("button", { name: "Copy address" })).toHaveTextContent("42 Campbell Parade");
    // The clock controls live in the dock now.
    expect(screen.queryByRole("button", { name: /Pause clock|Resume clock/ })).toBeNull();
  });

  it("goes compact once the clean has started, keeping the same tools", () => {
    expect(heroIsCompact({ hasStarted: false, locked: false })).toBe(false);
    expect(heroIsCompact({ hasStarted: true, locked: false })).toBe(true);
    expect(heroIsCompact({ hasStarted: true, locked: true })).toBe(false);
    render(<JobHeader api={shellApi({ hasStarted: true, status: "IN_PROGRESS" })} />);
    const hero = screen.getByRole("region", { name: "Job summary" });
    expect(within(hero).getByRole("heading", { level: 1, name: "The Bondi Studio" })).toBeInTheDocument();
    expect(within(hero).getByText("10:00–14:00")).toBeInTheDocument();
    expect(within(hero).getByRole("link", { name: "Navigate" })).toBeInTheDocument();
    for (const name of ["Call", "Property info", "Copy address"]) {
      expect(within(hero).getByRole("button", { name })).toBeInTheDocument();
    }
    expect(within(hero).queryByText("to 14:00")).toBeNull();
  });

  it("says when the time or date is missing instead of showing a blank", () => {
    render(<JobHeader api={shellApi({ job: { jobNumber: "", scheduledDate: null, startTime: null, dueTime: null }, navUrl: "" })} />);
    const hero = screen.getByRole("region", { name: "Job summary" });
    expect(within(hero).getByText("time not set")).toBeInTheDocument();
    expect(within(hero).getByText("Date not set")).toBeInTheDocument();
    expect(within(hero).getByRole("button", { name: "Navigate" })).toBeDisabled();
  });
});

describe("progress bar", () => {
  it("names the stage and its step, and keeps reachability", () => {
    const api = shellApi({ activeStage: 3 });
    render(<StageNav api={api} />);
    const nav = screen.getByRole("navigation", { name: "Job progress" });
    expect(within(nav).getByText("Step 3 of 5")).toBeInTheDocument();
    const buttons = within(nav).getAllByRole("button");
    expect(buttons).toHaveLength(5);
    expect(buttons[2]).toHaveAttribute("aria-current", "step");
    expect(buttons[0]).toBeDisabled(); // Accept is a record once accepted
    expect(buttons[3]).toBeDisabled(); // Clean needs a clock-in
    expect(buttons[4]).toBeDisabled();
    fireEvent.click(buttons[1]); // going back a stage is the bar's job now
    expect(api.setActiveStage).toHaveBeenCalledWith(2);
  });
});

describe("bottom dock", () => {
  it("Set up before clock-in: the clock-in button, its reason as the hint and the +", () => {
    const api = shellApi({ activeStage: 3 });
    render(<StageFooterNav api={api} />);
    const clockIn = screen.getByRole("button", { name: /Clock in and start/ });
    expect(clockIn).toHaveAttribute("data-tour", "cleaner.job.checkIn");
    expect(screen.getByText("Clock in records your time and location.")).toHaveAttribute("data-tour", "cleaner.job.locationNotice");
    expect(screen.getByRole("status")).toHaveAttribute("aria-live", "polite");
    fireEvent.click(screen.getByRole("button", { name: "Quick actions" }));
    expect(api.openQuickActions).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: /Pause clock/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Back/ })).toBeNull();
  });

  it("Clean while the clock runs: timer, Pause, Next: Wrap up and +", () => {
    const api = shellApi({
      activeStage: 4,
      hasStarted: true,
      ownStarted: true,
      status: "IN_PROGRESS",
      timeState: { isRunning: true, completedSeconds: 600, activeStartedAt: new Date().toISOString() },
    });
    render(<StageFooterNav api={api} />);
    fireEvent.click(screen.getByRole("button", { name: "Pause clock" }));
    expect(api.pauseClock).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: /Next: Wrap up/ }));
    expect(api.setActiveStage).toHaveBeenCalledWith(5);
    expect(screen.getByRole("button", { name: "Quick actions" })).toBeInTheDocument();
    expect(screen.getByText(/10m|0:10|10 min/)).toBeInTheDocument();
  });

  it("a paused job offers Resume in the dock", () => {
    const api = shellApi({ activeStage: 4, hasStarted: true, status: "PAUSED", timeState: { isRunning: false, completedSeconds: 900 } });
    render(<StageFooterNav api={api} />);
    fireEvent.click(screen.getByRole("button", { name: "Resume clock" }));
    expect(api.clockIn).toHaveBeenCalledTimes(1);
  });

  it("no dock on Accept or once the job is locked", () => {
    const { rerender } = render(<StageFooterNav api={shellApi({ activeStage: 1, needsAcceptance: true })} />);
    expect(screen.queryByRole("button", { name: "Quick actions" })).toBeNull();
    rerender(<StageFooterNav api={shellApi({ activeStage: 4, hasStarted: true, locked: true })} />);
    expect(screen.queryByRole("button", { name: "Quick actions" })).toBeNull();
  });
});

describe("dock placement", () => {
  it("is fixed to the bottom, with a spacer so the page end stays clear", () => {
    render(<StageFooterNav api={shellApi({ activeStage: 2 })} />);
    const plus = screen.getByRole("button", { name: "Quick actions" });
    const bar = plus.closest(".fixed") as HTMLElement;
    expect(bar).not.toBeNull();
    expect(bar.className).toContain("bottom-0");
    expect(bar.className).toContain("lg:left-60"); // clear of the desktop sidebar
    expect(bar.previousElementSibling).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByRole("button", { name: /Next: Set up/ })).toBeInTheDocument();
  });
});

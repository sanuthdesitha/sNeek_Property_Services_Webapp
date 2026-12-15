import React from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  JobCard,
  JobDayGroup,
  JobsLoadFailed,
  JobsSearchDisclosure,
  NextUpCard,
  type CleanerJobCardView,
} from "@/components/v2/cleaner/jobs/jobs-list-parts";
import { parseJobsListQuery } from "@/lib/cleaner/jobs-list-view";

afterEach(() => cleanup());

const TODAY = "2026-12-16";

function job(overrides: Partial<CleanerJobCardView> = {}): CleanerJobCardView {
  return {
    id: "j1",
    propertyName: "Jackson-Pratt Harbourside Residence",
    suburb: "Bondi",
    address: "1 Beach Rd, Bondi NSW 2026",
    jobTypeLabel: "Airbnb Turnover",
    status: "ASSIGNED",
    dateKey: TODAY,
    startTime: "10:00",
    dueTime: "14:00",
    sameDayCheckin: false,
    sameDayCheckinTime: null,
    timingBadges: null,
    pending: false,
    directionsHref: "https://www.google.com/maps/dir/?api=1&destination=x",
    ...overrides,
  };
}

describe("cleaner jobs list cards", () => {
  it("links the whole card to the job and keeps Directions a separate link", () => {
    render(<ul><JobCard job={job()} /></ul>);
    const open = screen.getByRole("link", { name: "Jackson-Pratt Harbourside Residence" });
    expect(open).toHaveAttribute("href", "/v2/cleaner/jobs/j1");
    const directions = screen.getByRole("link", { name: /Directions to Jackson-Pratt/ });
    expect(directions).toHaveAttribute("target", "_blank");
    expect(open.contains(directions)).toBe(false);
    expect(directions.contains(open)).toBe(false);
    expect(screen.getByText("Assigned")).toBeInTheDocument();
    expect(screen.getByText("10:00")).toBeInTheDocument();
    expect(screen.getByText("to 14:00")).toBeInTheDocument();
  });

  it("says when no time is set and omits Directions when there is none", () => {
    render(<ul><JobCard job={job({ startTime: null, dueTime: null, directionsHref: null, status: "SUBMITTED" })} /></ul>);
    expect(screen.getByText("Time not set")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Directions/ })).toBeNull();
    expect(screen.getByText("Submitted")).toBeInTheDocument();
  });

  it("names the day group and counts its jobs", () => {
    render(
      <JobDayGroup dateKey="2026-12-17" todayKey={TODAY} count={2}>
        <JobCard job={job()} />
      </JobDayGroup>,
    );
    const region = screen.getByRole("region", { name: /Tomorrow/ });
    expect(within(region).getByText("Thu 17 Dec")).toBeInTheDocument();
    expect(within(region).getByText("2 jobs")).toBeInTheDocument();
  });

  it("features the next job with Open job and Directions", () => {
    render(<NextUpCard job={job({ dateKey: "2026-12-18" })} kind="next" todayKey={TODAY} />);
    expect(screen.getByRole("heading", { level: 2, name: "Jackson-Pratt Harbourside Residence" })).toBeInTheDocument();
    expect(screen.getByText("Next up · Fri 18 Dec")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Open job/ })).toHaveAttribute("href", "/v2/cleaner/jobs/j1");
    expect(screen.getByRole("link", { name: /Directions/ })).toBeInTheDocument();
  });

  it("calls a started job the current job", () => {
    render(<NextUpCard job={job({ status: "IN_PROGRESS" })} kind="current" todayKey={TODAY} />);
    expect(screen.getByText("Your current job")).toBeInTheDocument();
    expect(screen.getByText("In progress")).toBeInTheDocument();
  });

  it("reports a failed read as a failure, not an empty schedule", () => {
    render(<JobsLoadFailed />);
    expect(screen.getByRole("alert")).toHaveTextContent("could not be loaded");
    expect(screen.getByRole("alert")).toHaveTextContent("not an empty schedule");
  });
});

describe("cleaner jobs search and dates", () => {
  it("starts closed without filters, with labelled inputs", () => {
    const { container } = render(<JobsSearchDisclosure query={parseJobsListQuery(undefined, TODAY)} />);
    expect(container.querySelector("details")).not.toHaveAttribute("open");
    expect(screen.getByLabelText("Property or suburb")).toHaveAttribute("name", "q");
    expect(screen.getByLabelText("From")).toHaveAttribute("type", "date");
    expect(screen.getByLabelText("To")).toHaveAttribute("type", "date");
    expect(screen.queryByRole("link", { name: "Clear filters" })).toBeNull();
  });

  it("opens with the active search and range, and keeps History", () => {
    const query = parseJobsListQuery({ scope: "history", q: "Bondi", from: "2026-12-01", to: "2026-12-05" }, TODAY);
    const { container } = render(<JobsSearchDisclosure query={query} />);
    expect(container.querySelector("details")).toHaveAttribute("open");
    expect(screen.getByLabelText("Property or suburb")).toHaveValue("Bondi");
    expect(screen.getByLabelText("From")).toHaveValue("2026-12-01");
    expect(container.querySelector('input[name="scope"]')).toHaveValue("history");
    expect(screen.getByRole("link", { name: "Clear filters" })).toHaveAttribute("href", "/v2/cleaner/jobs?scope=history");
  });

  it("does not carry a date chip's range into a later search", () => {
    const { container } = render(<JobsSearchDisclosure query={parseJobsListQuery({ preset: "today" }, TODAY)} />);
    expect(container.querySelector("details")).not.toHaveAttribute("open");
    expect(screen.getByLabelText("From")).toHaveValue("");
    expect(screen.getByLabelText("To")).toHaveValue("");
  });
});

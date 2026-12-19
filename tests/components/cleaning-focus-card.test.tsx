/**
 * Today's cleaning focus card (2026-12-18): a priority list of each focus with
 * the cleaner's jobs today it applies to; nothing when none applies.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CleaningFocusCard } from "@/components/v2/cleaner/today/cleaning-focus-card";

const item = {
  focusId: "f1",
  title: "Inside wardrobes",
  instructions: "Vacuum shelves and wipe the rail.",
  startDate: "2026-12-14",
  endDate: "2026-12-20",
  heading: "This week's focus",
  proofRequired: true,
  jobs: [
    { jobId: "j1", time: "10:00", propertyName: "Bondi Apartment" },
    { jobId: "j2", time: null, propertyName: "Manly Loft" },
  ],
};

describe("CleaningFocusCard", () => {
  it("lists each focus with links to today's jobs it applies to", () => {
    render(<CleaningFocusCard focus={{ status: "active", items: [item, { ...item, focusId: "f2", title: "Oven", jobs: [{ jobId: "j3", time: "13:00", propertyName: "Coogee House" }] }] }} />);
    expect(screen.getByRole("heading", { name: /priority today: cleaning focus/i })).toBeTruthy();
    expect(screen.getByText("Inside wardrobes")).toBeTruthy();
    expect(screen.getByRole("link", { name: /10:00\s*Bondi Apartment/ }).getAttribute("href")).toBe("/v2/cleaner/jobs/j1");
    expect(screen.getByRole("link", { name: /TBC\s*Manly Loft/ })).toBeTruthy();
    expect(screen.getByText("Oven")).toBeTruthy();
    expect(screen.queryByText(/every property/i)).toBeNull();
    expect(screen.getAllByText(/add a photo in wrap up/i)).toHaveLength(2);
  });

  it("draws nothing when no job today has a focus, and says when it could not be loaded", () => {
    const { container } = render(<CleaningFocusCard focus={{ status: "none" }} />);
    expect(container.textContent).toBe("");
    render(<CleaningFocusCard focus={{ status: "unavailable" }} />);
    expect(screen.getByRole("status").textContent).toMatch(/could not be loaded/i);
  });
});

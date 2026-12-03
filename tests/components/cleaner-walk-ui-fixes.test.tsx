/**
 * Walk 2026-12-03 UI fixes: F6 (clock-in status line), F14/F15 (lost item
 * form messages) and F23 (QA feedback link on the submitted screen).
 */
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/v2/cleaner/media-capture", () => ({ MediaCapture: () => <p>Photo picker</p> }));
vi.mock("@/components/v2/admin/lost-found/lost-found-photo", () => ({ LostFoundLightbox: () => null, LostFoundThumb: () => null }));

import { StageFooterNav } from "@/components/v2/cleaner/job-stages/stage-footer";
import { LostFoundForm, REPORTED_MESSAGE } from "@/components/v2/cleaner/lost-found-form";
import { CLOCK_IN_LOCATING_TEXT } from "@/components/v2/cleaner/active-job-conflict";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function footerApi(clockInStatus: string | null) {
  return {
    activeStage: 3, needsAcceptance: false, hasStarted: false, locked: false, ownStarted: false, hasCheckin: false,
    startGateBlocks: false, busy: clockInStatus ? "clockin" : null, clockInDisabled: false, clockInStatus,
    propertyCodeConfirmed: true, laundryBagConfirmRequired: false, laundryBagConfirmed: false,
    setActiveStage: vi.fn(), clockIn: vi.fn(),
  } as never;
}

describe("F6 clock-in status", () => {
  it("shows a plain, politely announced line while waiting for a location", () => {
    const { rerender } = render(<StageFooterNav api={footerApi(null)} />);
    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(status).toHaveTextContent("");
    rerender(<StageFooterNav api={footerApi(CLOCK_IN_LOCATING_TEXT)} />);
    expect(screen.getByRole("status")).toHaveTextContent("Getting your location… this can take up to 15 seconds.");
  });
});

describe("F14/F15 lost item form", () => {
  function stub(post: (body: any) => Response) {
    const items: any[] = [];
    const fetchMock = vi.fn(async (url: string, options?: RequestInit) => {
      if (options?.method === "POST") {
        const body = JSON.parse(String(options.body));
        items.push({ id: `i${items.length}`, itemName: body.itemName, foundLocation: null, status: "REPORTED", propertyName: "Bondi", photos: [], createdAt: "2026-12-03T01:00:00Z" });
        return post(body);
      }
      return new Response(JSON.stringify({ items }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }
  it("says 'Enter the item name' on the field and focuses it; nothing is sent", async () => {
    const fetchMock = stub(() => new Response("{}"));
    render(<LostFoundForm jobs={[{ id: "job-1", label: "Bondi" }]} />);
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: /Report found item/ }));
    const input = screen.getByPlaceholderText("e.g. Silver watch");
    expect(screen.getByText("Enter the item name")).toBeInTheDocument();
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAttribute("aria-describedby", "lost-found-item-name-error");
    expect(document.activeElement).toBe(input);
    expect(fetchMock.mock.calls.filter(([, o]) => o?.method === "POST")).toHaveLength(0);
  });
  it("confirms a report (announced) and lists it, without showing an office notification warning as a failure", async () => {
    stub(() => new Response(JSON.stringify({ id: "i0", notificationWarning: "Office alert could not be queued." }), { status: 201 }));
    render(<LostFoundForm jobs={[{ id: "job-1", label: "Bondi" }]} />);
    await act(async () => {});
    fireEvent.change(screen.getByPlaceholderText("e.g. Silver watch"), { target: { value: "Silver watch" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Report found item/ })); });
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(REPORTED_MESSAGE));
    expect(screen.getByRole("status")).toHaveAttribute("aria-live", "polite");
    expect(screen.getByText("Silver watch")).toBeInTheDocument();
    expect(screen.queryByText(/could not be queued/)).not.toBeInTheDocument();
  });
});

describe("F23 submitted screen", () => {
  it("points at More › QA feedback, linked to the quality page", async () => {
    const source = await import("node:fs").then((fs) => fs.readFileSync("components/v2/cleaner/job-stages/submitted-summary.tsx", "utf8"));
    expect(source).not.toContain("My performance");
    expect(source).toContain('href="/v2/cleaner/quality"');
    expect(source).toContain("More › QA feedback");
  });
});

describe("F1 phone tab links", () => {
  it("give the key before the props spread, so the tab's children are not an unkeyed list", async () => {
    const source = await import("node:fs").then((fs) => fs.readFileSync("components/v2/portal/portal-shell.tsx", "utf8"));
    const tab = source.slice(source.indexOf("function renderTab"));
    const link = tab.slice(tab.indexOf("<Link"), tab.indexOf("href={item.href}"));
    expect(link.indexOf("key={item.href}")).toBeGreaterThan(-1);
    expect(link.indexOf("key={item.href}")).toBeLessThan(link.indexOf("{...item.tour}"));
  });
});

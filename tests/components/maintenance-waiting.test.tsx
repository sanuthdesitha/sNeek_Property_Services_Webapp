/** The maintenance page's 30-second check: a failed check is never "open"; open counts down, then reloads once. */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MaintenanceWaiting } from "@/components/shared/maintenance-waiting";

const CLOSED = { closed: true, message: "Upgrading sNeek, back soon.", expectedBackAt: null };
const reload = vi.fn();
const assign = vi.fn();
const originalLocation = window.location;

function answer(body: unknown, ok = true) {
  return Promise.resolve({ ok, status: ok ? 200 : 503, json: () => Promise.resolve(body) } as Response);
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(window, "location", { configurable: true, value: { pathname: "/v2/cleaner", reload, assign } });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  reload.mockReset();
  assign.mockReset();
  Object.defineProperty(window, "location", { configurable: true, value: originalLocation });
});

describe("maintenance waiting page", () => {
  it("says a failed check failed and stays closed", async () => {
    vi.stubGlobal("fetch", vi.fn(() => answer(null, false)));
    render(<MaintenanceWaiting initial={CLOSED} timezone="Australia/Sydney" />);
    fireEvent.click(screen.getByRole("button", { name: /check now/i }));
    await flush();
    expect(screen.getByText(/Could not check just now/)).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toMatch(/improvements/);
    expect(reload).not.toHaveBeenCalled();
  });

  it("checks every 30 seconds, then says it is back and reloads once after 5 seconds", async () => {
    const fetchMock = vi.fn(() => answer({ closed: false, message: null, expectedBackAt: null }));
    vi.stubGlobal("fetch", fetchMock);
    render(<MaintenanceWaiting initial={CLOSED} timezone="Australia/Sydney" />);
    expect(fetchMock).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    await flush();
    expect(fetchMock).toHaveBeenCalledWith("/api/public/system-status", expect.objectContaining({ cache: "no-store" }));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("We’re back");
    await act(async () => {
      vi.advanceTimersByTime(4_000);
    });
    expect(reload).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(1_000);
    });
    expect(reload).toHaveBeenCalledTimes(1);
    await act(async () => {
      vi.advanceTimersByTime(5_000);
    });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("does not check or reopen in the administrator preview", async () => {
    const fetchMock = vi.fn(() => answer({ closed: false }));
    vi.stubGlobal("fetch", fetchMock);
    render(<MaintenanceWaiting initial={CLOSED} timezone="Australia/Sydney" preview />);
    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByText(/does not check or reopen/)).toBeTruthy();
  });
});

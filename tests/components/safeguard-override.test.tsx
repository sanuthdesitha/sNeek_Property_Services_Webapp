/**
 * "Send anyway?" for manual sends a sending safeguard stopped (2026-12-19):
 * asks only for an overridable block, repeats the same request once with the
 * override, asks again for a second safeguard, and returns the refusal
 * untouched on "Not now" or when nothing can be overridden.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SafeguardOverrideHost, sendWithSafeguardOverride } from "@/components/v2/shared/safeguard-override";

function refused(reason: string, overridable = true): Response {
  return new Response(JSON.stringify({ error: `Not sent (sending safeguard): ${reason}.`, safeguard: { code: "SAFEGUARD_BLOCKED", reason, label: reason.toLowerCase(), overridable, hint: null } }), { status: 409 });
}

function bodyOf(call: unknown[]): Record<string, unknown> {
  return JSON.parse(String((call[1] as RequestInit).body)) as Record<string, unknown>;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("sendWithSafeguardOverride", () => {
  it("asks, then repeats the same request with the override", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(refused("QUIET_HOURS"))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<SafeguardOverrideHost />);
    const pending = sendWithSafeguardOverride("/api/admin/invoices/i1/send", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ to: "a@b.test" }) });
    await screen.findByText("Send anyway?");
    expect(screen.getByText(/quiet hours \(dropped; the inbox copy remains\)/)).toBeTruthy();
    expect(screen.getByText("Sending anyway is recorded under your name.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Send anyway" }));
    const response = await pending;
    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(bodyOf(fetchMock.mock.calls[1])).toEqual({ to: "a@b.test", safeguardOverride: { reasons: ["QUIET_HOURS"] } });
  });

  it("asks again for a second safeguard and sends both reasons", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(refused("DUPLICATE"))
      .mockResolvedValueOnce(refused("QUIET_HOURS"))
      .mockResolvedValueOnce(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<SafeguardOverrideHost />);
    const pending = sendWithSafeguardOverride("/send", { method: "POST" });
    fireEvent.click(await screen.findByRole("button", { name: "Send anyway" }));
    await screen.findByText(/Already overridden for this send: identical message already sent recently/);
    fireEvent.click(screen.getByRole("button", { name: "Send anyway" }));
    expect((await pending).status).toBe(200);
    expect(bodyOf(fetchMock.mock.calls[2])).toEqual({ safeguardOverride: { reasons: ["DUPLICATE", "QUIET_HOURS"] } });
  });

  it("returns the refusal unchanged on Not now", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(refused("QUIET_HOURS"));
    vi.stubGlobal("fetch", fetchMock);
    render(<SafeguardOverrideHost />);
    const pending = sendWithSafeguardOverride("/send", { method: "POST", body: "{}" });
    fireEvent.click(await screen.findByRole("button", { name: "Not now" }));
    const response = await pending;
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: string }).error).toMatch(/^Not sent/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not ask when the safeguard cannot be overridden here", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(refused("EMERGENCY_STOP", false));
    vi.stubGlobal("fetch", fetchMock);
    render(<SafeguardOverrideHost />);
    let response!: Response;
    await act(async () => { response = await sendWithSafeguardOverride("/send", { method: "POST", body: "{}" }); });
    expect(response.status).toBe(409);
    expect(screen.queryByText("Send anyway?")).toBeNull();
  });

  it("does not ask for an ordinary failure or without a mounted host", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ error: "nope" }), { status: 502 })));
    expect((await sendWithSafeguardOverride("/send", { method: "POST" })).status).toBe(502);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(refused("QUIET_HOURS")));
    await waitFor(async () => expect((await sendWithSafeguardOverride("/send", { method: "POST" })).status).toBe(409));
  });
});

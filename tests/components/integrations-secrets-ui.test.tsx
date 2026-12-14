/**
 * Security review 2026-12-14: the integrations settings show a secret only as
 * Set / Not set, an empty secret field is not sent (so it cannot wipe the
 * stored one), and Clear sends an explicit `_clear` with the password.
 */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { IntegrationsSection } from "@/components/v2/admin/settings/integrations-section";

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubApi() {
  const calls: Array<{ method: string; body: unknown }> = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === "PATCH") {
      calls.push({ method: "PATCH", body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    return new Response(JSON.stringify({
      masked: { stripeSecretKey: "", emailFrom: "nore•••.com", paypalSandbox: false },
      secrets: { stripeSecretKey: true, resendApiKey: false },
      encryptionAvailable: false,
      locked: {},
    }), { status: 200 });
  }));
  return calls;
}

describe("integrations secrets", () => {
  it("shows set / not set, never a value, and warns when encryption is off", async () => {
    stubApi();
    render(<IntegrationsSection />);
    const stripe = await screen.findByLabelText(/Secret key/);
    expect((stripe as HTMLInputElement).value).toBe("");
    expect(stripe.getAttribute("placeholder")).toMatch(/Saved/);
    expect(screen.getByText(/no ENCRYPTION_KEY/)).toBeTruthy();
  });

  it("Clear sends _clear with the password; an emptied field is not sent", async () => {
    const calls = stubApi();
    render(<IntegrationsSection />);
    const stripe = await screen.findByLabelText(/Secret key/);
    fireEvent.change(stripe, { target: { value: "x" } });
    fireEvent.change(stripe, { target: { value: "" } });
    expect(screen.queryByText(/unsaved change/)).toBeNull();

    fireEvent.click(screen.getAllByRole("button", { name: "Clear" })[0]);
    fireEvent.change(screen.getByLabelText("Confirm your account password"), { target: { value: "pw" } });
    fireEvent.click(screen.getByRole("button", { name: "Save all changes" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].body).toEqual({ _clear: ["stripeSecretKey"], _password: "pw" });
  });
});

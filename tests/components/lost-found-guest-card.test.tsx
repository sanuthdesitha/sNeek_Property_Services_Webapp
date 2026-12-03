/**
 * The lost and found guest card (2026-12-03): relay addresses are labelled,
 * phones display as +61, and suggestions are only applied by one click.
 */
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ItemGuestCard } from "@/components/v2/admin/lost-found/item-guest-card";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function item(overrides: Record<string, unknown> = {}) {
  return {
    id: "item-1", propertyId: "p", jobId: null, reservationId: null, guestSource: null, jobHasBooking: null,
    guestName: null, guestContact: null, guestEmail: null, booking: null, clientName: "Harbour Stays", ...overrides,
  } as never;
}
const booking = { id: "booking-1", guestName: "Priya Patel", guestPhone: null, guestEmail: null, reservationCode: "HMXYZ98765", source: "airbnb", startDate: "2026-11-29T00:00:00.000Z", endDate: "2026-12-03T00:00:00.000Z", partyLabel: null };

describe("lost and found guest card", () => {
  it("labels a relay address and shows an Australian phone as +61 without changing what is stored", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ booking: null, guestSubmission: null }))));
    await act(async () => {
      render(<ItemGuestCard item={item({ guestSource: "BOOKING", guestName: "Priya Patel", guestContact: "0412 345 678", guestEmail: "p@guest.airbnb.com" })} timeZone="Australia/Sydney" save={vi.fn()} />);
    });
    expect(screen.getByText("relay address (messages go through the booking site)")).toBeInTheDocument();
    const phone = screen.getByRole("link", { name: "+61 412 345 678" });
    expect(phone).toHaveAttribute("href", "tel:+61412345678");
  });
  it("offers the one checkout-day booking and the guest's own details; each is applied only by its button", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ booking, guestSubmission: { requestId: "req-1", name: "Ana Ruiz", email: "ana@example.invalid", phone: null, submittedAt: "2026-12-03T02:00:00.000Z" } }))));
    const save = vi.fn(async () => true);
    const take = vi.fn(async () => true);
    await act(async () => {
      render(<ItemGuestCard item={item()} timeZone="Australia/Sydney" save={save} takeGuestDetails={take} />);
    });
    expect(screen.getByText("One booking checked out at this property that day")).toBeInTheDocument();
    expect(screen.getByText("From the guest (their return request)")).toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();
    expect(take).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Use this booking" })); });
    expect(save).toHaveBeenCalledWith({ reservationId: "booking-1" }, "Guest taken from the booking");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Use these details" })); });
    expect(take).toHaveBeenCalledWith("req-1");
  });
});

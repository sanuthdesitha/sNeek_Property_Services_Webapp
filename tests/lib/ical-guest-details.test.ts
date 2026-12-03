/**
 * Guest details from booking feeds (owner report 2026-12-03). Feed shapes are
 * inferred, not copied from a live feed (none is in the repository).
 */
import { describe, expect, it } from "vitest";
import {
  BLOCKED_SUMMARY_PATTERNS, PLACEHOLDER_SUMMARIES, RELAY_EMAIL_DOMAINS, UNKNOWN_VALUES,
  classifyLabel, codeFromReservationUrl, deriveGuestName, isBlockedBooking, isRelayEmail, parseGuestDescription,
} from "@/lib/ical/guest-details";
import { displayEmail, displayPhone } from "@/lib/lost-found/guest-display";

describe("guest name derivation", () => {
  it.each([
    ["Priya Patel", "Priya Patel"],
    ["Reserved - Jane Doe", "Jane Doe"],
    ["Jane Doe (HMABC12345)", "Jane Doe"],
    ["Booking.com - Mark Lee", "Mark Lee"],
    ["Anna Kim - Airbnb", "Anna Kim"],
    ["José O'Brien-Smith", "José O'Brien-Smith"],
    ["John S.", "John S."],
  ])("accepts %j as %j", (summary, name) => {
    expect(deriveGuestName({ summary })).toBe(name);
  });
  it.each(["Reserved", "Not available", "Airbnb (Not available)", "CLOSED - Not available", "Blocked", "Unavailable", "Owner stay", "Busy", "Airbnb", "Booking.com", "2 guests", "HMABC12345", "guest@example.com", "", "   "])("refuses %j", (summary) => {
    expect(deriveGuestName({ summary })).toBeNull();
  });
  it("prefers an explicit DESCRIPTION name line, refusing a placeholder there too", () => {
    expect(deriveGuestName({ summary: "Reserved", descriptionName: "Tom Nguyen" })).toBe("Tom Nguyen");
    expect(deriveGuestName({ summary: "Priya Patel", descriptionName: "Not available" })).toBe("Priya Patel");
  });
  it("keeps the explicit lists explicit", () => {
    expect(PLACEHOLDER_SUMMARIES).toContain("reserved");
    expect(BLOCKED_SUMMARY_PATTERNS.length).toBeGreaterThan(3);
    expect(UNKNOWN_VALUES).toContain("(no email alias available)");
    expect(RELAY_EMAIL_DOMAINS).toEqual(expect.arrayContaining(["guest.airbnb.com", "guest.booking.com"]));
  });
});

describe("DESCRIPTION labels", () => {
  it.each([
    ["Phone Number (Last 4 Digits)", "phoneLast4"], ["Phone", "phone"], ["Guest phone", "phone"], ["Mobile", "phone"],
    ["Reservation URL", "reservationUrl"], ["Reservation Code", "reservationCode"], ["Confirmation code", "reservationCode"],
    ["Booking ID", "reservationCode"], ["Guest name", "guestName"], ["Guest", "guestName"], ["Name", "guestName"],
    ["Email", "email"], ["Profile", "profile"], ["Adults", "adults"], ["Number of children", "children"], ["Infants", "infants"],
    ["Check-in", "checkIn"], ["Check-out", "checkOut"], ["Notes", null],
  ])("%j → %j", (label, field) => {
    expect(classifyLabel(label)).toBe(field);
  });
  it("reads a Hospitable-style description", () => {
    expect(parseGuestDescription("Reservation Code: HMXYZ98765\nPhone: +61 412 345 678\nEmail: (no email alias available)\nProfile: https://www.airbnb.com/users/show/1\nAdults: 2\nChildren: 1\nInfants: 0")).toEqual({
      guestName: null, guestPhone: "+61 412 345 678", phoneLast4: null, guestEmail: null, reservationCode: "HMXYZ98765",
      guestProfileUrl: "https://www.airbnb.com/users/show/1", adults: 2, children: 1, infants: 0,
    });
  });
  it("reads a direct Airbnb description: the code from the link, last 4 digits never a phone", () => {
    expect(parseGuestDescription("Reservation URL: https://www.airbnb.com/hosting/reservations/details/HMABCD1234\nPhone Number (Last 4 Digits): 1234")).toMatchObject({
      reservationCode: "HMABCD1234", guestPhone: null, phoneLast4: "1234",
    });
    expect(codeFromReservationUrl("Not available")).toBeNull();
  });
  it("treats short or placeholder phones as unknown and the first value of a field wins", () => {
    expect(parseGuestDescription("Phone: 1234\nEmail: not an email").guestPhone).toBeNull();
    expect(parseGuestDescription("Email: a@example.com\nGuest email: b@example.com").guestEmail).toBe("a@example.com");
  });
});

describe("blocked bookings and relay addresses", () => {
  it("a blocked SUMMARY with no code, phone or email is blocked; with any of them it is a stay", () => {
    expect(isBlockedBooking({ summary: "Airbnb (Not available)" })).toBe(true);
    expect(isBlockedBooking({ summary: "CLOSED - Not available" })).toBe(true);
    expect(isBlockedBooking({ summary: "Not available", reservationCode: "HM123456" })).toBe(false);
    expect(isBlockedBooking({ summary: "Reserved" })).toBe(false);
  });
  it("marks booking-site relay addresses and keeps them", () => {
    expect(isRelayEmail("abc@guest.airbnb.com")).toBe(true);
    expect(isRelayEmail("x@guest.booking.com")).toBe(true);
    expect(isRelayEmail("priya@gmail.com")).toBe(false);
    expect(displayEmail("abc@guest.airbnb.com")).toEqual({ address: "abc@guest.airbnb.com", relay: true, note: "relay address (messages go through the booking site)" });
  });
});

describe("phone display (stored value unchanged)", () => {
  it.each([
    ["0412 345 678", "+61 412 345 678", "+61412345678"],
    ["02 9876 5432", "+61 2 9876 5432", "+61298765432"],
    ["(08) 9123 4567", "+61 8 9123 4567", "+61891234567"],
    ["+61412345678", "+61 412 345 678", "+61412345678"],
    ["+44 7700 900123", "+44 7700 900123", "+447700900123"],
    ["555 1234", "555 1234", "5551234"],
  ])("%j → %j (%j)", (raw, display, tel) => {
    expect(displayPhone(raw)).toEqual({ display, tel });
  });
  it("is null for nothing", () => {
    expect(displayPhone("  ")).toBeNull();
  });
});

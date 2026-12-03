/**
 * How a guest's phone and email are SHOWN in lost and found (2026-12-03).
 * Display only: the stored value is never rewritten.
 *
 * - An Australian local number (04…, 02…, 03…, 07…, 08…; ten digits) is shown
 *   and dialled as +61 without the leading 0. A number already written with +
 *   (or 0061) is kept as international. Anything else is shown as stored and
 *   dialled with its digits only (lib/jobs/guest-summary telHref).
 * - A booking-site relay address keeps its address and is labelled so nobody
 *   treats it as the guest's private email.
 */
import { telHref } from "@/lib/jobs/guest-summary";
import { isRelayEmail, RELAY_EMAIL_NOTE } from "@/lib/ical/guest-details";

export type DisplayPhone = { display: string; tel: string | null };

function groupAustralian(national: string): string {
  // national = 9 digits after the 0, e.g. 412345678 or 298765432.
  if (national.startsWith("4")) return `+61 ${national.slice(0, 3)} ${national.slice(3, 6)} ${national.slice(6)}`;
  return `+61 ${national.slice(0, 1)} ${national.slice(1, 5)} ${national.slice(5)}`;
}

export function displayPhone(raw: string | null | undefined): DisplayPhone | null {
  const text = raw?.trim();
  if (!text) return null;
  const digits = text.replace(/\D/g, "");
  if (text.startsWith("+") || digits.startsWith("0061")) {
    const international = text.startsWith("+") ? digits : digits.slice(2);
    if (international.startsWith("61") && international.length === 11 && /^[23478]/.test(international.slice(2))) {
      return { display: groupAustralian(international.slice(2)), tel: `+${international}` };
    }
    return { display: text, tel: international.length >= 6 ? `+${international}` : null };
  }
  if (/^0[23478]\d{8}$/.test(digits)) return { display: groupAustralian(digits.slice(1)), tel: `+61${digits.slice(1)}` };
  return { display: text, tel: telHref(text) };
}

export type DisplayEmail = { address: string; relay: boolean; note: string | null };

export function displayEmail(raw: string | null | undefined): DisplayEmail | null {
  const address = raw?.trim();
  if (!address) return null;
  const relay = isRelayEmail(address);
  return { address, relay, note: relay ? RELAY_EMAIL_NOTE : null };
}

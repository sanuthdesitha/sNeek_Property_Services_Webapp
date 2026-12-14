/**
 * The guest contacts an item already holds (security review 2026-12-14).
 * The guest page's automatic acknowledgement goes only to one of these, so a
 * person holding the link cannot make the company message any address or
 * number they type. Pure, so it can be tested without a database.
 */
export type GuestContactSources = {
  /** Item email copied from the booking or typed by the office. */
  guestEmail: string | null;
  /** Free text from the office (may hold a phone number or an email). */
  guestContact: string | null;
  /** The linked booking's contact details, when there is one. */
  reservationEmail?: string | null;
  reservationPhone?: string | null;
};

export type KnownGuestContacts = { emails: Set<string>; phones: Set<string> };

const EMAIL_PATTERN = /[^\s@<>(),;:"']+@[^\s@<>(),;:"']+\.[^\s@<>(),;:"']+/g;
const PHONE_PATTERN = /\+?\d[\d\s().-]{6,}\d/g;

/** The last nine digits identify an Australian number in 04…, +614… or 614… form. */
export function phoneKey(value: string | null | undefined): string | null {
  const digits = String(value ?? "").replace(/\D/g, "");
  return digits.length >= 8 ? digits.slice(-9) : null;
}

export function emailKey(value: string | null | undefined): string | null {
  const clean = String(value ?? "").trim().toLowerCase();
  return clean.includes("@") ? clean : null;
}

export function knownGuestContacts(sources: GuestContactSources): KnownGuestContacts {
  const emails = new Set<string>();
  const phones = new Set<string>();
  const addEmail = (value: string | null | undefined) => {
    const key = emailKey(value);
    if (key) emails.add(key);
  };
  const addPhone = (value: string | null | undefined) => {
    const key = phoneKey(value);
    if (key) phones.add(key);
  };
  addEmail(sources.guestEmail);
  addEmail(sources.reservationEmail);
  addPhone(sources.reservationPhone);
  const text = sources.guestContact ?? "";
  for (const match of text.match(EMAIL_PATTERN) ?? []) addEmail(match);
  for (const match of text.replace(EMAIL_PATTERN, " ").match(PHONE_PATTERN) ?? []) addPhone(match);
  return { emails, phones };
}

export function isKnownGuestEmail(known: KnownGuestContacts, email: string | null | undefined): boolean {
  const key = emailKey(email);
  return Boolean(key && known.emails.has(key));
}

export function isKnownGuestPhone(known: KnownGuestContacts, phone: string | null | undefined): boolean {
  const key = phoneKey(phone);
  return Boolean(key && known.phones.has(key));
}

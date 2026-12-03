/**
 * Guest details from a booking feed event (iCal SUMMARY + DESCRIPTION), and
 * the one predicate that says whether a booking row is a real guest stay.
 *
 * Owner report (2026-12-03): "fix the lost and found guest details import
 * system as it doesn't take any details accurately currently". The sync never
 * wrote `Reservation.guestName`, recognised only seven exact DESCRIPTION
 * labels, and stored blocked dates as if they were guests.
 *
 * Everything here is deterministic and pure: the same feed text always gives
 * the same answer, unknown stays null, and nothing is guessed. The lists below
 * are explicit and tested (tests/lib/ical-guest-details.test.ts). There is no
 * real feed sample in the repository: the label variants are the shapes
 * Hospitable-style, direct Airbnb and Booking.com exports are known to use,
 * inferred rather than copied from a live feed.
 */

/* ── Unknown values ─────────────────────────────────────────────────────── */

/** Values a feed uses to mean "not shared" (compared lower-case, trimmed). */
export const UNKNOWN_VALUES: readonly string[] = [
  "(no email alias available)",
  "(no url available)",
  "(no phone available)",
  "not available",
  "n/a",
  "na",
  "none",
  "unknown",
  "-",
  "--",
  "null",
];

export function knownValue(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (UNKNOWN_VALUES.includes(trimmed.toLowerCase())) return null;
  return trimmed;
}

/* ── Summary placeholders and blocked dates ─────────────────────────────── */

/**
 * SUMMARY text that marks a BLOCKED date (no guest): owner blocks, channel
 * "not available" holds, closed dates. Matched after lower-casing and
 * removing channel tags, see `normaliseSummary`.
 */
export const BLOCKED_SUMMARY_PATTERNS: readonly RegExp[] = [
  /\bnot available\b/,
  /\bunavailable\b/,
  /^blocked\b/,
  /\bblocked$/,
  /^closed\b/,
  /^owner (stay|block|use)\b/,
  /^maintenance\b/,
];

/**
 * SUMMARY text that is a booking label, not a person: a real stay whose
 * guest the channel does not name ("Reserved" on a direct Airbnb feed), or a
 * channel's name. Never stored as a guest name.
 */
export const PLACEHOLDER_SUMMARIES: readonly string[] = [
  "reserved",
  "reservation",
  "booked",
  "booking",
  "busy",
  "guest",
  "new booking",
  "confirmed",
  "tentative",
  "hold",
  "private",
  "airbnb",
  "booking.com",
  "vrbo",
  "homeaway",
  "expedia",
  "stayz",
  "hospitable",
  "direct",
  "direct booking",
];

/** Channel tags stripped from a SUMMARY before it is judged. */
const CHANNEL_WORDS = "airbnb|booking\\.com|booking|vrbo|homeaway|expedia|stayz|hospitable|direct";

/** Lower-cased SUMMARY without channel tags or bracketed codes; for the block test. */
export function normaliseSummary(summary: string | null | undefined): string {
  if (typeof summary !== "string") return "";
  return summary
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(new RegExp(`^(?:${CHANNEL_WORDS})\\s*[-:–|]\\s*`), "")
    .replace(new RegExp(`\\s*[-:–|]\\s*(?:${CHANNEL_WORDS})$`), "")
    .replace(/[([](?:airbnb|booking\.com|booking|vrbo|homeaway|expedia|stayz)[)\]]/g, "")
    .replace(new RegExp(`^(?:${CHANNEL_WORDS})\\s+(?=\\()`), "")
    .replace(/[()[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function isBlockedSummary(summary: string | null | undefined): boolean {
  const text = normaliseSummary(summary);
  if (!text) return false;
  return BLOCKED_SUMMARY_PATTERNS.some((pattern) => pattern.test(text));
}

/* ── Person names ──────────────────────────────────────────────────────── */

/** Booking-label prefixes removed before a SUMMARY is read as a name. */
const NAME_PREFIX = /^(?:(?:reserved|reservation|booked|booking|confirmed|guest|airbnb|booking\.com|vrbo|homeaway|expedia|stayz|hospitable|direct)\s*[-:–|]\s*)+/i;
/** Trailing reservation code or channel tag: "(HMABC12345)", "- HMABC12345", "[Airbnb]", "- Airbnb". */
const NAME_SUFFIX = /\s*(?:[-–|]\s*)?(?:\(([^)]*)\)|\[([^\]]*)\]|\b(?:HM|HA-)[A-Z0-9]{6,}\b)\s*$/i;
const CHANNEL_SUFFIX = /\s*[-–|:]\s*(?:airbnb|booking\.com|booking|vrbo|homeaway|expedia|stayz|hospitable|direct)\s*$/i;

function stripNameDecoration(value: string): string {
  let text = value.trim().replace(/\s+/g, " ");
  text = text.replace(NAME_PREFIX, "");
  for (let i = 0; i < 3; i++) {
    const next = text.replace(NAME_SUFFIX, "").replace(CHANNEL_SUFFIX, "").trim();
    if (next === text) break;
    text = next;
  }
  return text.replace(/^[-–:|\s]+|[-–:|\s]+$/g, "").trim();
}

/** Letters of the scripts guest names arrive in (Latin with accents, Greek, Cyrillic, CJK, Hangul). */
const NAME_LETTERS = "A-Za-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u024F\u1E00-\u1EFF\u0370-\u03FF\u0400-\u04FF\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF";
const PERSON_NAME = new RegExp(`^[${NAME_LETTERS}][${NAME_LETTERS}\u0300-\u036F'\u2019.\\- ]*$`);

/**
 * True when the text reads as a person's name: letters (see NAME_LETTERS), spaces,
 * apostrophes, hyphens and full stops; one to six words; at most 80
 * characters; no digits, @ or URL. Placeholders and channel names are refused.
 */
export function looksLikePersonName(value: string): boolean {
  const text = value.trim();
  if (!text || text.length > 80) return false;
  if (/[0-9@/\\]|https?:/i.test(text)) return false;
  if (!PERSON_NAME.test(text)) return false;
  const words = text.split(" ").filter(Boolean);
  if (words.length < 1 || words.length > 6) return false;
  const lower = text.toLowerCase();
  if (PLACEHOLDER_SUMMARIES.includes(lower)) return false;
  if (isBlockedSummary(text)) return false;
  return true;
}

/** A name from a DESCRIPTION name line or a SUMMARY; null when it is not one. */
export function nameFrom(value: string | null | undefined): string | null {
  const known = knownValue(value);
  if (!known) return null;
  if (isBlockedSummary(known)) return null;
  const stripped = stripNameDecoration(known);
  return stripped && looksLikePersonName(stripped) ? stripped : null;
}

/* ── DESCRIPTION label lines ───────────────────────────────────────────── */

export type DescriptionField =
  | "guestName"
  | "phone"
  | "phoneLast4"
  | "email"
  | "reservationCode"
  | "reservationUrl"
  | "profile"
  | "adults"
  | "children"
  | "infants"
  | "checkIn"
  | "checkOut";

/**
 * Which field a DESCRIPTION label means (case-insensitive, extra words
 * tolerated). Order matters: the first match wins, so "Phone Number (Last 4
 * Digits)" is a hint and never a phone, and "Reservation URL" is a link and
 * never a code. Null = a label we do not read.
 */
export function classifyLabel(rawLabel: string): DescriptionField | null {
  const label = rawLabel.toLowerCase().replace(/\s+/g, " ").trim();
  if (!label) return null;
  if (/(phone|mobile|tel)/.test(label) && /last\s*(4|four)/.test(label)) return "phoneLast4";
  if (/\b(url|link)\b/.test(label) && /(reservation|booking|confirmation)/.test(label)) return "reservationUrl";
  if (/^(guest(?:'s)? )?(full )?name$|^(primary |lead )?guest$|^guest name\b|^name of guest$|^booker(?: name)?$/.test(label)) return "guestName";
  if (/e-?mail/.test(label)) return "email";
  if (/\b(phone|mobile|telephone|tel|cell)\b/.test(label) || label === "contact number") return "phone";
  if (/(reservation|confirmation|booking) ?(code|id|number|no\.?|reference|ref)\b/.test(label)) return "reservationCode";
  if (/profile/.test(label)) return "profile";
  if (/\badults?\b/.test(label)) return "adults";
  if (/\bchild(ren)?\b|\bkids?\b/.test(label)) return "children";
  if (/\binfants?\b|\bbab(y|ies)\b/.test(label)) return "infants";
  if (/^check[- ]?in\b|\barrival\b/.test(label)) return "checkIn";
  if (/^check[- ]?out\b|\bdeparture\b/.test(label)) return "checkOut";
  return null;
}

export type GuestDescription = {
  guestName: string | null;
  guestPhone: string | null;
  /** "Phone Number (Last 4 Digits)": a hint, never a phone number. Not stored (no field). */
  phoneLast4: string | null;
  guestEmail: string | null;
  reservationCode: string | null;
  guestProfileUrl: string | null;
  adults: number | null;
  children: number | null;
  infants: number | null;
};

/** A reservation code from a reservation link: ".../details/HMABC12345" → "HMABC12345". */
export function codeFromReservationUrl(value: string | null): string | null {
  const known = knownValue(value);
  if (!known) return null;
  let path = known;
  try {
    path = new URL(known).pathname;
  } catch {
    // Not an absolute URL: read it as a path.
  }
  const segments = path.split(/[/?#]/).filter(Boolean);
  for (let i = segments.length - 1; i >= 0; i--) {
    const segment = segments[i];
    if (/^[A-Z0-9][A-Z0-9-]{5,24}$/i.test(segment) && /\d/.test(segment) && /[A-Z]/i.test(segment)) return segment.toUpperCase();
  }
  return null;
}

function countFrom(value: string | null): number | null {
  const known = knownValue(value);
  if (!known) return null;
  const match = known.match(/^\d{1,3}$/);
  return match ? Number(match[0]) : null;
}

/** A phone number: at least 6 digits; anything shorter is not a number to call. */
function phoneFrom(value: string | null): string | null {
  const known = knownValue(value);
  if (!known) return null;
  const digits = known.replace(/\D/g, "");
  return digits.length >= 6 ? known : null;
}

function emailFrom(value: string | null): string | null {
  const known = knownValue(value);
  if (!known) return null;
  return /^[^\s@<>(),;:]+@[^\s@<>(),;:]+\.[^\s@<>(),;:]+$/.test(known) ? known : null;
}

/**
 * Reads the "Label: value" lines of an event DESCRIPTION. The first value for
 * a field wins; lines without a colon, and labels we do not read, are ignored.
 */
export function parseGuestDescription(description: unknown): GuestDescription {
  const found = new Map<DescriptionField, string>();
  if (typeof description === "string") {
    for (const rawLine of description.split(/\r?\n|\\n/)) {
      const line = rawLine.trim();
      const idx = line.indexOf(":");
      if (idx <= 0) continue;
      const field = classifyLabel(line.slice(0, idx));
      const value = line.slice(idx + 1).trim();
      if (field && value && !found.has(field)) found.set(field, value);
    }
  }
  const last4 = knownValue(found.get("phoneLast4") ?? null)?.replace(/\D/g, "") ?? "";
  return {
    guestName: nameFrom(found.get("guestName") ?? null),
    guestPhone: phoneFrom(found.get("phone") ?? null),
    phoneLast4: /^\d{4}$/.test(last4) ? last4 : null,
    guestEmail: emailFrom(found.get("email") ?? null),
    reservationCode: knownValue(found.get("reservationCode") ?? null) ?? codeFromReservationUrl(found.get("reservationUrl") ?? null),
    guestProfileUrl: knownValue(found.get("profile") ?? null),
    adults: countFrom(found.get("adults") ?? null),
    children: countFrom(found.get("children") ?? null),
    infants: countFrom(found.get("infants") ?? null),
  };
}

/* ── The guest name and the blocked-booking predicate ─────────────────── */

/**
 * The guest's name for a booking: an explicit DESCRIPTION name line, else the
 * SUMMARY when it is a person's name (not a placeholder, blocked label or
 * channel name), else null. Used by the sync and by the backfill script.
 */
export function deriveGuestName(input: { summary: string | null | undefined; descriptionName?: string | null }): string | null {
  return nameFrom(input.descriptionName ?? null) ?? nameFrom(input.summary ?? null);
}

export type BookingLike = {
  summary: string | null;
  reservationCode?: string | null;
  guestPhone?: string | null;
  guestEmail?: string | null;
};

/**
 * True for a blocked date or an unavailable hold stored as a booking row: its
 * SUMMARY is a blocked label AND it carries no reservation code, phone or
 * email (a row with any of those is a real stay, whatever its SUMMARY says).
 * The sync keeps such rows (turnover behaviour is unchanged); lost and found
 * never offers them as guests or copies them onto an item.
 */
export function isBlockedBooking(booking: BookingLike): boolean {
  if (!isBlockedSummary(booking.summary)) return false;
  return !knownValue(booking.reservationCode ?? null) && !knownValue(booking.guestPhone ?? null) && !knownValue(booking.guestEmail ?? null);
}

/* ── Relay addresses ───────────────────────────────────────────────────── */

/** Booking-site relay domains: messages sent there go through the booking site. */
export const RELAY_EMAIL_DOMAINS: readonly string[] = [
  "guest.airbnb.com",
  "guest.booking.com",
  "messages.homeaway.com",
  "messages.vrbo.com",
  "relay.vrbo.com",
  "m.expediapartnercentral.com",
  "guest.expediapartnercentral.com",
];

export function isRelayEmail(email: string | null | undefined): boolean {
  const known = knownValue(email ?? null);
  if (!known || !known.includes("@")) return false;
  const domain = known.slice(known.lastIndexOf("@") + 1).toLowerCase();
  return RELAY_EMAIL_DOMAINS.some((relay) => domain === relay || domain.endsWith(`.${relay}`));
}

export const RELAY_EMAIL_NOTE = "relay address (messages go through the booking site)";

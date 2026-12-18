# Every service type, not only Airbnb — plan (2026-12-18)

**Status:** phase 1 built (the service registry, `lib/services/profile.ts`). Later phases wait for the
owner's go-ahead.

**Why.** The system was built around the Airbnb turnover. A household booking a general clean meets
Airbnb questions (business name and ABN at sign-up, lockbox required before activation, laundry,
calendar and stock steps, "turnover" and "guests" wording). Other types work in places (rates, pay,
forms, the final checkup) and not in others (onboarding, quote steps, booking, the client portal,
eight types with no cleaner form).

**Rule that prevents new conflicts.** One registry decides what each job type needs. Screens and
routes ask the registry; none keeps its own list of types. A test fails if any JobType has no entry.
The scheduling rules (`lib/scheduling-rules/**`, `lib/time/clock-rules.ts`) stay locked and are not
touched: they already apply only to short-stay turnovers.

## Done now (2026-12-18)

- Clients sign up and finish their profile with no business name or ABN (both optional for clients;
  laundry partners still need both).
- Onboarding Access accepts "Someone on site lets the cleaner in" instead of a lockbox or key; it
  reaches the cleaner's access guide as "Getting in".
- Each open readiness item links straight to its step.

## The service families

| Family | Job types | What it needs that others do not |
|---|---|---|
| Short-stay turnover | AIRBNB_TURNOVER | Calendar link, check-in/out, guests, linen and laundry, stock, unused check, maintenance |
| Home clean | GENERAL_CLEAN, DEEP_CLEAN, SPRING_CLEANING | Rooms, how often (one-off or recurring), who lets us in, pets |
| Move and bond | END_OF_LEASE, MOVE_IN_CLEAN | Empty-home date, agent or landlord, bond checklist, before and after photos |
| Specialist surface | CARPET_STEAM_CLEAN, UPHOLSTERY_CLEANING, TILE_GROUT_CLEANING, MOLD_TREATMENT, WINDOW_CLEAN | Item or area counts, materials, hazards, drying time |
| Outdoor | PRESSURE_WASH, GUTTER_CLEANING, LAWN_MOWING | Area, height and roof access, water and power on site, weather |
| Construction | POST_CONSTRUCTION | Builder contact, site induction, debris, staged access |
| Commercial | COMMERCIAL_RECURRING | Business name and ABN, after-hours access, alarm, recurring schedule, sign-off |
| Special | SPECIAL_CLEAN | Free description; office decides |

**Owner decisions (2026-12-18):** keep all current job types; home cleans have no laundry (it can be
an add-on); home cleans repeat on a schedule, never from a calendar link; maintenance reports are an
add-on for homes and commercial sites. These are recorded in the registry and read from phase 2 on.

## Phase 1 — the service registry (built 2026-12-18)

`lib/services/profile.ts`: per JobType, its family, label, pricing model (from
`lib/pricing/service-catalog.ts`), and the features it uses: `calendar`, `guests`, `laundry`,
`stock`, `unusedCheck`, `maintenance`, `propertyCare`, `rooms`, `areaOrItems`, `bookable`.
Replace the duplicated sets with it: `roomBasedServices` and `areaBasedServices` (both quote
wizards), `BOOKABLE_SERVICES` (`lib/booking/rebook.ts`, `app/api/client/booking-review`,
`components/client/booking-wizard.tsx`), `NEW_JOB_TYPES`, the rates and final-checkup settings
lists. Test: every JobType has a complete profile; each replaced list keeps today's members.

## Phase 2 — onboarding follows the ticked job types (built 2026-12-18)

Built: steps, readiness and the client link follow the ticked types (`lib/onboarding/workspace/applicability.ts`); a repeat
schedule for home and commercial cleans becomes a weekly or fortnightly recurring job rule on activation; laundry anchors to a
turnover only; "turnover" wording removed from the rate note. Moved to a later phase: merging the old wizard's per-type
questions into the scope step, and commercial-only required items (business name, after-hours access).

- The workspace shows only the sections the ticked types use. Laundry, stock, calendar and photos
  per room appear only for short-stay (or when the office adds them); hidden sections never count
  against readiness.
- Required items per family: Access (or "someone lets the cleaner in") for every family; calendar
  link stays recommended for short-stay only; commercial adds business name and after-hours access.
- Merge the per-type questions already in `lib/onboarding/questions/registry.ts` (deep clean,
  pressure wash, gutters, carpet, mould, construction, commercial) into the scope step.
- The client link asks only the parts the family uses.
- Wording: "turnover" only when Airbnb is ticked (`steps-service.tsx`, `readiness-step.tsx`).
- Activation: the first laundry task is created only for short-stay jobs
  (`lib/onboarding/approval/workflow.ts`).

## Phase 3 — sign-up and the client portal

- Sign-up asks "Who is this for?": My home, My business, Short-stay hosting. Business shows name and
  ABN (business still optional for home). Stored on the client; no effect on existing clients.
- Client portal navigation shows Laundry, Inventory, Stock counts, Lost and found and Maintenance
  only when the client has a property using them (today it is per module switch).
- Wording: "clean" instead of "turnover", "visitors" instead of "guests" outside short-stay
  (`app/v2/client/jobs/[id]`, `jobs-board.tsx`, maintenance empty state).

## Phase 4 — quote and booking

- Quote steps come from the family: rooms for home and bond, area or items for specialist and
  outdoor, sites and frequency for commercial. Default family stops being short-stay.
- Clients may book every bookable type, not five. Add SPECIAL_CLEAN to the marketed catalogue.

## Phase 5 — office job creation and the cleaner job page

- The new job form branches on the family instead of "Airbnb or not" (priority, required saved
  property, laundry run, check-out to check-in window stay short-stay only).
- Cleaner job page: laundry, unused check, device charging, guest cards and maintenance already
  gate on Airbnb; move these checks onto the registry so a future type can opt in.
- Maintenance and property care: allow home and commercial properties (owner decision).

## Phase 6 — forms and estimates for every type

- Seed cleaner forms for the eight types with none: MOVE_IN_CLEAN (today seeded as GENERAL_CLEAN),
  PRESSURE_WASH, LAWN_MOWING, MOLD_TREATMENT, UPHOLSTERY_CLEANING, TILE_GROUT_CLEANING,
  GUTTER_CLEANING, SPRING_CLEANING; QA templates for the same.
- Estimates: add MOVE_IN_CLEAN to `lib/onboarding/estimation/rules.ts`; labour hours for every
  room-based type in `lib/pricing/rate-card.ts`.
- New forms are added as new versions; existing forms and submissions are not changed.

## Phase 7 — wording in notifications and reports

"Guests arrive", "turnover" and "guest-ready" become type-aware in notification samples, job
offers and QA report emails.

## Each phase

Own PR, tests (registry completeness, per-family onboarding readiness, booking per type), TypeScript
and production build, browser check at 390 and 1280 in light and dark, SYSTEM.md and the review
record updated. No existing data changes; old URLs keep working.

## Answered questions (2026-12-18)

1. Grouping: keep all current cleaning types.
2. Laundry for home cleans: no; offered as an add-on.
3. Recurring home cleans: repeat on a schedule, no calendar link.
4. Maintenance for home and commercial: an add-on.

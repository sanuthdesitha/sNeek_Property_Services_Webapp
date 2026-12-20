# Build brief, 20 December 2026: cupboard view, beta site, maintenance mode, linen tracking

From the owner's brief (PDF, 20 December 2026). Built in order, one draft pull
request per feature, each off by default after deploy, and tested by the owner
alone first. Nothing is run against production data until the owner says so.

## Status

| # | Feature | State |
|---|---|---|
| 1 | Cupboard view and onboarding stock step | Waiting: builds on draft PR 99 (pack units), owner decided 20 Dec |
| 2 | Beta site on its own data copy | Draft PR (this change); host and address not decided |
| 3 | Maintenance mode for the whole system | Next |
| 4 | Linen tracking (kit and piece-count methods) | After 3 |

## Owner decisions already made

- Pack units: capsules 24 a box (estimate), tea bags 100, bin bags 30 a roll
  (small, medium) and 20 (large); only unopened packs are counted.
- Cupboard: IKEA KLEPPSTAD, 79 × 55 × 176 cm, four equal levels of 44 cm;
  some properties use another wardrobe with a DIY lock.
- Counting: one marked spot per item sized for its maximum; the cleaner counts
  the gaps.
- Laundry: the business owns the linen; the laundry bills per bag and does not
  count pieces.
- Feature 1 builds on draft PR 99 (owner, 20 Dec).
- Load cells: later, out of scope.

## Still needed from the owner

1. Check a capsule box (24 assumed).
2. The inside size of one cupboard level.
3. Where the beta site is hosted, and its address.
4. The linen pieces in a kit for each bed size.

## Later ideas: recorded, not built

- Welcome notice for guests, and an interactive welcome guide.
- Guide generator using the `lib/ai` provider layer. Safety items are entered
  by people, never generated, and need owner plus management approval.
- NSW evacuation diagram rules.
- Location guide and partner offers.
- Key access.

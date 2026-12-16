# Airbnb Turnover · General v5 — owner guide

One general cleaner form for every short-stay turnover. It keeps the fields the earlier Airbnb forms ask, adds the missing ones from the design review, and only shows a question when the property has the thing it asks about.

File: `docs/forms/airbnb-turnover-v5.json` (Forms library export format, one form "Airbnb Turnover · General v5", service type Airbnb turnover, tags v5 / Airbnb / General). It owns its arrival and sign-off sections (`standardSections: false`).

## Your review decisions (2026-12-16)

| You asked | What the form does |
|---|---|
| Before photos are not mandatory | Arrival before photos are optional (0 minimum). The arrival video is still required. |
| Spare pillows and blankets only where there is a sofa bed | Asked in Living only when the property has a sofa bed (sofa bed count above 0). |
| Towels come under bedrooms | Towel sets are counted in each bedroom. |
| Bath mat and hand towels for bathrooms | One select per bathroom: bath mat and hand towels out. |
| Don't make the sofa bed unless the client requires it | "Sofa bed made up" photo only when the property switch "Client wants the sofa bed made up" is on. |
| House manual and Wi-Fi cards depend on the property | Asked only when the property switches "House manual left for guests" / "Wi-Fi card left for guests" are on. |
| Spare linen sets number not required | Not asked. |
| Linen cupboard and cleaner's cupboard are the same | One "Linen and cleaner's cupboard" photo. |
| Dishwasher tablets with everything else; count toilet paper, bin liners, paper towels, dishwasher tablets as always | Toilet paper, bin liners and paper towels are counted every clean; dishwasher tablets are counted when the property has a dishwasher. Other supplies are counted only at properties that track stock. |
| Smoke alarm not checked, not mandatory | Optional question, no device check. |
| Key return is a video | Choosing "Lockbox" asks for a required lockbox video. |
| Bulk uploads should support videos | Part of the job page bulk-photos work (batch D), not this form. |

## Sections

| # | Section | Shown when | Questions (required) |
|---|---|---|---|
| 1 | Before you start | Always | 5 (4) |
| 2 | Arrival evidence | Always | 9 (8) |
| 3 | Kitchen | Always (dishwasher: has a dishwasher) | 16 (16) |
| 4 | Bedroom | Once per bedroom | 14 (14) |
| 5 | Bathroom | Once per bathroom | 11 (11) |
| 6 | Living and dining | Always (sofa bed, manual, Wi-Fi card, plants by property) | 14 (14) |
| 7 | Entry, hallway and stairs | Always | 3 (3) |
| 8 | Laundry area and cupboard | Always (linen bin: properties with laundry) | 8 (8) |
| 9 | Balcony | Has a balcony | 3 (3) |
| 10 | Garden or patio | Has a garden | 2 (2) |
| 11 | BBQ | Has a BBQ | 1 (1) |
| 12 | Pool | Has a pool | 2 (2) |
| 13 | Spa or hot tub | Has a spa | 2 (2) |
| 14 | Rubbish and recycling | Always | 3 (3) |
| 15 | Supplies | Always (extra counts: property tracks stock) | 13 (12) |
| 16 | Safety and amenities | Always | 4 (3) |
| 17 | Final walk and staging | Always (air con: has air conditioning) | 10 (9) |
| 18 | Lock up and leave | Always | 14 (14) |

197 questions in the file, counted before the bedroom and bathroom sections repeat; a cleaner only sees the ones that apply. Every problem answer (for example "No", "Damaged", "Low") opens a required note, so a problem cannot be submitted without saying what it is.

## Photos and videos

A standard clean with nothing wrong asks **45 photos** with no laundry bin, **46** with a locked laundry bin, plus **3 videos**: arrival, exit, and the lockbox video when the key goes back in a lockbox. Problem answers can add photos. Not timed with a cleaner.

## Property switches to set

The form reads these from the property (Property › checklist profile › amenities, or the counts on the property):

- Dishwasher, BBQ, pool, spa, garden, air conditioner, balcony, live plants, pet friendly.
- **House manual left for guests**, **Wi-Fi card left for guests**, **Client wants the sofa bed made up** (new switches in the General group).
- Sofa bed count (above 0 means "has a sofa bed"; not set means the question is not asked).
- Bedrooms and bathrooms (repeat the room sections), laundry enabled, inventory enabled.

A switch that is not set is treated as "not there", so the question is hidden. Check the switches before publishing for a property.

## Before you publish

1. **Dishwasher tablets stock item.** The count uses SKU `DEF-DISHTABS`, which is not in the default stock list. Add it in Inventory first, or the seeder refuses (use `--allow-missing-stock` only if you will bind it later in the builder).
2. **Import.** Forms → Import the JSON, or run `npx tsx --tsconfig tsconfig.scripts.json scripts/seed/airbnb-turnover-v5.ts` (dry run), then the same with `--apply`. The `--tsconfig tsconfig.scripts.json` part is required: without it the script stops with "This module cannot be imported from a Client Component module". It is imported as an inactive Draft; you publish it.
3. **Properties with their own form keep it.** A property override form still wins over a published global form. Remove the override on a property to move it to v5.
4. **Guest count.** It is shown on the "This booking" card on the job's Set up step; the form points the cleaner there rather than repeating it.
5. **Ring and Minut device checks** from v4 are not in v5 (not in the approved design). Keep v4 on properties that need them, or add the questions in the builder.

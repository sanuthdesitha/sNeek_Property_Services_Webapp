/**
 * Which onboarding steps the ticked job types use (2026-12-18, phase 2 of the
 * plan "Every service type, not only Airbnb").
 *
 * Read from the service registry. A step is
 * - "used": shown and counted by readiness as before;
 * - "addon": shown as an optional extra; readiness counts it only once it is
 *   switched on (laundry or a stock list for a home clean, for example);
 * - "unused": hidden from the checklist and never counted.
 * A step that already holds answers is always shown, so nothing typed is
 * hidden or lost. With no job type ticked every step is shown, as before.
 *
 * Plain module: the readiness check, the workspace screen, the client link and
 * the tests read it.
 */
import { serviceProfile, type ServiceOption, type ServiceProfile } from "@/lib/services/profile";
import { CLIENT_LINK_SECTIONS, CLIENT_SECTION_TO_STEP, ONBOARDING_SECTIONS, type ClientLinkSection, type OnboardingSectionKey } from "./sections";

export type SectionUse = "used" | "addon" | "unused";

/** What is already answered, so a step with answers never disappears. */
export type SectionAnswers = {
  laundryOn: boolean;
  stockRowCount: number;
  roomCount: number;
  photoCount: number;
  hasCalendarLink: boolean;
  hasSchedule: boolean;
};

export type ServiceNeeds = {
  /** At least one ticked job type is known to the registry. */
  known: boolean;
  /** A short-stay type is ticked (calendar link, reference photos to match the listing). */
  shortStay: boolean;
  /** A type that repeats from a booking calendar link is ticked. */
  calendar: boolean;
  /** A type that repeats on an office schedule is ticked. */
  schedule: boolean;
  /** The ticked types that may repeat on a schedule, in tick order. */
  scheduleJobTypes: string[];
  /** A type cleaned indoors is ticked (rooms and room photos apply). */
  interior: boolean;
  laundry: ServiceOption;
  stock: ServiceOption;
};

const OPTION_RANK: Record<ServiceOption, number> = { NONE: 0, ADDON: 1, INCLUDED: 2 };

function strongest(profiles: ServiceProfile[], pick: (profile: ServiceProfile) => ServiceOption): ServiceOption {
  return profiles.reduce<ServiceOption>((best, profile) => (OPTION_RANK[pick(profile)] > OPTION_RANK[best] ? pick(profile) : best), "NONE");
}

export function serviceNeeds(jobTypes: readonly string[]): ServiceNeeds {
  const profiles = jobTypes.map(serviceProfile).filter((profile): profile is ServiceProfile => profile !== null);
  return {
    known: profiles.length > 0,
    shortStay: profiles.some((profile) => profile.group === "SHORT_STAY"),
    calendar: profiles.some((profile) => profile.repeats === "CALENDAR"),
    schedule: profiles.some((profile) => profile.repeats === "SCHEDULE"),
    scheduleJobTypes: profiles.filter((profile) => profile.repeats === "SCHEDULE").map((profile) => profile.jobType),
    interior: profiles.some((profile) => profile.group !== "OUTDOOR"),
    laundry: strongest(profiles, (profile) => profile.laundry),
    stock: strongest(profiles, (profile) => profile.stock),
  };
}

function optionUse(option: ServiceOption, answered: boolean): SectionUse {
  if (option === "INCLUDED") return "used";
  if (option === "ADDON") return answered ? "used" : "addon";
  return answered ? "used" : "unused";
}

export function sectionUse(section: OnboardingSectionKey, jobTypes: readonly string[], answers: SectionAnswers): SectionUse {
  const needs = serviceNeeds(jobTypes);
  if (!needs.known) return "used";
  switch (section) {
    case "laundry":
      return optionUse(needs.laundry, answers.laundryOn);
    case "stock":
      return optionUse(needs.stock, answers.stockRowCount > 0);
    case "calendar":
      return needs.calendar || needs.schedule || answers.hasCalendarLink || answers.hasSchedule ? "used" : "unused";
    case "rooms":
      return needs.interior || answers.roomCount > 0 ? "used" : "unused";
    case "photos":
      return needs.interior || answers.photoCount > 0 ? "used" : "unused";
    default:
      return "used";
  }
}

/** The sections to show, in order. */
export function visibleSections(jobTypes: readonly string[], answers: SectionAnswers): OnboardingSectionKey[] {
  return ONBOARDING_SECTIONS.map((section) => section.key).filter((key) => sectionUse(key, jobTypes, answers) !== "unused");
}

/** The calendar step's title for the ticked types: a calendar link, a repeat schedule, or both. */
export function calendarStepTitle(jobTypes: readonly string[]): string {
  const needs = serviceNeeds(jobTypes);
  if (needs.schedule && !needs.calendar) return "Repeat schedule";
  if (needs.schedule && needs.calendar) return "Calendar and repeat schedule";
  return "Calendar links";
}

/**
 * The parts a client link may offer for these job types: linen counts only when
 * laundry is on or included, the calendar link only for a type booked from a
 * calendar, room photos only when the rooms apply. With nothing ticked, all of them.
 */
export function clientLinkSectionsFor(jobTypes: readonly string[], answers: SectionAnswers): ClientLinkSection[] {
  const needs = serviceNeeds(jobTypes);
  if (!needs.known) return [...CLIENT_LINK_SECTIONS];
  return CLIENT_LINK_SECTIONS.filter((section) => {
    if (section === "calendar") return needs.calendar || answers.hasCalendarLink;
    return sectionUse(CLIENT_SECTION_TO_STEP[section], jobTypes, answers) === "used";
  });
}

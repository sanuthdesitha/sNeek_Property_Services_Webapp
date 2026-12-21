/**
 * PILOT FEATURES (owner requirement 2026-11-28): every new cleaner-flow
 * behaviour ships as a pilot that an administrator can switch off at once,
 * back to the previous behaviour, which stays in the code unchanged.
 *
 * A pilot is Off, On for everyone, or On for selected people and/or selected
 * properties. Default after deploy: Off. A state that cannot be read counts
 * as Off (the previous behaviour) and the settings screen says so.
 *
 * Plain module (no server imports): the registry, the stored shape and the
 * pure decision. The database read lives in lib/pilots/state.ts.
 *
 * Adding a pilot: add a key to PILOT_KEYS and an entry to PILOTS, then branch
 * at the seam with `isPilotOn(key, subject)` (server) — never trust a value
 * from the browser. Keep the old path as it was; the pilot only chooses.
 */
import { z } from "zod";

export const PILOT_KEYS = [
  "cleaner-job-flow",
  "checkin-location",
  "unused-check",
  "property-reminders",
  "before-start-extras",
  "review-flags",
  "qa-fix-reminders",
  "issues-register",
  "cleaning-focus",
  "cupboard-view",
  "system-maintenance",
  "linen-tracking",
] as const;

export type PilotKey = (typeof PILOT_KEYS)[number];

export type PilotDefinition = {
  key: PilotKey;
  name: string;
  /** What it does, in one or two plain sentences. */
  description: string;
  /** Who sees a difference. */
  affects: string;
  /** What switching it off does. */
  whenOff: string;
  /** False while the behaviour behind it is not built yet: the switch exists but changes nothing. */
  built: boolean;
};

export const PILOTS: readonly PilotDefinition[] = [
  {
    key: "cleaner-job-flow",
    name: "New cleaner job flow",
    description: "The checklist stays locked until the arrival video is uploaded; after that every section can be opened and filled in any order — take the photos whenever it suits you, the app shows what is still missing. The submit screen lists missing items by section, and the office can allow one job to submit without specific photos.",
    affects: "Cleaners on jobs started after it was switched on for them or their property; the office (override requests).",
    whenOff: "The existing checklist and submit screen. Answers, photos and drafts are kept. Jobs started before it was switched on keep the existing flow.",
    built: true,
  },
  {
    key: "checkin-location",
    name: "Check-in location",
    description: "Clock-in already records the phone's location, asks a reason outside 150 m and lets a phone with no position start with a reason. With this on, a phone with location turned off for the app can also clock in with a reason (no position recorded, the office is told) instead of being refused.",
    affects: "Cleaners clocking in with location turned off; the office (the existing no-location notice and job page flag).",
    whenOff: "Location turned off refuses the clock-in, as before. Starts already recorded keep their reason.",
    built: true,
  },
  {
    key: "unused-check",
    name: "Looks unused — ask the office",
    description: "Cleaners on Airbnb turnovers can ask the office from the job + menu when nobody seems to have stayed; the office answers in Approvals.",
    affects: "Cleaners on Airbnb turnovers (the + menu row); the office (Approvals queue).",
    whenOff: "The + menu row is hidden and new questions are refused. Questions already asked can still be answered, and every question and answer stays on the job.",
    built: true,
  },
  {
    key: "property-reminders",
    name: "Property reminders",
    description: "Automatic reminders from the property's facts in the start briefing (live plants: check the soil, water only if dry), and reminders the office writes on the property page: before start (acknowledged like the other items), at the top of a room, or before leaving, with up to five before start and three per room.",
    affects: "Cleaners at a property with live plants or office reminders.",
    whenOff: "The start briefing, Read first, the rooms and Wrap up are as before. Office reminders stay on the property page and can still be written; confirmations already recorded stay. The live plants flag and the form's plant questions are not affected.",
    built: true,
  },
  {
    key: "before-start-extras",
    name: "Before-you-start extras",
    description: "Up to five open QA issues at the property are read out in the start briefing (acknowledged like the other items), and the job + menu offers \"Running late\" and \"I can't attend\" before clock-in, which tell the office at once (inbox and phone push).",
    affects: "Cleaners before a job; the office (inbox).",
    whenOff: "The start briefing and + menu as before. Notices already sent stay in the office inbox and the job History.",
    built: true,
  },
  {
    key: "review-flags",
    name: "Review flags and Needs review list",
    description: "Quality gets a \"Needs review\" tab: submitted jobs much shorter than expected, check-in location reasons, office overrides, photo integrity and AI flags, plus a random 1 in 5 of the rest. The office marks each reviewed or raises a QA issue. Thresholds: Settings › Review flags. Cleaners see nothing; nothing blocks or changes pay.",
    affects: "The office: administrators and operations managers with the Quality pack. On for selected people or properties: only their submissions are listed.",
    whenOff: "The tab is hidden, nothing is worked out and its route refuses. Review decisions and QA issues already recorded stay.",
    built: true,
  },
  {
    key: "qa-fix-reminders",
    name: "QA fix reminders",
    description: "When a QA issue's fix is still open 36 hours after the inspection, the cleaner and the office get one inbox reminder; past 48 hours, one overdue alert. Inbox only, once per issue. Closing a fix is unchanged (recorded in Quality).",
    affects: "Cleaners with an open QA fix (inbox); the office: administrators and operations managers with the Quality pack (inbox).",
    whenOff: "No reminders or alerts are queued from the next sweep. Notices already in inboxes stay. Issues that passed 36 or 48 hours before it was switched on get none.",
    built: true,
  },
  {
    key: "issues-register",
    name: "All issues register",
    description: "Quality gets an \"All issues\" tab: QA issues, client complaints, cleaner reports, damage, maintenance, stock and automatic flags in one list with filters, figures and CSV, \"Log an issue\" for a complaint by hand, and \"Issue history\" on property and cleaner pages.",
    affects: "The office (ADMIN and operations managers with the Quality pack).",
    whenOff: "The tab and the history links are hidden and the register's routes refuse. Issues logged by hand stay as internal cases in Cases.",
    built: true,
  },
  {
    key: "cleaning-focus",
    name: "Cleaning focus",
    description: "Every week or fortnight the office sets a focus area for chosen properties and job types (Airbnb turnovers by default): work that is not on the general cleaning list, to keep properties in very good condition (Settings › Cleaning focus). Extra time, if needed, is arranged with the office. Cleaners see it on Today beside their matching jobs and add a proof photo (or say why it is not possible) in Wrap up before submitting.",
    affects: "Cleaners with jobs in a focus period; the office (proof on the job page and per period).",
    whenOff: "No card, popup or proof area, and submitting never waits for focus proof. Focus periods stay in Settings and can still be planned; proof already added stays on the job.",
    built: true,
  },
  {
    // Build brief feature 1 (2026-12-20). Off after deploy.
    key: "cupboard-view",
    name: "Cupboard view",
    description: "Saved cupboard types with levels (Settings › Operations › Cupboard types), each stocked item placed on a level, and a front-on drawing of the cupboard with on hand against maximum, low and out highlighted. Shown on the property's Stock tab, the cleaner's Supplies restock and the onboarding stock step.",
    affects: "Office staff who set up stock and cleaners recording a restock, for the people or properties chosen.",
    whenOff: "No cupboard drawing or placement controls, and onboarding activation places nothing; stock levels, restocks and counts work exactly as before. Cupboard types and placements already saved are kept.",
    built: true,
  },
  {
    // Build brief feature 3 (2026-12-20). Off after deploy.
    key: "system-maintenance",
    name: "Maintenance mode",
    description: "Lets an administrator put the whole system into maintenance from Settings › System › Maintenance mode: only administrators can use it, everyone else sees the office's message, and unsent work on phones waits and sends afterwards.",
    affects: "Everyone except administrators, only while an administrator has maintenance switched on.",
    whenOff: "The Maintenance mode switch cannot be turned on, and maintenance that is on stops applying at once. The public website's own maintenance page is separate and unchanged.",
    built: true,
  },
  {
    key: "linen-tracking",
    name: "Linen tracking",
    description: "Linen is tracked per bed by one of two methods, set per property or client: kits (one bag is one bed's set; the cleaner reports only a short kit) or piece counts (the cleaner and the laundry both count, and a difference is flagged that day). Each bed has a target number of sets with a low warning, the office writes off stained, torn or lost pieces with a photo, and the Laundry page shows losses and cost per property.",
    affects: "The office (property Laundry tab, Laundry page Linen tab, settings); cleaners and the laundry team at the properties it is switched on for.",
    whenOff: "The laundry step, pickup screen, property page and Laundry page are as before. Kits, beds, counts, reports and write-offs already saved are kept and return when it is switched on again; new ones are refused.",
    built: true,
  },
];

export const PILOT_MODES = ["OFF", "ON", "SCOPED"] as const;
export type PilotMode = (typeof PILOT_MODES)[number];

export const PILOT_MODE_LABELS: Record<PilotMode, string> = {
  OFF: "Off",
  ON: "On for everyone",
  SCOPED: "On for selected people or properties",
};

const pilotSettingSchema = z.object({
  mode: z.enum(PILOT_MODES),
  userIds: z.array(z.string().min(1).max(128)).max(200).default([]),
  propertyIds: z.array(z.string().min(1).max(128)).max(200).default([]),
  /** Set whenever it is switched on or its scope changes: jobs started earlier keep the old flow. */
  onSince: z.string().datetime().nullable().default(null),
  changedAt: z.string().datetime().nullable().default(null),
  changedById: z.string().nullable().default(null),
});

export type PilotSetting = z.infer<typeof pilotSettingSchema>;

export type PilotState = {
  /** False when the stored state could not be read: every pilot then counts as Off. */
  readable: boolean;
  /** Pilots whose own stored entry could not be read (each counts as Off). */
  unreadable: PilotKey[];
  pilots: Record<PilotKey, PilotSetting>;
};

export const OFF_SETTING: PilotSetting = { mode: "OFF", userIds: [], propertyIds: [], onSince: null, changedAt: null, changedById: null };

export function isPilotKey(value: unknown): value is PilotKey {
  return typeof value === "string" && (PILOT_KEYS as readonly string[]).includes(value);
}

export function allOff(readable: boolean): PilotState {
  const pilots = Object.fromEntries(PILOT_KEYS.map((key) => [key, { ...OFF_SETTING }])) as Record<PilotKey, PilotSetting>;
  return { readable, unreadable: readable ? [] : [...PILOT_KEYS], pilots };
}

/**
 * The stored AppSetting value → the state. Missing = nothing switched on yet
 * (readable, all Off). Not an object = unreadable (all Off). One malformed
 * pilot counts as Off on its own; unknown keys are ignored.
 */
export function parsePilotState(raw: unknown): PilotState {
  if (raw === undefined || raw === null) return allOff(true);
  if (typeof raw !== "object" || Array.isArray(raw)) return allOff(false);
  const state = allOff(true);
  for (const key of PILOT_KEYS) {
    const value = (raw as Record<string, unknown>)[key];
    if (value === undefined) continue;
    const parsed = pilotSettingSchema.safeParse(value);
    if (parsed.success) state.pilots[key] = parsed.data;
    else state.unreadable.push(key);
  }
  return state;
}

/** Who and where an action is for. Unknown ids never match a scoped pilot. */
export type PilotSubject = {
  userId?: string | null;
  propertyId?: string | null;
  /**
   * When the job was first started (first clock-in). A job started before
   * the pilot was switched on (or its scope last changed) keeps the old flow.
   * Leave out for actions that are not gates on a job in progress.
   */
  jobStartedAt?: Date | null;
};

export function pilotSettingApplies(setting: PilotSetting, subject: PilotSubject): boolean {
  if (setting.mode === "OFF") return false;
  if (setting.mode === "SCOPED") {
    const byUser = Boolean(subject.userId) && setting.userIds.includes(String(subject.userId));
    const byProperty = Boolean(subject.propertyId) && setting.propertyIds.includes(String(subject.propertyId));
    if (!byUser && !byProperty) return false;
  }
  if (subject.jobStartedAt && setting.onSince) {
    const since = new Date(setting.onSince).getTime();
    if (Number.isFinite(since) && subject.jobStartedAt.getTime() < since) return false;
  }
  return true;
}

export function pilotApplies(state: PilotState, key: PilotKey, subject: PilotSubject): boolean {
  if (!state.readable) return false;
  return pilotSettingApplies(state.pilots[key] ?? OFF_SETTING, subject);
}

/** Pilot decisions the cleaner's job screen needs, made on the server for this cleaner, property and job. */
export type CleanerJobPilots = {
  unusedCheck: boolean;
  cleanerJobFlow: boolean;
  checkinLocation: boolean;
  beforeStartExtras: boolean;
};

export const pilotUpdateInput = z.object({
  key: z.enum(PILOT_KEYS),
  mode: z.enum(PILOT_MODES),
  userIds: z.array(z.string().trim().min(1).max(128)).max(200).default([]),
  propertyIds: z.array(z.string().trim().min(1).max(128)).max(200).default([]),
});
export type PilotUpdateInput = z.infer<typeof pilotUpdateInput>;

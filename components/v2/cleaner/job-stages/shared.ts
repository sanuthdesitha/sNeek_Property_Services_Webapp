/**
 * Shared prop contract for the cleaner job "journey" stages.
 *
 * The workspace (`job-workspace.tsx`) still owns ALL state, handlers, autosave,
 * gates and validation — exactly as before. It bundles the slice of that state
 * each stage needs into one `WorkspaceApi` object and hands it down. The stages
 * are presentation only: they render the workspace's existing state/handlers,
 * they never introduce their own business logic.
 *
 * Types that the workspace already treats as loosely-typed payload (`payload`,
 * `job`, `property`, `briefing`) stay `any` here to mirror the workspace and
 * avoid inventing a schema the API doesn't guarantee.
 */
import type * as React from "react";
import type { AnswerMap, UploadMap } from "@/components/v2/cleaner/form-renderer";
import type { CapturedMedia } from "@/components/v2/cleaner/media-capture";
import type { FormSchema } from "@/lib/forms/types";
import type { ReadFirstItem } from "@/components/v2/cleaner/read-first-block";
import type { JobContact } from "@/components/v2/cleaner/contact-sheet";
import type { JobStage } from "@/lib/cleaner/job-stage";
import type {
  FinalCheckupAckEntry,
  ResolvedFinalCheckupItem,
} from "@/lib/forms/final-checkup";
import type { JobTimingRulesPayload } from "@/components/v2/cleaner/job-stages/timing-banner";

export interface JobTask {
  id: string;
  title: string;
  description?: string | null;
  source: string;
  requiresPhoto?: boolean;
  requiresNote?: boolean;
  /** kind DEVICE_CHARGE with priority HIGH and strictPhoto: a device charge task (2026-11-20). */
  metadata?: { allowNotApplicable?: boolean; kind?: string; priority?: string; strictPhoto?: boolean };
}

export interface TaskDraft {
  missingPhotoReason?: string;
  /** Device charge tasks: the battery percent the cleaner saw, as typed (optional). */
  observedBatteryPercent?: string;
  decision: "OPEN" | "COMPLETED" | "NOT_COMPLETED" | "NOT_APPLICABLE";
  note: string;
  proof: CapturedMedia[];
}

export interface ImportantRequest {
  key: string;
  title: string;
  detail?: string;
  source: string;
}

export type LaundryOutcome = "READY_FOR_PICKUP" | "NOT_READY" | "NO_PICKUP_REQUIRED";

export interface WorkspaceApi {
  /**
   * How the form renders. The real workspace leaves it unset ("live"); the
   * practice job (tutorials) passes "sandbox", which never opens the camera,
   * uploads or creates evidence.
   */
  formMode?: import("@/components/v2/cleaner/form-renderer").FormRenderMode;
  draftSaveState?: import("@/lib/cleaner/use-draft-save").DraftSaveState;
  retryDraftSave?: () => void;
  prepareBulkAutoAssign?: () => Promise<void>;
  /** Smart property reminders (pilot "Property reminders"): room notes, Before you leave, confirmations. Absent in practice. */
  reminderConfirm?: import("@/components/v2/cleaner/property-reminder-notes").ReminderConfirmApi;
  /** Cleaning focus (pilot "Cleaning focus"): the popup and Wrap up's Focus proof. Absent in practice. */
  cleaningFocus?: import("@/components/v2/cleaner/cleaning-focus").CleaningFocusApi;
  /* ── Raw payload + derived job/property ──────────────────────────────── */
  payload: any;
  job: any;
  property: any;
  briefing: any;
  template: any;
  schema: FormSchema | null;

  jobId: string;
  status: string;
  locked: boolean;
  needsAcceptance: boolean;
  /** Visibility: own OR team started — unlocks the checklist/Clean stage. */
  hasStarted: boolean;
  /** Someone on the team has started this clean (may not be me). */
  teamStarted: boolean;
  /** THIS cleaner has clocked in — drives pay/time, never visibility. */
  ownStarted: boolean;
  hasCheckin: boolean;
  propertyId: string | null;

  /** Full one-line address: "address, suburb STATE postcode". */
  addressLine: string;
  /** Property short code (e.g. "J04"). */
  propertyCode: string;
  /** Turn-by-turn Google Maps directions URL to this property ("" if none). */
  navUrl: string;

  /* ── Job summary bits (Accept) ───────────────────────────────────────── */
  jobTypeLabel: string;
  expectedDurationMinutes: number | null;
  formatDurationMinutes: (mins: number) => string;

  /* ── Content collections ─────────────────────────────────────────────── */
  jobTasks: JobTask[];
  importantRequests: ImportantRequest[];
  readFirstItems: ReadFirstItem[];
  contact: JobContact | null;
  restockNeeds: Array<{ name: string; needed: number; unit?: string | null }>;
  recurringIssues: string[];
  /**
   * `settings.accountability.requiredChecklistTicksBlockSubmit` from the form
   * payload. When true an unticked required checkbox blocks submit (every
   * generated checklist item included); false = historic behaviour. Passed
   * verbatim into collectFormErrors so the client mirrors the submit route.
   */
  requiredChecklistTicksBlockSubmit: boolean;
  /** Admin-granted "no photo taken" exemption for this cleaner (form payload). */
  canUseNoPhoto: boolean;
  /**
   * The extended answer checks are enforced for this cleaner on this job
   * (organisation switch + work started after it was switched on), so the
   * phone shows them inline exactly as the submit route rejects them.
   */
  enforceExtendedRules: boolean;
  setupGuideEntries: Array<{
    id?: string;
    kind?: string;
    label?: string;
    instructions?: string;
    images?: Array<{ url?: string; caption?: string }>;
  }>;

  /* ── Laundry identity + capture ──────────────────────────────────────── */
  laundryEnabled: boolean;
  bagLabel: string;
  bagColor: string;
  /** Admin-configured bag drop-off locations (settings.laundryBagLocationOptions). */
  laundryBagLocationOptions: string[];

  /* ── Time / clock ────────────────────────────────────────────────────── */
  timeState: any;
  busy: string | null;

  /* ── Stage control ───────────────────────────────────────────────────── */
  activeStage: JobStage;
  setActiveStage: (stage: JobStage) => void;

  /* ── Start gate ──────────────────────────────────────────────────────── */
  startGateBlocks: boolean;
  startGateSatisfied: boolean;
  clockInDisabled: boolean;
  /** Plain progress while clock-in waits for a location fix; null otherwise. */
  clockInStatus: string | null;
  propertyCodeConfirmed: boolean;
  setPropertyCodeConfirmed: (v: boolean) => void;
  laundryBagConfirmRequired: boolean;
  laundryBagConfirmed: boolean;
  setLaundryBagConfirmed: (v: boolean) => void;

  /* ── Form + checklist state ──────────────────────────────────────────── */
  answers: AnswerMap;
  uploads: UploadMap;
  onAnswer: (fieldId: string, value: unknown) => void;
  onUpload: (fieldId: string, media: CapturedMedia[]) => void;
  taskDrafts: Record<string, TaskDraft>;
  setTask: (id: string, patch: Partial<TaskDraft>) => void;
  allTasksDecided: boolean;

  /* ── Bulk photo pool (upload once, categorise after) ─────────────────── */
  /** Uploaded-but-unfiled media, persisted in the shared draft envelope. */
  bulkPool: CapturedMedia[];
  setBulkPool: (next: CapturedMedia[]) => void;
  /** Replace the whole upload map (bulk assignment writes many fields at once). */
  setUploads: (next: UploadMap) => void;
  bulkAssignOpen: boolean;
  openBulkAssign: () => void;
  closeBulkAssign: () => void;

  /* ── Laundry outcome (Wrap up) ───────────────────────────────────────── */
  laundryOutcome: LaundryOutcome | "";
  setLaundryOutcome: (v: LaundryOutcome | "") => void;
  laundryBagLocation: string;
  laundryBagCount: string;
  setLaundryBagCount: (v: string) => void;
  laundryBagCountRecorded: boolean;
  setLaundryBagLocation: (v: string) => void;
  laundryPhoto: CapturedMedia[];
  setLaundryPhoto: (v: CapturedMedia[]) => void;
  laundrySkipCode: string;
  setLaundrySkipCode: (v: string) => void;
  laundrySkipNote: string;
  setLaundrySkipNote: (v: string) => void;
  /** Early update sent and untouched — render the locked "sent" summary. */
  laundryLocked: boolean;
  /** Sent, then edited — submit will transmit the amendment. */
  laundryAmendedSinceSend: boolean;
  /** Unlock the card for editing after an early send. */
  beginLaundryEdit: () => void;
  laundryEarlySending: boolean;
  laundryEarlySentAt: string | null;
  laundryEarlyNotice: { tone: "success" | "danger"; text: string } | null;
  sendLaundryEarlyUpdate: () => void;

  /* ── Carry forward (Wrap up) ─────────────────────────────────────────── */
  carryHasNew: boolean;
  setCarryHasNew: (v: boolean) => void;
  carryNotes: string[];
  setCarryNotes: React.Dispatch<React.SetStateAction<string[]>>;
  carryPhotos: CapturedMedia[];
  setCarryPhotos: (v: CapturedMedia[]) => void;

  /* ── Final check-up (R7) + timing rules (R6c) ────────────────────────── */
  /** Resolved acknowledgement items for this job ([] = no dialog, no gate). */
  finalCheckupItems: ResolvedFinalCheckupItem[];
  /** Structured early-check-in / late-checkout rules (null = none). */
  timingRules: JobTimingRulesPayload | null;

  /* ── Actions ─────────────────────────────────────────────────────────── */
  flash: (tone: "success" | "danger" | "info", text: string) => void;
  clockIn: () => void;
  pauseClock: () => void;
  clockOutEarly: () => void;
  /** Raw submit. Prefer requestSubmit() so the final check-up dialog can gate. */
  submit: (opts?: { finalCheckupAck?: FinalCheckupAckEntry[] }) => void;
  /** Submit entry point: opens the final check-up dialog first when items apply. */
  requestSubmit: () => void;
  load: () => void;

  /* ── Drawers / sheets opened from the hero + dock ────────────────────── */
  openInfoDrawer: () => void;
  openContactSheet: () => void;
  /** The dock's + : opens the Quick actions sheet (the practice job only explains it). */
  openQuickActions: () => void;
}

/**
 * Re-exported from the one canonical list. This file used to declare its own
 * shorter set, which let a v2 cleaner store a code the admin PATCH rejects —
 * permanently blocking every admin save on that laundry task. Do not
 * re-declare it here.
 */
export { LAUNDRY_SKIP_REASONS } from "@/lib/laundry/constants";

export function titleCase(v: string) {
  return v
    .toLowerCase()
    .split("_")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

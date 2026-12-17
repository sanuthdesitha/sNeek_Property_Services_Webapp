"use client";
import { Tags } from "lucide-react";
import { LinenBags } from "@/components/operations/linen-bags";
import { reconcileEvidenceState } from "@/lib/cleaner/evidence-destination";
import { OperationsDisclosure } from "@/components/operations/ui";
import { savedLaundrySignature, type SavedCleanerLaundryUpdate } from "@/lib/laundry/saved-cleaner-update";
import { parseLaundryBagCountInput } from "@/lib/laundry/bag-count";

/**
 * Native Estate cleaner job workspace — the execution surface.
 *
 * Wires the SAME endpoints the v1 workspace uses:
 *   GET  /api/jobs/[id]/form                       → job, template, jobTasks, timeState
 *   GET  /api/cleaner/jobs/[id]/briefing           → prior QA warning, rework notes, linen drop, access vault
 *   GET/PATCH/DELETE /api/cleaner/jobs/[id]/draft  → shared cross-device job draft
 *   POST /api/cleaner/jobs/[id]/gps-checkin        → clock-in GPS capture
 *   POST /api/cleaner/jobs/[id]/start              → start (IN_PROGRESS) / clock-in
 *   POST /api/cleaner/jobs/[id]/stop               → pause clock (PAUSED)
 *   POST /api/cleaner/jobs/[id]/clock-out-early    → clock out, finish form later (admin-allowlisted)
 *   POST /api/cleaner/jobs/[id]/gps-checkout       → clock-out GPS
 *   POST /api/cleaner/jobs/[id]/submit             → checklist + form submission
 *   POST /api/uploads/direct                       → per-field photo/video (via MediaCapture)
 *
 * Flow: open → property/access + clock-in (GPS) → checklist (jobTasks: per-item
 * complete + note + photo) → the assigned form template rendered natively →
 * submit → clock-out.
 */
import * as React from "react";
import { EvidenceContext } from "./evidence-context";
import { getActiveEvidenceUploadCount } from "@/lib/cleaner/evidence-volatile";


import { removeEvidence, checkSubmissionEvidence, withEvidenceSubmissionLock, projectReconciledEvidence } from "@/lib/cleaner/evidence-client";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  ArrowLeft,
  MapPin,
  Clock,
  Play,
  Pause,
  Loader2,
  CheckCircle2,
  Camera,
  Navigation,
  KeyRound,
  ListChecks,
  ClipboardCheck,
  AlertTriangle,
  BookOpen,
  Package,
  Square,
  Megaphone,
  WashingMachine,
  Forward,
  Plus,
  Trash2,
} from "lucide-react";
import {
  EBadge,
  EButton,
  ECard,
  ECardBody,
  EAlert,
} from "@/components/v2/ui/primitives";
import { EModal } from "@/components/v2/admin/estate-kit";
import { EField, EInput, ESelect, ETextarea } from "@/components/v2/cleaner/fields";
import { MediaGallery } from "@/components/shared/media-gallery";
import { MediaCapture, type CapturedMedia } from "@/components/v2/cleaner/media-capture";
import { JobOfferActions } from "@/components/v2/cleaner/job-offer-actions";
import { useOnlineAction } from "@/hooks/use-online-action";
import { JobActions } from "@/components/v2/cleaner/job-actions";
import {
  FormRenderer,
  type AnswerMap,
  type UploadMap,
} from "@/components/v2/cleaner/form-renderer";
import type { FormSchema } from "@/lib/forms/types";
import { collectFormErrors } from "@/lib/forms/validate-submission";
import { officeAllowedFieldIds, uploadFieldIdsOf, withoutAllowedUploads } from "@/lib/jobs/evidence-override-rules";
import { useExtendedEnforcement } from "@/components/v2/cleaner/use-extended-enforcement";
import { isLaundryUpdateEligible } from "@/lib/laundry/eligibility";
import { LAUNDRY_SKIP_REASONS } from "@/lib/laundry/constants";
import { FinalCheckupDialog } from "@/components/v2/cleaner/final-checkup-dialog";
import { useReminderConfirm } from "@/components/v2/cleaner/property-reminder-notes";
import { StartBriefingDialog } from "@/components/v2/cleaner/start-briefing-dialog";
import { CleaningFocusDialog, FOCUS_PROOF_CARD_ID, useCleaningFocus } from "@/components/v2/cleaner/cleaning-focus";
import { TimingReconfirm, readTimingAckPayload } from "@/components/v2/cleaner/job-stages/timing-reconfirm";
import {
  startBriefingHash,
  type ResolvedStartBriefingItem,
  type StartBriefingAckEntry,
} from "@/lib/forms/start-briefing";
import type {
  FinalCheckupAckEntry,
  ResolvedFinalCheckupItem,
} from "@/lib/forms/final-checkup";
import { TimingRuleBanners, type JobTimingRulesPayload } from "@/components/v2/cleaner/job-stages/timing-banner";
import { cn } from "@/lib/utils";
import { formatDuration, elapsedSecondsSince } from "@/lib/time/format-duration";
import { deriveJobStage, type JobStage } from "@/lib/cleaner/job-stage";
import { googleMapsDirectionsUrl } from "@/lib/maps/google-maps-url";
import { buildReadFirstItems, type ReadFirstItem } from "@/components/v2/cleaner/read-first-block";
import { ContactSheet, type JobContact } from "@/components/v2/cleaner/contact-sheet";
import { PropertyInfoDrawer } from "@/components/v2/cleaner/property-info-drawer";
import { JobHeader } from "@/components/v2/cleaner/job-stages/job-header";
import { StageNav } from "@/components/v2/cleaner/job-stages/stage-nav";
import { StageAccept } from "@/components/v2/cleaner/job-stages/stage-accept";
import { StageTravel } from "@/components/v2/cleaner/job-stages/stage-travel";
import { StageSetup } from "@/components/v2/cleaner/job-stages/stage-setup";
import { StageClean } from "@/components/v2/cleaner/job-stages/stage-clean";
import { StageWrapup } from "@/components/v2/cleaner/job-stages/stage-wrapup";
import { StageFooterNav } from "@/components/v2/cleaner/job-stages/stage-footer";
import {
  isTeamStarted,
  isOwnStarted,
  isStartedForVisibility,
  requiresStartConfirmations,
} from "@/lib/cleaner/team-state";
import { readRestorable, writeRestorable } from "@/lib/client/restorable-state";
import { keepStartLocation, reusableStartLocation, type StartLocationAnswer } from "@/lib/cleaner/start-location-reuse";
import {
  browserSessionStore,
  clearStartGateTicks,
  readStartGateTicks,
  writeStartGateTicks,
  type StartGateTicks,
} from "@/lib/cleaner/start-gate-storage";
import {
  ActiveJobConflictDialog,
  CLOCK_IN_LOCATING_TEXT,
  fetchActiveJobConflict,
  parseActiveJobConflict,
  type ActiveJobConflictView,
} from "@/components/v2/cleaner/active-job-conflict";
import { useSharedEvidenceSync } from "@/hooks/use-shared-evidence-sync";
import { mergeDraftStates, unionMedia } from "@/lib/cleaner/draft-merge";
import { stripHtmlToText } from "@/lib/forms/sanitize";
import type { EvidenceDestination } from "@/lib/cleaner/evidence-destination";
import type { EvidenceReceipt } from "@/lib/cleaner/evidence-store";
import { useJobUploadRecovery } from "./use-job-upload-recovery";
import { useDraftSave } from "@/lib/cleaner/use-draft-save";
import { cleanerDraftFingerprint, mayMirrorCleanerDraft, mayPersistCleanerDraft, recoveredDraftNeedsSync } from "@/lib/cleaner/draft-autosave-gate";
import { readCleanerLocalDraft, writeCleanerLocalDraft, clearCleanerLocalDraft, hasLegacyCleanerLocalDraft } from "@/lib/cleaner/local-draft";
import { DraftSaveStatus } from "@/components/v2/cleaner/draft-save-status";
import { getAccuratePosition } from "@/lib/geo/get-position";
import { isGateNoFix, useLocationGate, type GateFix, type GateNoFix, type GateResult } from "@/components/v2/location/location-gate";

import { ActionFab } from "@/components/v2/cleaner/job-stages/action-fab";
import { UnusedCheckStatus } from "@/components/v2/cleaner/unused-check";
import type { WorkspaceApi } from "@/components/v2/cleaner/job-stages/shared";
import { toneNoticeClass } from "@/components/v2/ui/tone-band";

type Tone = "neutral" | "primary" | "gold" | "success" | "warning" | "danger" | "info" | "aubergine";

function statusTone(status: string): Tone {
  switch (status) {
    case "ASSIGNED":
    case "EN_ROUTE":
      return "primary";
    case "IN_PROGRESS":
      return "info";
    case "PAUSED":
      return "warning";
    case "SUBMITTED":
      return "warning";
    case "QA_REVIEW":
      return "aubergine";
    case "COMPLETED":
    case "INVOICED":
      return "success";
    default:
      return "neutral";
  }
}
function titleCase(v: string) {
  return v.toLowerCase().split("_").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
}

interface JobTask {
  id: string;
  title: string;
  description?: string | null;
  source: string;
  requiresPhoto?: boolean;
  requiresNote?: boolean;
  /** kind DEVICE_CHARGE with priority HIGH and strictPhoto: a device charge task (2026-11-20). */
  metadata?: { allowNotApplicable?: boolean; kind?: string; priority?: string; strictPhoto?: boolean };
}
interface TaskDraft {
  missingPhotoReason?: string;
  /** Device charge tasks: the battery percent the cleaner saw, as typed (optional). */
  observedBatteryPercent?: string;
  decision: "OPEN" | "COMPLETED" | "NOT_COMPLETED" | "NOT_APPLICABLE";
  note: string;
  proof: CapturedMedia[];
}
/** A typed battery percent as a whole number 0–100, or null when blank or not a valid percent. */
function observedPercent(value: string | undefined): number | null {
  const trimmed = value?.trim() ?? "";
  if (!/^\d{1,3}$/.test(trimmed)) return null;
  const number = Number(trimmed);
  return number >= 0 && number <= 100 ? number : null;
}
/** A client- or admin-flagged request the cleaner must not miss on this job. */
interface ImportantRequest {
  key: string;
  title: string;
  detail?: string;
  source: string;
}

const LOCKED = ["SUBMITTED", "QA_REVIEW", "COMPLETED", "INVOICED"];

type LaundryOutcome = "READY_FOR_PICKUP" | "NOT_READY" | "NO_PICKUP_REQUIRED";
/** Upload key the submit route reads for the laundry-ready photo. */
const LAUNDRY_PHOTO_KEY = "laundry_photo";

export function JobWorkspace({ jobId, draftIdentity }: { jobId: string; draftIdentity: string }) {
  const onlineAction = useOnlineAction(draftIdentity);
  const { state: draftSave, save: saveDraft, markDirty: markDraftDirty, reset: resetDraftSave } = useDraftSave(draftIdentity);
  const draftSubmittedRef = React.useRef(false);
  const [identityChanged, setIdentityChanged] = React.useState(false);
  const [localRecoveryWarning, setLocalRecoveryWarning] = React.useState<string | null>(null);
  const [legacyDraftPresent, setLegacyDraftPresent] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [payload, setPayload] = React.useState<any>(null);
  // Smart property reminders: confirmations shared by the room notes and Wrap up.
  const reminderConfirm = useReminderConfirm(jobId, payload, true);
  // Cleaning focus (pilot "Cleaning focus"): the popup when the job opens and Wrap up's Focus proof.
  const cleaningFocus = useCleaningFocus(jobId);
  const evidenceScope = React.useMemo(() => payload?.formRevision && payload?.template?.id ? {
    draftIdentity, jobId, templateId: payload.template.id as string, formRevision: payload.formRevision as string,
  } : null, [draftIdentity, jobId, payload?.formRevision, payload?.template?.id]);
  const evidenceScopeRef = React.useRef(evidenceScope);
  evidenceScopeRef.current = evidenceScope;
  const [briefing, setBriefing] = React.useState<any>(null);

  const [answers, setAnswers] = React.useState<AnswerMap>({});
  const [uploads, setUploads] = React.useState<UploadMap>({});
  const [taskDrafts, setTaskDrafts] = React.useState<Record<string, TaskDraft>>({});
  // Bulk photo pool — uploaded in one batch, not yet filed into an upload field.
  // Lives in the draft envelope so leaving the page mid-categorise never loses
  // shots that are already on S3.
  const [bulkPool, setBulkPool] = React.useState<CapturedMedia[]>([]);
  const [bulkAssignOpen, setBulkAssignOpen] = React.useState(false);

  // Laundry captured on final submit (laundry-enabled jobs only). Sent alongside
  // the form so the linen pickup is recorded at completion — same fields the
  // standalone early-update card in JobActions sends.
  const [laundryOutcome, setLaundryOutcome] = React.useState<LaundryOutcome | "">("");
  const [laundryBagLocation, setLaundryBagLocation] = React.useState("");
  const [laundryBagCountDraft, setLaundryBagCount] = React.useState("");
  const [laundryRecordedCount, setLaundryRecordedCount] = React.useState<number | null | undefined>(undefined);
  const serverLaundryRecorded = payload?.laundryState?.readinessBaselineRecorded === true;
  const laundryBagCountRecorded = laundryRecordedCount !== undefined || serverLaundryRecorded;
  const laundryBagCount = laundryBagCountRecorded
    ? String((laundryRecordedCount !== undefined ? laundryRecordedCount : payload?.laundryState?.recordedLaundryBagCount) ?? "")
    : laundryBagCountDraft;
  const [laundryPhoto, setLaundryPhoto] = React.useState<CapturedMedia[]>([]);
  const [laundrySkipCode, setLaundrySkipCode] = React.useState("LINEN_STILL_WASHING");
  const [laundrySkipNote, setLaundrySkipNote] = React.useState("");
  // Early "send to laundry team now" action on the same card (the old separate
  // Laundry-update card in Requests & reports duplicated these fields).
  const [laundryEarlySending, setLaundryEarlySending] = React.useState(false);
  const [laundryEarlySentAt, setLaundryEarlySentAt] = React.useState<string | null>(null);
  const [laundryEarlyNotice, setLaundryEarlyNotice] = React.useState<
    { tone: "success" | "danger"; text: string } | null
  >(null);
  /**
   * Laundry card state machine: EDITING → SENDING → SENT (locked summary) →
   * EDITING (explicit "Edit update"). `laundrySentSnapshot` is a serialized copy
   * of what was actually transmitted, so we can tell "sent and untouched" from
   * "sent then amended" without trusting UI flags.
   */
  const [laundrySentSnapshot, setLaundrySentSnapshot] = React.useState<string | null>(null);
  const [laundryEditingAfterSend, setLaundryEditingAfterSend] = React.useState(false);

  const [laundryReceiptId, setLaundryReceiptId] = React.useState<string | null>(null);
  const restoreLaundryReceipt = React.useCallback((receipt: SavedCleanerLaundryUpdate, preserveEdits = false) => {
    setLaundryReceiptId(receipt.id);
    setLaundryEarlySentAt(new Date(receipt.recordedAt).toLocaleString("en-AU", { timeZone: "Australia/Sydney", dateStyle: "medium", timeStyle: "short" }) + " Sydney");
    setLaundrySentSnapshot(savedLaundrySignature(receipt));
    setLaundryRecordedCount(receipt.outcome === "READY_FOR_PICKUP" ? (receipt.bagCount ? Number(receipt.bagCount) : null) : undefined);
    setLaundryEditingAfterSend(preserveEdits);
    if (preserveEdits) return;
    setLaundryOutcome(receipt.outcome);
    setLaundryBagLocation(receipt.bagLocation);
    setLaundryBagCount(receipt.bagCount);
    setLaundrySkipCode(receipt.skipCode);
    setLaundrySkipNote(receipt.skipNote);
    setLaundryPhoto(receipt.photoKey ? [{ key: receipt.photoKey, url: receipt.photoUrl ?? "", kind: "image" }] : []);
  }, []);

  async function sendLaundryEarlyUpdate() {
    if (!laundryOutcome) return;
    try { onlineAction.begin("Laundry update"); } catch (error: any) { setLaundryEarlyNotice({ tone: "danger", text: error.message }); return; }
    let actionError: unknown;
    setLaundryEarlyNotice(null);
    setLaundryEarlySending(true);
    try {
      const count = laundryOutcome === "READY_FOR_PICKUP" ? parseLaundryBagCountInput(laundryBagCount) : undefined;
      const body = await onlineAction.post(`/api/cleaner/jobs/${jobId}/laundry-status`, {
          formRevision: evidenceScope?.formRevision,
          laundryOutcome,
          laundryBagCount: count,
          bagLocation: laundryBagLocation.trim() || undefined,
          laundryPhotoKey: laundryPhoto[0]?.key,
          laundrySkipReasonCode: laundryOutcome === "READY_FOR_PICKUP" ? undefined : laundrySkipCode,
          laundrySkipReasonNote: laundrySkipNote.trim() || undefined,
        }, draftIdentity);
      const savedCount = laundryOutcome === "READY_FOR_PICKUP"
        ? (Number.isInteger(body.recordedLaundryBagCount) && Number(body.recordedLaundryBagCount) >= 1 && Number(body.recordedLaundryBagCount) <= 50 ? Number(body.recordedLaundryBagCount) : null)
        : undefined;
      if (savedCount !== undefined) setLaundryRecordedCount(savedCount);
      const receipt = body.savedUpdate as SavedCleanerLaundryUpdate | null | undefined;
      const unchanged = receipt ? savedLaundrySignature(receipt) === laundryCurrentSignature : false;
      if (receipt) restoreLaundryReceipt(receipt, Boolean(body.duplicated) && !unchanged);
      else {
        // Older server/action receipts contain no timestamp: never invent one.
        const response = await fetch(`/api/jobs/${jobId}/form`, { cache: "no-store" });
        const current = response.ok ? await response.json() : null;
        if (current?.draftIdentity === draftIdentity && current.laundryState?.savedUpdate) {
          restoreLaundryReceipt(current.laundryState.savedUpdate, true);
        }
      }
      const deliveryWarning = typeof body.deliveryWarning === "string" ? body.deliveryWarning.trim() : "";
      setLaundryEarlyNotice(deliveryWarning ? { tone: "danger", text: deliveryWarning }
        : body.duplicated && receipt && !unchanged
          ? { tone: "danger", text: "The previous laundry update is still saved. These edits were not sent. Contact the office to correct a confirmed pickup." }
          : { tone: "success", text: body.duplicated ? "Laundry update already saved." : "Laundry update saved." });
    } catch (e: any) {
      actionError = e;
      setLaundryEarlyNotice({ tone: "danger", text: e?.message ?? "Could not send the update." });
    } finally {
      onlineAction.finish(actionError);
      setLaundryEarlySending(false);
    }
  }

  // Pass-to-next-cleaner: free-text flags (+ optional photo) that become
  // CARRY_FORWARD tasks on the next clean at this property.
  const [carryHasNew, setCarryHasNew] = React.useState(false);
  const [carryNotes, setCarryNotes] = React.useState<string[]>([""]);
  const [carryPhotos, setCarryPhotos] = React.useState<CapturedMedia[]>([]);

  const [busy, setBusy] = React.useState<string | null>(null);
  /** Set when the browser refuses a location fix — clock-in is blocked until fixed. */
  const [gpsBlocked, setGpsBlocked] = React.useState<string | null>(null);
  // Pilot "Check-in location", decided by the server: location turned off may clock in with a reason.
  const locationGate = useLocationGate("CLEANER", { allowDeniedWithReason: payload?.pilots?.checkinLocation === true });
  /** Server asked why the cleaner is starting away from the property. */
  const [offSitePrompt, setOffSitePrompt] = React.useState<{
    message?: string;
    distanceMeters: number | null;
    reasons: { code: string; label: string }[];
  } | null>(null);
  /** Draft of the cleaner's answer to the off-site prompt. */
  const [offSiteDraft, setOffSiteDraft] = React.useState<{ code: string; note: string }>({
    code: "",
    note: "",
  });
  /** Server says there are things to read before the clock can start. */
  const [briefingPrompt, setBriefingPrompt] = React.useState<{
    items: ResolvedStartBriefingItem[];
    stale: boolean;
  } | null>(null);
  const [notice, setNotice] = React.useState<{ tone: "success" | "danger" | "info"; text: string } | null>(null);

  // Job-start accountability gate (Phase 2b): the cleaner confirms the property
  // code and the correct laundry bag before clocking in.
  // Kept in the tab's session storage for this cleaner and job until the job
  // starts, so a reload before clock-in does not lose them (F8). The server
  // gate stays authoritative.
  const [startGateTicks, setStartGateTicks] = React.useState<StartGateTicks>(() =>
    readStartGateTicks(browserSessionStore(), draftIdentity)
  );
  React.useEffect(() => {
    // Another job or cleaner in the same component: restore that scope's ticks.
    setStartGateTicks(readStartGateTicks(browserSessionStore(), draftIdentity));
  }, [draftIdentity]);
  const propertyCodeConfirmed = startGateTicks.propertyCodeConfirmed;
  const laundryBagConfirmed = startGateTicks.laundryBagConfirmed;
  const updateStartGateTicks = React.useCallback((patch: Partial<StartGateTicks>) => {
    setStartGateTicks((previous) => {
      const next = { ...previous, ...patch };
      writeStartGateTicks(browserSessionStore(), draftIdentity, next);
      return next;
    });
  }, [draftIdentity]);
  const setPropertyCodeConfirmed = React.useCallback(
    (value: boolean) => updateStartGateTicks({ propertyCodeConfirmed: value }),
    [updateStartGateTicks]
  );
  const setLaundryBagConfirmed = React.useCallback(
    (value: boolean) => updateStartGateTicks({ laundryBagConfirmed: value }),
    [updateStartGateTicks]
  );
  /** The other job on the clock that refuses this start (F10), shown before any location wait. */
  const [activeJobConflict, setActiveJobConflict] = React.useState<ActiveJobConflictView | null>(null);
  /** Plain status next to the clock-in button while the phone looks for a fix (F6). */
  const [clockInStatus, setClockInStatus] = React.useState<string | null>(null);
  /**
   * The location answer of the clock-in in progress, reused for the replay after
   * the briefing, the off-site reason or the active-job refusal (F9) — same job,
   * two minutes at most.
   */
  const keptStartLocationRef = React.useRef<StartLocationAnswer<GateResult> | null>(null);

  // Final check-up dialog (R7): shown before submit when the payload resolves
  // acknowledgement items. `finalCheckupServerItems` holds the list a 422
  // FINAL_CHECKUP_REQUIRED response returned (server-authoritative retry).
  const [finalCheckupOpen, setFinalCheckupOpen] = React.useState(false);
  const [finalCheckupServerItems, setFinalCheckupServerItems] = React.useState<
    ResolvedFinalCheckupItem[] | null
  >(null);
  // Acks already transmitted this session — merged into a retry so a 422 that
  // only lists the MISSING items still resubmits a complete acknowledgement set.
  const finalCheckupAckRef = React.useRef<FinalCheckupAckEntry[]>([]);

  // Journey-stage UI state (presentation only — the gates/handlers below are
  // unchanged; the stage just decides which slice is on screen).
  const [activeStage, updateActiveStage] = React.useState<JobStage>(1);
  /** Bumped when "Looks unused — ask the office" is asked, so its status card re-reads. */
  const [unusedCheckRevision, setUnusedCheckRevision] = React.useState(0);
  const stageMemoryPath = `/v2/cleaner/jobs/${jobId}`;
  const stageMemoryKey = `stage:${draftIdentity}`;
  const setActiveStage = React.useCallback((stage: JobStage) => {
    writeRestorable(stageMemoryPath, stageMemoryKey, stage);
    updateActiveStage(stage);
  }, [stageMemoryPath, stageMemoryKey]);
  const [infoDrawerOpen, setInfoDrawerOpen] = React.useState(false);
  const [contactSheetOpen, setContactSheetOpen] = React.useState(false);
  // The dock's + opens the Quick actions sheet (batch A replaced the floating button).
  const [quickActionsOpen, setQuickActionsOpen] = React.useState(false);
  const stageInitRef = React.useRef(false);
  const prevStartedRef = React.useRef(false);
  const prevLockedRef = React.useRef(false);
  const prevNeedsAcceptRef = React.useRef(true);

  // Shared cross-device draft (same /draft endpoint + envelope as v1).
  const editorSessionIdRef = React.useRef<string>(
    `v2-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`
  );
  const draftHydratedRef = React.useRef(false);
  // The form as hydrated, and whether it has changed since (a real edit, or
  // recovered device work the server lacks). Until then nothing is written,
  // so opening a job (an offer especially) never stores an empty draft.
  const draftBaselineRef = React.useRef<string | null>(null);
  const draftChangedRef = React.useRef(false);
  const needsAcceptanceRef = React.useRef(true);
  const loadGenerationRef = React.useRef(0);
  /** True after the first successful load — later refreshes must not blank the UI. */
  const hasLoadedOnceRef = React.useRef(false);
  const draftTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const [draftInfo, setDraftInfo] = React.useState<{ updatedAt: string | null; updatedByName: string | null }>({
    updatedAt: null,
    updatedByName: null,
  });

  const restoreDraftState = React.useCallback((state: Record<string, any>) => {
    if (!state || typeof state !== "object") return;
    if (state.answers && typeof state.answers === "object") setAnswers(state.answers as AnswerMap);
    if (state.uploads && typeof state.uploads === "object") {
      const next: UploadMap = {};
      for (const [fieldId, media] of Object.entries(state.uploads as Record<string, unknown>)) {
        if (Array.isArray(media)) {
          next[fieldId] = media.filter(
            (m: any) => m && typeof m === "object" && typeof m.key === "string"
          ) as CapturedMedia[];
        }
      }
      setUploads(next);
    }
    if (Array.isArray(state.bulkPool)) {
      setBulkPool(
        state.bulkPool.filter((m: any) => m && typeof m === "object" && typeof m.key === "string") as CapturedMedia[]
      );
    }
    if (state.taskDrafts && typeof state.taskDrafts === "object") {
      setTaskDrafts((prev) => {
        const next = { ...prev };
        for (const [taskId, raw] of Object.entries(state.taskDrafts as Record<string, any>)) {
          if (!raw || typeof raw !== "object") continue;
          next[taskId] = {
            decision:
              raw.decision === "COMPLETED" || raw.decision === "NOT_COMPLETED" || raw.decision === "NOT_APPLICABLE" ? raw.decision : "OPEN",
            note: typeof raw.note === "string" ? raw.note : "",
            missingPhotoReason: typeof raw.missingPhotoReason === "string" ? raw.missingPhotoReason : undefined,
            observedBatteryPercent: typeof raw.observedBatteryPercent === "string" ? raw.observedBatteryPercent : undefined,
            proof: Array.isArray(raw.proof)
              ? (raw.proof.filter((m: any) => m && typeof m.key === "string") as CapturedMedia[])
              : [],
          };
        }
        return next;
      });
    }
    const laundry = state.laundry;
    if (laundry && typeof laundry === "object") {
      if (
        laundry.outcome === "READY_FOR_PICKUP" ||
        laundry.outcome === "NOT_READY" ||
        laundry.outcome === "NO_PICKUP_REQUIRED"
      ) {
        setLaundryOutcome(laundry.outcome);
      }
      if (typeof laundry.bagLocation === "string") setLaundryBagLocation(laundry.bagLocation);
      if (typeof laundry.bagCount === "string") setLaundryBagCount(laundry.bagCount);
      if (typeof laundry.skipCode === "string" && laundry.skipCode) setLaundrySkipCode(laundry.skipCode);
      if (typeof laundry.skipNote === "string") setLaundrySkipNote(laundry.skipNote);
      if (Array.isArray(laundry.photo)) {
        setLaundryPhoto(laundry.photo.filter((m: any) => m && typeof m.key === "string") as CapturedMedia[]);
      }
    }
    const carry = state.carryForward;
    if (carry && typeof carry === "object") {
      setCarryHasNew(carry.hasNew === true);
      if (Array.isArray(carry.notes)) {
        const notes = carry.notes.filter((n: any) => typeof n === "string");
        setCarryNotes(notes.length > 0 ? notes : [""]);
      }
      if (Array.isArray(carry.photos)) {
        setCarryPhotos(carry.photos.filter((m: any) => m && typeof m.key === "string") as CapturedMedia[]);
      }
    }
  }, []);

  const load = React.useCallback(async () => {
    const generation = ++loadGenerationRef.current;
    const isCurrent = () => generation === loadGenerationRef.current;
    const clearAccess = (message: string) => {
      draftHydratedRef.current = false;
      draftBaselineRef.current = null;
      draftChangedRef.current = false;
      hasLoadedOnceRef.current = false;
      if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
      draftTimerRef.current = null;
      resetDraftSave();
      setPayload(null);
      setBriefing(null);
      setError(message);
    };
    const revokeAccess = (status: number) => {
      if (status !== 401 && status !== 403) return false;
      clearAccess(status === 401 ? "Sign in again to access this job." : "You no longer have access to this job.");
      return true;
    };
    const startedAfterSubmit = draftSubmittedRef.current;
    // Only the FIRST load may blank the screen. This function is also the
    // visibility/focus/interval refresher below, and on a phone the file
    // picker always hides the tab — so returning with a photo used to flip
    // the workspace to the loading skeleton, which unmounted the file input
    // BEFORE the browser delivered the change event to it. The cleaner saw a
    // quick flash and their photo silently never uploaded. Refreshes now
    // update in place; the form stays mounted and the pick lands.
    if (!hasLoadedOnceRef.current) setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/jobs/${jobId}/form`, { cache: "no-store" });
      if (!isCurrent() || revokeAccess(res.status)) return;
      const data = await res.json();
      if (!isCurrent()) return;
      if (!res.ok) throw new Error(data.error || "Could not load job");
      if (data.draftIdentity !== draftIdentity) {
        setIdentityChanged(true);
        clearAccess("The account context has changed. Reload this workspace before continuing.");
        return;
      }
      setIdentityChanged(false);
      // A fresh post-submit read owns the current status, including a job
      // reopened by admin. Pre-submit requests cannot release this guard.
      if (startedAfterSubmit) draftSubmittedRef.current = false;
      setPayload(data);
      // Seed task drafts.
      const tasks: JobTask[] = Array.isArray(data.jobTasks) ? data.jobTasks : [];
      setTaskDrafts((prev) => {
        const next = { ...prev };
        for (const t of tasks) {
          if (!next[t.id]) next[t.id] = { decision: "OPEN", note: "", proof: [] };
        }
        return next;
      });
      // Pre-start briefing — prior QA warning, rework notes, linen drop, access vault.
      try {
        const bRes = await fetch(`/api/cleaner/jobs/${jobId}/briefing`, { cache: "no-store" });
        if (!isCurrent() || revokeAccess(bRes.status)) return;
        const bBody = await bRes.json().catch(() => null);
        if (!isCurrent()) return;
        setBriefing(bRes.ok ? bBody : null);
      } catch {
        if (!isCurrent()) return;
        setBriefing(null);
      }
      // Restore the shared draft once (progress saved on this or another device).
      if (!draftHydratedRef.current) {
        try {
          const dRes = await fetch(`/api/cleaner/jobs/${jobId}/draft`, {
            cache: "no-store", headers: { "X-Cleaner-Draft-Identity": draftIdentity },
          });
          if (!isCurrent()) return;
          if (revokeAccess(dRes.status)) return;
          if (!dRes.ok) throw new Error("Draft read failed");
          const dBody = await dRes.json();
          if (!isCurrent()) return;
          const envelope = dBody?.draft;
          if (
            !dBody || typeof dBody !== "object" || Array.isArray(dBody) ||
            (envelope !== null && (
              !envelope || typeof envelope !== "object" || Array.isArray(envelope) ||
              typeof envelope.updatedAt !== "string" ||
              typeof envelope.updatedByUserId !== "string" ||
              typeof envelope.updatedByName !== "string" ||
              typeof envelope.editorSessionId !== "string" ||
              !envelope.state || typeof envelope.state !== "object" || Array.isArray(envelope.state)
            ))
          ) throw new Error("Invalid draft response");

          // Local mirror may hold work the server never received (backgrounded
          // before the flush landed). Merge both — uploads are unioned so a
          // photo recorded in either place can never be dropped.
          const local = readCleanerLocalDraft(draftIdentity);
          const localState = local.status === "ready" ? local.state : null;
          setLegacyDraftPresent(hasLegacyCleanerLocalDraft(jobId));
          setLocalRecoveryWarning(local.status === "invalid" || local.status === "unavailable"
            ? "Local recovery data could not be read. It has been kept unchanged; server saves remain separate."
            : null);

          const serverState = envelope?.state as Record<string, any> | undefined;

          const recovered = serverState && localState ? mergeDraftStates(serverState, localState) : serverState ?? localState;
          // Server removals and destinations win over stale device recovery.
          const merged = recovered && envelope?.evidenceReceipts ? reconcileEvidenceState(recovered, serverState ?? {}, envelope.evidenceReceipts) : recovered;
          // Device work the server never received must still reach it.
          draftChangedRef.current = localState ? recoveredDraftNeedsSync(merged, serverState) : false;
          draftBaselineRef.current = null;
          if (merged) {
            restoreDraftState(merged);
            setDraftInfo({
              updatedAt: typeof envelope?.updatedAt === "string" ? envelope.updatedAt : null,
              updatedByName: typeof envelope?.updatedByName === "string" ? envelope.updatedByName : null,
            });
          }
          const savedUpdate = data.laundryState?.savedUpdate as SavedCleanerLaundryUpdate | null | undefined;
          if (savedUpdate) {
            // Only an explicit edit based on this receipt can supersede its fields.
            // Older/pre-send drafts must never erase the committed update.
            restoreLaundryReceipt(savedUpdate, merged?.laundry?.editingAfterSend === true && merged?.laundry?.receiptId === savedUpdate.id);
          }
          draftHydratedRef.current = true;
        } catch {
          if (!isCurrent()) return;
          throw new Error("Could not restore saved progress. Try again before editing this job.");
        }
      }
      hasLoadedOnceRef.current = true;
    } catch (e: any) {
      if (!isCurrent()) return;
      if (draftHydratedRef.current) {
        // A focus/file-picker refresh must not unmount active upload controls.
        setNotice({ tone: "danger", text: "Could not refresh job. Try again shortly." });
      } else {
        setError(e?.message || "Could not load job");
      }
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [jobId, draftIdentity, restoreDraftState, resetDraftSave, restoreLaundryReceipt]);

  React.useEffect(() => {
    void load();
    return () => { ++loadGenerationRef.current; };
  }, [load]);

  // The server can stop the clock without the cleaner touching anything: the
  // geofence sweep closes the open TimeLog and sets PAUSED when they leave the
  // site (lib/gps/departure-clockout.ts). The workspace only loaded once on
  // mount, so it kept rendering a running, ticking timer against a log that was
  // already closed — the cleaner watched time accrue that was not being
  // recorded. Re-read on focus, and periodically as a backstop.
  React.useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    const timer = setInterval(refresh, 90_000);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
      clearInterval(timer);
    };
  }, [load]);

  const job = payload?.job;
  const template = payload?.template;
  const schema: FormSchema | null = template?.schema ?? null;
  const jobTasks: JobTask[] = Array.isArray(payload?.jobTasks) ? payload.jobTasks : [];
  const timeState = payload?.timeState ?? { isRunning: false, completedSeconds: 0 };
  const status: string = job?.status ?? "";
  const locked = LOCKED.includes(status);
  const property = job?.property ?? {};
  const addressLine = [property.address, property.suburb, property.state, property.postcode].filter(Boolean).join(", ");
  const hasCheckin = Boolean(job?.gpsCheckInAt);
  // A tap on the property's own NFC tag, by THIS cleaner, on THIS job. It is
  // stronger arrival evidence than a GPS fix — the phone was held against a
  // tag fixed to the building — and it is what lets the clock-in stop
  // demanding a location the cleaner may be standing somewhere they cannot get.
  const nfcArrival = Boolean(payload?.nfcArrival);

  // ARRIVED BY TAG. The landing page sets this after an accepted scan.
  //
  // Tapping a tag screwed to the door IS the deliberate act of starting work,
  // so the clock starts by itself rather than asking the cleaner to confirm on
  // screen what they just confirmed with their hands. Any gate that is about
  // the WORK still fires — clockIn opens the read-first dialog exactly as it
  // does for a button press.
  const searchParams = useSearchParams();
  const arrivedByTag = searchParams?.get("via") === "nfc";
  const autoStartedRef = React.useRef(false);
  const propertyId: string | null = job?.propertyId ?? (property as any)?.id ?? null;

  // Accept gate: gate on THIS cleaner's own assignment response, not the job's
  // global status (a job can be ASSIGNED overall while still PENDING for me).
  const responseStatus: string | null = payload?.assignmentState?.responseStatus ?? null;
  const needsAcceptance = responseStatus === "PENDING";
  needsAcceptanceRef.current = needsAcceptance;

  // Laundry is captured on submit only for AIRBNB_TURNOVER jobs on
  // laundry-enabled properties, and never on reworks (reworks reuse the
  // original clean's linen) — the SAME shared predicate the submit route
  // enforces (lib/laundry/eligibility.ts), so the UI matches what's persisted.
  // Non-turnover jobs show NO laundry fields at all (no bag row, no start
  // confirm, no outcome section).
  const laundryEnabled = isLaundryUpdateEligible(job, property as any);

  // Final check-up items resolved server-side in the form payload (R7). A 422
  // FINAL_CHECKUP_REQUIRED response overrides this with the server's missing
  // list until the next successful submit attempt.
  const finalCheckupPayloadItems: ResolvedFinalCheckupItem[] = React.useMemo(
    () =>
      Array.isArray(payload?.finalCheckup?.items)
        ? (payload.finalCheckup.items as ResolvedFinalCheckupItem[]).filter(
            (item) => item && typeof item.id === "string" && typeof item.title === "string"
          )
        : [],
    [payload]
  );
  const finalCheckupItems = finalCheckupServerItems ?? finalCheckupPayloadItems;

  // Structured early-check-in / late-checkout rules (R6c).
  const timingRules: JobTimingRulesPayload | null =
    payload?.timingRules && typeof payload.timingRules === "object" ? payload.timingRules : null;

  // ── Job-start "Before you start" gate ──────────────────────────────────────
  // Two different questions (see lib/cleaner/team-state.ts): "is the clean
  // underway?" (team — unlocks the checklist for a co-cleaner) vs "has MY clock
  // started?" (own — drives pay/time). Conflating them pinned the second
  // cleaner on Set-up behind the start gate while the job was IN_PROGRESS.
  const teamState = {
    jobStatus: status,
    anyTeamTimeLog: payload?.teamStarted === true,
    ownRunning: Boolean(timeState.isRunning),
    ownCompletedSeconds: timeState.completedSeconds ?? 0,
  };
  const teamStarted = isTeamStarted(teamState);
  const ownStarted = isOwnStarted(teamState);
  React.useEffect(() => {
    // The job has started for this cleaner: the pre-start ticks have done their job.
    if (ownStarted) clearStartGateTicks(browserSessionStore(), draftIdentity);
  }, [ownStarted, draftIdentity]);

  // Laundry card state: has the cleaner changed anything since the early send?
  const laundryCurrentSignature = JSON.stringify({
    laundryOutcome,
    bagLocation: laundryBagLocation.trim(),
    bagCount: laundryBagCount,
    photoKey: laundryPhoto[0]?.key ?? null,
    skipCode: laundryOutcome === "READY_FOR_PICKUP" ? null : laundrySkipCode,
    skipNote: laundrySkipNote.trim(),
  });
  const laundryAmendedSinceSend =
    Boolean(laundryEarlySentAt) && laundrySentSnapshot !== null && laundryCurrentSignature !== laundrySentSnapshot;
  /** SENT + untouched → the card renders a read-only summary with "Edit update". */
  const laundryLocked = Boolean(laundryEarlySentAt) && !laundryEditingAfterSend && !laundryAmendedSinceSend;
  const propertyCode: string = (property as any)?.name ?? "";
  const expectedDurationMinutes: number | null =
    (property as any)?.cleaningDurationMinutes != null
      ? Number((property as any).cleaningDurationMinutes)
      : job?.estimatedHours != null
      ? Math.round(Number(job.estimatedHours) * 60)
      : null;
  const bagLabel: string = (property as any)?.laundryBagLabel ?? "";
  const bagColor: string = (property as any)?.laundryBagColor ?? "";
  const setupGuideEntries: Array<{
    id?: string;
    kind?: string;
    label?: string;
    instructions?: string;
    images?: Array<{ url?: string; caption?: string }>;
  }> = Array.isArray((property as any)?.setupGuide) ? (property as any).setupGuide : [];
  const restockNeeds: Array<{ name: string; needed: number; unit?: string | null }> = Array.isArray(
    payload?.restockNeeds
  )
    ? payload.restockNeeds
    : [];
  // Recurring-issue watch-outs from previous cleans (Phase 7a).
  const recurringIssues: string[] = Array.isArray(payload?.recurringIssues)
    ? payload.recurringIssues.filter((r: unknown): r is string => typeof r === "string")
    : [];
  const requireStartConfirmation = payload?.requireJobStartConfirmation !== false;
  // Admin opt-in (default OFF): an unticked required checkbox blocks submit.
  // Read strictly as `=== true` so a payload from an older server (flag absent)
  // keeps the historic, non-blocking behaviour.
  const requiredChecklistTicksBlockSubmit = payload?.requiredChecklistTicksBlockSubmit === true;
  const canUseNoPhoto = payload?.canUseNoPhoto === true;
  // The organisation may reject submissions that break the extended checks;
  // then (and only for work started after it was switched on) they show inline.
  const enforceExtendedRules = useExtendedEnforcement(jobId, Boolean(ownStarted));
  // Laundry-bag confirmation only when there's a labelled bag on a laundry job.
  const laundryBagConfirmRequired = requireStartConfirmation && laundryEnabled && Boolean(bagLabel);
  // Only the FIRST person to start does the heavyweight confirmations. A second
  // cleaner joining an in-progress clean isn't re-asked to verify the property
  // code the first starter already confirmed.
  //
  // This used to also bail out on `hasCheckin` (the job-level, immutable
  // Job.gpsCheckInAt). That scalar belongs to whoever arrived FIRST, so after an
  // admin bounced a started job back to ASSIGNED and reassigned it, the new
  // cleaner saw no start verification at all — while the server still demanded
  // the confirmations from them (their own TimeLog is empty), rejecting every
  // clock-in with JOB_START_CONFIRMATION_REQUIRED. The predicate now keys off
  // "is the clean running right now?" instead of stale artifacts.
  const startGateBlocks = requiresStartConfirmations({
    ...teamState,
    requireStartConfirmation,
    locked,
    needsAcceptance,
    hasJobCheckIn: hasCheckin,
  });
  // Visibility: own start OR team start (or a recorded GPS check-in) — but never
  // while this cleaner still owes their own start verification, or the workspace
  // would skip Set-up and hide the very tick they need.
  const hasStarted = !startGateBlocks && (hasCheckin || isStartedForVisibility(teamState));
  const startGateSatisfied =
    !startGateBlocks ||
    (propertyCodeConfirmed && (!laundryBagConfirmRequired || laundryBagConfirmed));
  // Show the info/gate card before AND during the clean (so setup references,
  // bag and code stay available mid-clean) — collapsed by default once started.
  const showStartGateCard = !locked && !needsAcceptance;
  const [setupCardOpen, setSetupCardOpen] = React.useState(false);
  const setupCardExpanded = !hasStarted || setupCardOpen;

  function formatDurationMinutes(mins: number): string {
    if (mins <= 0) return "—";
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    if (h > 0 && m > 0) return `${h}h ${m}m`;
    if (h > 0) return `${h}h`;
    return `${m}m`;
  }

  // Client / admin-flagged requests for THIS job — sourced from the same jobTasks
  // the checklist uses (source CLIENT / ADMIN) plus the quote's client-requested
  // additionals (payload.jobMeta.additionals — the form's "Additionals
  // (client-requested)" section). These are the things the cleaner must not miss.
  const importantRequests = React.useMemo<ImportantRequest[]>(() => {
    const out: ImportantRequest[] = [];
    for (const t of jobTasks) {
      const s = String(t.source ?? "").toUpperCase();
      if (s !== "CLIENT" && s !== "ADMIN") continue;
      out.push({
        key: `task-${t.id}`,
        title: t.title,
        detail: t.description ?? undefined,
        source: s === "CLIENT" ? "Client request" : "Admin request",
      });
    }
    const additionals = Array.isArray(payload?.jobMeta?.additionals) ? payload.jobMeta.additionals : [];
    for (const a of additionals) {
      if (!a || typeof a !== "object") continue;
      const title = typeof a.label === "string" ? a.label.trim() : "";
      if (!title) continue;
      out.push({
        key: `additional-${a.id ?? title}`,
        title,
        detail: typeof a.instructions === "string" && a.instructions.trim() ? a.instructions : undefined,
        source: "Client-requested extra",
      });
    }
    return out;
  }, [jobTasks, payload]);

  // One-time attention popup on open (per job, remembered in localStorage).
  const ackKey = `sneek-v2-important-ack-${jobId}`;
  const [importantAck, setImportantAck] = React.useState(false);
  const [importantOpen, setImportantOpen] = React.useState(false);
  const importantShownRef = React.useRef(false);
  React.useEffect(() => {
    if (importantShownRef.current || loading) return;
    if (locked || needsAcceptance) return;
    if (importantRequests.length === 0) return;
    importantShownRef.current = true;
    let acked = false;
    try {
      acked = typeof window !== "undefined" && window.localStorage.getItem(ackKey) === "1";
    } catch {
      /* private mode — treat as not yet acknowledged */
    }
    setImportantAck(acked);
    if (!acked) setImportantOpen(true);
  }, [loading, locked, needsAcceptance, importantRequests.length, ackKey]);

  function acknowledgeImportant() {
    try {
      window.localStorage.setItem(ackKey, "1");
    } catch {
      /* best-effort */
    }
    setImportantAck(true);
    setImportantOpen(false);
  }

  // Build the current draft state. Kept in a ref so the unload flush can read
  // the latest values without re-registering listeners on every keystroke.
  const buildDraftState = React.useCallback(
    () => ({
      v2: true,
      updatedAt: new Date().toISOString(),
      answers,
      uploads,
      taskDrafts,
      bulkPool,
      laundry: {
        receiptId: laundryReceiptId,
        editingAfterSend: laundryEditingAfterSend,
        outcome: laundryOutcome,
        bagLocation: laundryBagLocation,
        bagCount: laundryBagCount,
        skipCode: laundrySkipCode,
        skipNote: laundrySkipNote,
        photo: laundryPhoto,
      },
      carryForward: {
        hasNew: carryHasNew,
        notes: carryNotes,
        photos: carryPhotos,
      },
    }),
    [
      answers,
      uploads,
      taskDrafts,
      bulkPool,
      laundryReceiptId,
      laundryEditingAfterSend,
      laundryOutcome,
      laundryBagLocation,
      laundryBagCount,
      laundrySkipCode,
      laundrySkipNote,
      laundryPhoto,
      carryHasNew,
      carryNotes,
      carryPhotos,
    ],
  );
  const draftStateRef = React.useRef(buildDraftState);
  draftStateRef.current = buildDraftState;

  const evidenceSyncError = useSharedEvidenceSync({
    jobId, draftIdentity,
    canSync: () => draftHydratedRef.current && !draftSubmittedRef.current && !locked,
    readState: () => draftStateRef.current(), restore: restoreDraftState,
  });

  // Keep a synchronous local mirror; queued server delivery is separate.
  const mirrorDraft = React.useCallback(() => {
    const state = draftStateRef.current();
    const saved = writeCleanerLocalDraft(draftIdentity, state);
    setLocalRecoveryWarning(saved ? null : "Local recovery is unavailable. Keep this page open until the server save is confirmed.");
    return state;
  }, [draftIdentity]);

  const flushDraft = React.useCallback(
    (opts?: { keepalive?: boolean }) => {
      const gate = {
        hydrated: draftHydratedRef.current, locked, submitted: draftSubmittedRef.current,
        needsAcceptance: needsAcceptanceRef.current, changed: draftChangedRef.current,
      };
      if (!mayPersistCleanerDraft(gate)) return;
      void saveDraft(jobId, editorSessionIdRef.current, mirrorDraft(), opts?.keepalive === true);
    },
    [jobId, locked, mirrorDraft, saveDraft],
  );

  // Flush immediately when the tab is hidden or the PWA is closed/evicted.
  React.useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") flushDraft({ keepalive: true });
    };
    const onPageHide = () => flushDraft({ keepalive: true });
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [flushDraft]);

  // Debounced shared-draft autosave — mirrors v1's PATCH /draft envelope
  // ({ editorSessionId, state }) so a co-cleaner or another device can resume.
  // Mirror edits immediately; keep network writes debounced. Page-hide delivery
  // is best effort and must not be represented as a confirmed server save.
  React.useEffect(() => {
    if (!draftHydratedRef.current || loading || !job || locked || draftSubmittedRef.current) return;
    // The first pass after hydration records the baseline; only a change from
    // it (or recovered work the server lacks) starts saving.
    const fingerprint = cleanerDraftFingerprint(draftStateRef.current());
    if (draftBaselineRef.current === null) draftBaselineRef.current = fingerprint;
    if (fingerprint !== draftBaselineRef.current) draftChangedRef.current = true;
    const gate = {
      hydrated: true, locked, submitted: false, needsAcceptance, changed: draftChangedRef.current,
    };
    if (!mayMirrorCleanerDraft(gate)) return;
    mirrorDraft();
    // An offer keeps a real change on this device only; it is saved once accepted.
    if (!mayPersistCleanerDraft(gate)) return;
    markDraftDirty();
    if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
    draftTimerRef.current = setTimeout(() => {
      draftTimerRef.current = null;
      flushDraft();
    }, 1500);
    return () => {
      if (draftTimerRef.current) {
        clearTimeout(draftTimerRef.current);
        draftTimerRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    answers,
    uploads,
    taskDrafts,
    bulkPool,
    laundryOutcome,
    laundryBagLocation,
    laundryBagCount,
    laundrySkipCode,
    laundrySkipNote,
    laundryPhoto,
    carryHasNew,
    carryNotes,
    carryPhotos,
    locked,
    loading,
    needsAcceptance,
    jobId,
    flushDraft,
    mirrorDraft,
    markDraftDirty,
  ]);

  function flash(tone: "success" | "danger" | "info", text: string) {
    setNotice({ tone, text });
    if (tone !== "danger") setTimeout(() => setNotice(null), 4000);
  }

  async function post(url: string, body?: unknown) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      // Carry the server's machine-readable rejection through so callers can
      // branch (e.g. FINAL_CHECKUP_REQUIRED reopens the acknowledgement dialog).
      const err = new Error(data.error || "Request failed") as Error & {
        code?: string;
        data?: unknown;
      };
      if (typeof data.code === "string") err.code = data.code;
      err.data = data;
      throw err;
    }
    return data;
  }

  /**
   * Clock-in/out GPS. Uses the shared accurate-fix helper (one-shot then a
   * short best-fix watch window) rather than accepting the FIRST fix, which on
   * WiFi-only devices is often a 500m-5km triangulation — that was the source
   * of inaccurate clock-in/out locations while photo stamps (already using this
   * helper) were correct.
   */
  async function getGps(): Promise<{ lat: number; lng: number; accuracy: number | null }> {
    const fix = await getAccuratePosition();
    return { lat: fix.lat, lng: fix.lng, accuracy: fix.accuracy };
  }

  /**
   * Clock-in: capture GPS → gps-checkin, then start the clock.
   *
   * RESUMING is different from arriving. When this cleaner already has recorded
   * time (they clocked out and came back to finish the form), we only restart
   * the timer — no geolocation, no gps-checkin. Re-running the arrival capture
   * used to stamp the cleaner's current position (often home) over the original
   * arrival coordinates. The server also refuses to overwrite an existing
   * check-in, so this is belt-and-braces.
   */
  /**
   * @param offSiteAnswer replayed on the retry that follows the off-site prompt.
   *   Passed explicitly rather than read from state so the retry cannot race the
   *   setState that triggered it.
   */
  async function clockIn(
    offSiteArg?: { code: string; note: string },
    /** Replayed on the retry that follows the start-briefing dialog. */
    briefingAck?: StartBriefingAckEntry[],
    /** Fingerprint of the briefing the dialog showed, so an edit made meanwhile is caught. */
    briefingHash?: string
  ) {
    if (onlineAction.blocked) { flash("danger", onlineAction.uncertain ? "Check the latest server status before clocking in." : "Clock-in needs a connection."); return; }
    // `clockIn` is also wired straight to onClick in places, which would pass a
    // MouseEvent here — accept only a real answer object.
    const offSiteAnswer =
      offSiteArg && typeof (offSiteArg as any).code === "string" ? offSiteArg : undefined;
    // "Resume" = MY clock has run before. A job-level check-in left behind by a
    // previous cleaner is not my arrival, so a fresh assignee still runs the
    // arrival capture (the server preserves the original check-in regardless).
    // `hasCheckin` is job-level and can belong to a previous assignee, which
    // is why it is qualified. An NFC arrival is not: the server recorded it
    // against this user on this job, so it stands on its own.
    const isResume = ownStarted || nfcArrival || (hasCheckin && !startGateBlocks);

    // Client-side gate: block until the pre-start confirmations are ticked. The
    // server enforces this too — this just gives a clear message before the POST.
    if (startGateBlocks && !startGateSatisfied) {
      flash(
        "danger",
        laundryBagConfirmRequired
          ? "Confirm the property code and the correct laundry bag before clocking in."
          : "Confirm the property code before clocking in."
      );
      return;
    }
    try { onlineAction.begin("Clock-in"); } catch (error: any) { flash("danger", error.message); return; }
    let actionError: unknown;
    setBusy("clockin");
    const isReplay = Boolean(offSiteAnswer || briefingAck);
    try {
      // Another job already on the clock refuses this start (409
      // ACTIVE_JOB_IN_PROGRESS). Ask the read-only pre-flight first so the
      // cleaner learns it now, not after the location wait and the briefing.
      // A failed check is not an answer: the start itself still decides.
      if (!isReplay) {
        const conflict = await fetchActiveJobConflict(jobId);
        if (conflict) {
          setActiveJobConflict(conflict);
          return;
        }
      }
      // LIVE LOCATION IS REQUIRED FOR EVERY START AND RESUME (2026-11): the
      // notice must be accepted and the phone must give a fix, unless this
      // cleaner arrived by tapping the tag. The fix is judged by the server
      // for THIS cleaner's segment (teammates and resumes included); it is no
      // longer only the first arrival that is checked.
      let startFix: GateFix | null = null;
      // Permission granted but no position: start with the person's reason.
      let startNoFix: GateNoFix["noFix"] | null = null;
      if (!nfcArrival) {
        let ready = reusableStartLocation(keptStartLocationRef.current, jobId, Date.now());
        if (!ready) {
          keptStartLocationRef.current = null;
          setClockInStatus(CLOCK_IN_LOCATING_TEXT);
          try {
            ready = await locationGate.ensureReady();
          } finally {
            setClockInStatus(null);
          }
          if (!ready) return;
          keptStartLocationRef.current = keepStartLocation(jobId, ready, Date.now());
        }
        if (isGateNoFix(ready)) startNoFix = ready.noFix;
        else if (ready !== "NOT_REQUIRED") startFix = ready;
      }
      if (!isResume && startFix) {
        const gps = startFix;
        const checkin = await onlineAction.post(`/api/cleaner/jobs/${jobId}/gps-checkin`, {
          lat: gps.lat,
          lng: gps.lng,
          accuracy: gps.accuracy,
          confirmed: true,
          ...(offSiteAnswer ? { reasonCode: offSiteAnswer.code, note: offSiteAnswer.note } : {}),
        }, draftIdentity).catch((err: any) => {
          // 409 = the server wants a reason for the distance before it records
          // anything.
          if ((err?.data as any)?.error === "OFF_SITE_REASON_REQUIRED") return err.data;
          throw err;
        });

        if (checkin?.error === "OFF_SITE_REASON_REQUIRED") {
          setOffSitePrompt({
            message: checkin.message,
            distanceMeters: checkin.distanceMeters ?? null,
            reasons: checkin.reasons ?? [],
          });
          return;
        }

        if (checkin?.lowAccuracy) {
          // The server has always returned this and the client always discarded
          // it, so a ±3 km fix was recorded as if it were evidence.
          flash("info", "Your location is only roughly accurate here — we've noted that.");
        }
      }
      const started = await onlineAction.post(`/api/cleaner/jobs/${jobId}/start`, {
        allowFutureStart: true,
        propertyCodeConfirmed,
        laundryBagConfirmed,
        ...(briefingAck ? { startBriefingAck: briefingAck } : {}),
        ...(briefingAck && briefingHash ? { startBriefingHash: briefingHash } : {}),
        ...(startFix ? {
          startLocation: {
            lat: startFix.lat,
            lng: startFix.lng,
            accuracy: startFix.accuracy,
            ...(offSiteAnswer ? { reasonCode: offSiteAnswer.code, note: offSiteAnswer.note } : {}),
          },
        } : startNoFix ? { startLocation: { noFix: startNoFix } } : {}),
      }, draftIdentity).catch((err: any) => {
        // 409 = there are things this cleaner must READ before the clock
        // starts. The server returns the resolved list so the dialog and the
        // gate can never disagree about what has to be read.
        if ((err?.data as any)?.code === "START_BRIEFING_REQUIRED") return err.data;
        // 409 = THIS cleaner's fix is beyond the on-site radius (a teammate
        // or a resume): the same coded-reason prompt as the arrival check-in.
        if ((err?.data as any)?.error === "OFF_SITE_REASON_REQUIRED") return err.data;
        if ((err?.data as any)?.error === "LOCATION_NOTICE_REQUIRED") locationGate.forgetAcknowledgement();
        // 409 = another job is on the clock (it started after the pre-flight).
        if ((err?.data as any)?.code === "ACTIVE_JOB_IN_PROGRESS") return err.data;
        throw err;
      });

      if (started?.code === "ACTIVE_JOB_IN_PROGRESS") {
        const conflict = parseActiveJobConflict(started);
        if (conflict) {
          setActiveJobConflict(conflict);
          return;
        }
        throw new Error(typeof started.error === "string" ? started.error : "You already have another active job.");
      }

      if (started?.error === "OFF_SITE_REASON_REQUIRED") {
        setOffSitePrompt({
          message: started.message,
          distanceMeters: started.distanceMeters ?? null,
          reasons: started.reasons ?? [],
        });
        return;
      }

      if (started?.code === "START_BRIEFING_REQUIRED") {
        setBriefingPrompt({
          items: started.items ?? [],
          stale: started.reason === "STALE",
        });
        return;
      }

      keptStartLocationRef.current = null;
      flash("success", isResume ? "Timer resumed." : "Clocked in — job started.");
      await load();
    } catch (e: any) {
      actionError = e;
      // An unexpected failure: the next press asks for a fresh location.
      keptStartLocationRef.current = null;
      flash("danger", e.message);
    } finally {
      onlineAction.finish(actionError);
      setBusy(null);
    }
  }

  // Start the clock for someone who arrived by tapping the tag.
  //
  // Guarded by a ref rather than by state: clockIn can re-render this
  // component several times (busy flags, the briefing dialog opening), and a
  // state-based guard would let a second run slip through between renders —
  // which on a job already running would read as a clock-out.
  React.useEffect(() => {
    if (!arrivedByTag || autoStartedRef.current) return;
    if (busy) return;
    // Already on the clock: the tap that brought them here was a check-OUT,
    // which the scan endpoint has already performed. Nothing to start.
    if (ownStarted) return;
    autoStartedRef.current = true;
    void clockIn();
    // clockIn is stable for the life of this component and intentionally not
    // a dependency — listing it would re-run this on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [arrivedByTag, busy, ownStarted]);

  async function pauseClock() {
    try { onlineAction.begin("Pause clock"); } catch (error: any) { flash("danger", error.message); return; }
    let actionError: unknown;
    setBusy("pause");
    try {
      const data = await onlineAction.post(`/api/cleaner/jobs/${jobId}/stop`, {}, draftIdentity);
      // Where this segment ended (optional; never blocks pausing).
      if (data?.clockOut?.timeLogId) try {
        const gps = await getGps();
        await post(`/api/cleaner/jobs/${jobId}/gps-checkout`, { lat: gps.lat, lng: gps.lng, accuracy: gps.accuracy, timeLogId: data.clockOut.timeLogId });
      } catch {
        /* GPS optional */
      }
      flash("info", "Clock paused. Your location is no longer shared.");
      await load();
    } catch (e: any) {
      actionError = e;
      flash("danger", e.message);
    } finally {
      onlineAction.finish(actionError);
      setBusy(null);
    }
  }

  // Clock out WITHOUT the form (admin-allowlisted): the clock stops but the job
  // stays open — not counted as completed until the form is submitted.
  async function clockOutEarly() {
    if (onlineAction.blocked) { flash("danger", "Reconnect and check the latest server status before clocking out."); return; }
    if (
      typeof window !== "undefined" &&
      !window.confirm(
        "Clock out and finish the form later?\n\nThe clock will stop, but this job stays open and is NOT counted as completed until you come back and submit the form."
      )
    )
      return;
    try { onlineAction.begin("Clock out early"); } catch (error: any) { flash("danger", error.message); return; }
    let actionError: unknown;
    setBusy("clockout-early");
    try {
      const data = await onlineAction.post(`/api/cleaner/jobs/${jobId}/clock-out-early`, {}, draftIdentity);
      if (data.clockOut?.timeLogId) try {
        const gps = await getGps();
        await post(`/api/cleaner/jobs/${jobId}/gps-checkout`, { lat: gps.lat, lng: gps.lng, accuracy: gps.accuracy, timeLogId: data.clockOut.timeLogId });
      } catch {
        /* GPS optional */
      }
      flash("success", `${data.clockOut ? "Clocked out." : "Your clock is already stopped."} Come back any time to finish the form — the job isn't complete until it's submitted.`);
      await load();
    } catch (e: any) {
      actionError = e;
      flash("danger", e.message);
    } finally {
      onlineAction.finish(actionError);
      setBusy(null);
    }
  }

  function setTask(id: string, patch: Partial<TaskDraft>) {
    setTaskDrafts((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }));
  }

  async function checkActionStatus() {
    const generation = loadGenerationRef.current;
    try {
      await onlineAction.reconcile(async () => {
        const response = await fetch(`/api/jobs/${jobId}/form`, { cache: "no-store" });
        const data = await response.json();
        if (generation !== loadGenerationRef.current) throw new Error("Job context changed. Check the current job status again.");
        if (!response.ok || data?.draftIdentity !== draftIdentity || data?.job?.id !== jobId ||
          typeof data?.timeState?.isRunning !== "boolean" || typeof data?.assignmentState?.responseStatus !== "string" ||
          (onlineAction.uncertain === "Laundry update" && !("laundryState" in data))) {
          throw new Error("The latest status could not be verified. Keep your draft and try checking again when connected.");
        }
        // Supersede reads that began before this explicit reconciliation.
        ++loadGenerationRef.current;
        setPayload(data);
        flash("info", `Latest server status checked: clock ${data.timeState.isRunning ? "running" : "stopped"}.` +
          (onlineAction.uncertain === "Laundry update" ? ` Laundry: ${data.laundryState?.status ?? "no update recorded"}. Review before sending another update.` : " Review the current state before continuing."));
      });
    } catch (error: any) { flash("danger", error.message); }
  }

  /**
   * The submit entry point the UI calls: when final check-up items apply, open
   * the acknowledgement dialog first; the dialog's completion calls submit()
   * with the recorded acknowledgements. No items → straight to submit.
   */
  function requestSubmit() {
    if (finalCheckupItems.length > 0) {
      setFinalCheckupOpen(true);
      return;
    }
    void submit();
  }

  async function restoreConfirmedUploads() {
    const scope = evidenceScopeRef.current;
    if (!scope) return { changed: false, records: [], activeCaptureIds: [] as string[] };
    const result = await checkSubmissionEvidence(scope);
    if (evidenceScopeRef.current !== scope) throw new Error("The form changed while checking uploads. Reload this job.");
    const projected = projectReconciledEvidence(draftStateRef.current(), result.reconciled, scope);
    if (projected.changed) {
      setUploads(projected.state.uploads ?? {});
      setBulkPool(projected.state.bulkPool ?? []);
      setTaskDrafts(projected.state.taskDrafts ?? {});
      setLaundryPhoto(projected.state.laundry?.photo ?? []);
      setCarryPhotos(projected.state.carryForward?.photos ?? []);
    }
    return { changed: projected.changed, records: result.records, activeCaptureIds: result.activeCaptureIds };
  }
  async function submit(opts?: { finalCheckupAck?: FinalCheckupAckEntry[] }) {
    const scope = evidenceScopeRef.current;
    try {
      if (scope) await withEvidenceSubmissionLock(scope, () => submitReady(opts));
      else await submitReady(opts);
    } catch (error) { flash("danger", error instanceof Error ? error.message : "Unable to submit. Please try again."); }
  }
  async function submitReady(opts?: { finalCheckupAck?: FinalCheckupAckEntry[] }) {
    if (onlineAction.uncertain) { flash("danger", "Check the latest server status before submitting."); return; }

    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      flash("danger", "Connect before submitting. Clock-out is not queued while offline.");
      return;
    }
    if (getActiveEvidenceUploadCount(evidenceScope) > 0) {
      flash("danger", "An upload is still running. Wait for it to finish before submitting.");
      return;
    }
    if (payload?.formContractError) {
      flash("danger", payload.formContractError);
      return;
    }
    if (evidenceScope) {
      try {
        const recovered = await restoreConfirmedUploads();
        if (recovered.changed) { flash("success", "Saved uploads restored. Review the form and submit again."); return; }
        if (recovered.activeCaptureIds.length) { flash("danger", "An upload is still running. Wait for it to finish before submitting."); return; }
      } catch { flash("danger", "Saved uploads could not be verified. Check your connection and try submitting again."); return; }
    }
    if (bulkPool.length || (laundryPhoto.length && (!laundryEnabled || laundryOutcome !== "READY_FOR_PICKUP")) || (carryPhotos.length && (!carryHasNew || !carryNotes.some(note => note.trim())))) {
      flash("danger", "Assign unfiled photos and explicitly remove unused laundry or next-clean photos before submitting. Failed upload attempts do not need to be removed."); return;
    }
    // Client-side validation gate (mirrors the server's required-field rules):
    // reveal inline errors + scroll to the first, and block the submit so the
    // cleaner sees exactly what's missing instead of a bare server rejection.
    if (schema) {
      const uploadCounts: Record<string, number> = {};
      for (const [fid, media] of Object.entries(uploads)) uploadCounts[fid] = media.length;
      // Pass the same laundry-ready state the server uses so laundry-conditional
      // fields validate identically client- and server-side (turnover jobs only).
      // Photo questions the office allowed this job to be submitted without
      // (server payload; the submit route re-reads the decisions).
      const formErrors = withoutAllowedUploads(collectFormErrors(
        schema,
        answers,
        uploadCounts,
        property ?? {},
        laundryEnabled ? laundryOutcome === "READY_FOR_PICKUP" : undefined,
        requiredChecklistTicksBlockSubmit,
        {
          canUseNoPhoto,
          reasons:
            ((answers as Record<string, unknown>).__noPhotoReasons as Record<
              string,
              { reasonCode: string }
            >) ?? {},
        },
        { extended: enforceExtendedRules, stockTable: payload?.stockTable }
      ), officeAllowedFieldIds(payload), uploadFieldIdsOf(schema));
      if (formErrors.length > 0) {
        if (typeof window !== "undefined") window.dispatchEvent(new Event("sneek:validate-form"));
        // Name the actual items (with their section) instead of a bare count —
        // an unticked confirmation checkbox is invisible in a long form, so
        // "3 items incomplete" left the cleaner hunting. The tappable rows in
        // the wrap-up list still jump straight to each field.
        const named = formErrors
          .slice(0, 3)
          .map((err) =>
            err.sectionLabel && err.sectionLabel !== err.label
              ? `${err.sectionLabel}: ${err.label}`
              : err.label
          )
          .join("; ");
        const more = formErrors.length > 3 ? ` (+${formErrors.length - 3} more)` : "";
        flash(
          "danger",
          `${formErrors.length} required item${formErrors.length > 1 ? "s" : ""} incomplete — ${named}${more}. Tap an item below to jump to it.`
        );
        return;
      }
    }
    // Laundry capture gate (laundry-enabled jobs) — mirrors the submit route's
    // laundry rules so the cleaner sees exactly what's missing.
    if (laundryEnabled) {
      if (!laundryOutcome) {
        flash("danger", "Choose a laundry outcome before submitting.");
        return;
      }
      if (laundryOutcome === "READY_FOR_PICKUP") {
        try { parseLaundryBagCountInput(laundryBagCount); } catch (error: any) { flash("danger", error.message); return; }
        if (!laundryBagLocation.trim()) {
          flash("danger", "Bag location is required when laundry is ready for pickup.");
          return;
        }
        if (laundryPhoto.length === 0) {
          flash("danger", "A laundry photo is required when laundry is marked ready.");
          return;
        }
      } else if (!laundrySkipCode) {
        flash("danger", "Select a reason when laundry isn't ready for pickup.");
        return;
      }
    }
    try { onlineAction.begin("Submit job"); } catch (error: any) { flash("danger", error.message); return; }
    let actionError: unknown;
    setBusy("submit");
    setNotice(null);
    try {
      // Build the uploads map (fieldId → [s3Key]) from captured media.
      const uploadKeys: Record<string, string[]> = {};
      for (const [fieldId, media] of Object.entries(uploads)) {
        if (media.length > 0) uploadKeys[fieldId] = media.map((m) => m.key);
      }
      // jobTasks decisions.
      const jobTasksPayload = jobTasks.map((t) => {
        const d = taskDrafts[t.id] ?? { decision: "OPEN", note: "", proof: [] };
        return {
          id: t.id,
          decision: (d.decision === "OPEN" ? "NOT_COMPLETED" : d.decision) as "COMPLETED" | "NOT_COMPLETED" | "NOT_APPLICABLE",
          note: d.note,
          proofKeys: d.proof.map((m) => m.key),
          missingPhotoReason: t.metadata?.strictPhoto ? undefined : d.missingPhotoReason?.trim() || undefined,
          observedBatteryPercent: t.metadata?.kind === "DEVICE_CHARGE" && d.decision === "COMPLETED" ? observedPercent(d.observedBatteryPercent) : undefined,
        };
      });

      // Carry-forward block for the next cleaner at this property. resolvedTaskIds
      // stays empty in v2 — incoming carry-forward tasks are resolved through the
      // unified checklist above; this card only raises NEW flags. New-flag photos
      // are namespaced so the route never confuses them with resolved-task proofs.
      const cleanCarryNotes = carryNotes.map((n) => n.trim()).filter(Boolean);
      const carryForwardPayload = {
        resolvedTaskIds: [] as string[],
        hasNew: carryHasNew && cleanCarryNotes.length > 0,
        newTaskNotes: carryHasNew ? cleanCarryNotes : [],
        taskPhotoKeys:
          carryHasNew && carryPhotos.length > 0
            ? { __carryForwardNew: carryPhotos.map((m) => m.key) }
            : {},
      };

      // Laundry captured at submit → same upload key + top-level fields the route
      // already reads (extractUploads → laundry_photo; body.laundryOutcome …).
      if (laundryEnabled && laundryOutcome === "READY_FOR_PICKUP" && laundryPhoto.length > 0) {
        uploadKeys[LAUNDRY_PHOTO_KEY] = laundryPhoto.map((m) => m.key);
      }

      const body: Record<string, unknown> = {
        templateId: template?.id,
        formContractVersion: 1,
        formRevision: payload?.formRevision,
        data: { ...answers, uploads: uploadKeys, carryForward: carryForwardPayload },
        jobTasks: jobTasksPayload,
      };
      if (opts?.finalCheckupAck && opts.finalCheckupAck.length > 0) {
        // Merge with anything acknowledged on a previous attempt (retry after a
        // 422 only re-walks the missing items). Latest ack per item wins.
        const merged = new Map<string, FinalCheckupAckEntry>();
        for (const entry of [...finalCheckupAckRef.current, ...opts.finalCheckupAck]) {
          if (entry?.itemId) merged.set(entry.itemId, entry);
        }
        const ackList = Array.from(merged.values());
        finalCheckupAckRef.current = ackList;
        body.finalCheckupAck = ackList;
      }
      // Only send the laundry block when it hasn't already been transmitted
      // unchanged. Previously submit re-sent it unconditionally, so an early
      // "send to laundry team now" produced a SECOND identical update at submit.
      if (laundryEnabled && laundryOutcome && (!laundryEarlySentAt || laundryAmendedSinceSend)) {
        body.laundryOutcome = laundryOutcome;
        body.laundryReady = laundryOutcome === "READY_FOR_PICKUP";
        // Tells the server this replaces the earlier update rather than adding one.
        if (laundryEarlySentAt) body.supersedesEarlyLaundryUpdate = true;
        if (laundryOutcome === "READY_FOR_PICKUP") {
          body.bagLocation = laundryBagLocation.trim();
          body.laundryBagCount = parseLaundryBagCountInput(laundryBagCount);
        } else {
          body.laundrySkipReasonCode = laundrySkipCode;
          if (laundrySkipNote.trim()) body.laundrySkipReasonNote = laundrySkipNote.trim();
        }
      }
      const data = await onlineAction.post(`/api/cleaner/jobs/${jobId}/submit`, body, draftIdentity);
      draftSubmittedRef.current = true;
      resetDraftSave();
      setFinalCheckupServerItems(null);
      // The job is done — clear the shared draft so no one resumes stale state.
      if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
      draftTimerRef.current = null;
      clearCleanerLocalDraft(draftIdentity);
      // Only the server can confirm this submission actually stopped a clock.
      // A stale tab or a delayed form must not request a new checkout location.
      if (data.clockOut?.timeLogId) try {
        const gps = await getGps();
        await post(`/api/cleaner/jobs/${jobId}/gps-checkout`, { lat: gps.lat, lng: gps.lng, accuracy: gps.accuracy, timeLogId: data.clockOut.timeLogId });
      } catch {
        /* GPS optional at clock-out */
      }
      flash("success", data.stockCorrectionRequired
        ? "Job submitted. Stock was already recorded for this clean; the office must review any stock correction."
        : data.payRequestsAlreadyRecorded
          ? "Job submitted. Existing extra-payment requests were kept; no duplicate request was created."
          : "Job submitted. Thank you.");
      await load();
      return data;
    } catch (e: any) {
      actionError = e;
      // Server-side final check-up gate (R7): reopen the dialog for exactly the
      // items the server says are missing.
      // Cleaning focus gate: re-read the focus (it may have changed) and show the proof area.
      if (e?.code === "CLEANING_FOCUS_PROOF_REQUIRED") {
        void cleaningFocus.reload();
        flash("danger", e.message);
        document.getElementById(FOCUS_PROOF_CARD_ID)?.scrollIntoView({ behavior: "smooth", block: "center" });
        return;
      }
      if (e?.code === "FINAL_CHECKUP_REQUIRED") {
        const serverItems = Array.isArray(e?.data?.items)
          ? (e.data.items as ResolvedFinalCheckupItem[]).filter(
              (item) => item && typeof item.id === "string" && typeof item.title === "string"
            )
          : [];
        if (serverItems.length > 0) setFinalCheckupServerItems(serverItems);
        setFinalCheckupOpen(true);
        flash("info", "Please complete the final check-up to submit.");
        return;
      }
      flash("danger", e.message);
    } finally {
      onlineAction.finish(actionError);
      setBusy(null);
    }
  }

  // ── Journey stage derivation + auto-advance ────────────────────────────────
  const enRouteActive = Boolean(job?.enRouteStartedAt) && !job?.arrivedAt;
  const arrived = Boolean(job?.arrivedAt) || hasCheckin;
  const derivedStage: JobStage = deriveJobStage({
    needsAcceptance,
    hasStarted,
    locked,
    enRouteActive,
    arrived,
    formComplete: false,
  });

  // Initialise the visible stage once the job has loaded.
  React.useEffect(() => {
    if (loading || !job || stageInitRef.current) return;
    stageInitRef.current = true;
    prevStartedRef.current = hasStarted;
    prevLockedRef.current = locked;
    prevNeedsAcceptRef.current = needsAcceptance;
    const saved = readRestorable<JobStage>(stageMemoryPath, stageMemoryKey);
    const reachable = saved === 1 ? needsAcceptance
      : !needsAcceptance && (saved === 2 || saved === 3 || ((saved === 4 || saved === 5) && hasStarted));
    setActiveStage(saved && reachable ? saved : derivedStage);
  }, [loading, job, derivedStage, hasStarted, locked, needsAcceptance, stageMemoryPath, stageMemoryKey, setActiveStage]);

  // Auto-advance on the SAME transitions that already happen today: accept →
  // setup, clock-in success → clean, submit success → wrap up.
  React.useEffect(() => {
    if (stageInitRef.current && !needsAcceptance && prevNeedsAcceptRef.current) setActiveStage(3);
    prevNeedsAcceptRef.current = needsAcceptance;
  }, [needsAcceptance, setActiveStage]);
  React.useEffect(() => {
    if (stageInitRef.current && hasStarted && !prevStartedRef.current) setActiveStage(4);
    prevStartedRef.current = hasStarted;
  }, [hasStarted, setActiveStage]);
  React.useEffect(() => {
    if (stageInitRef.current && locked && !prevLockedRef.current) setActiveStage(5);
    prevLockedRef.current = locked;
  }, [locked, setActiveStage]);

  // One list of this job's failed uploads (shown in the activity bar with a
  // single Retry all), and every acknowledged capture added to the draft —
  // including one that finished after its section collapsed or the cleaner
  // moved to another stage. Media are merged by key, so a receipt the field
  // already applied is not added twice.
  const uploadLabels = React.useMemo(() => {
    const fields = new Map<string, string>();
    const visit = (node: any) => {
      if (!node || typeof node !== "object") return;
      if (typeof node.id === "string" && typeof node.label === "string" && node.label.trim()) fields.set(node.id, stripHtmlToText(node.label).trim());
      for (const key of ["sections", "fields", "children"]) if (Array.isArray(node[key])) node[key].forEach(visit);
    };
    visit(schema);
    const tasks = new Map<string, string>(jobTasks.map((task: JobTask) => [String(task.id), String(task.title ?? "Task")]));
    return { fields, tasks };
  }, [schema, jobTasks]);
  const uploadLabelFor = React.useCallback((destination: EvidenceDestination): string | null => {
    switch (destination.type) {
      case "formField": return uploadLabels.fields.get(destination.fieldId) ?? null;
      case "jobTask": return uploadLabels.tasks.get(destination.taskId) ?? "Task photo";
      case "bulkPool": return "Bulk photos";
      case "laundry": return "Laundry photo";
      case "carryForwardNew": return "For the next clean";
    }
  }, [uploadLabels]);
  const applyAttachedEvidence = React.useCallback((destination: EvidenceDestination, receipt: EvidenceReceipt) => {
    const media: CapturedMedia = { key: receipt.key, url: receipt.url, kind: receipt.kind, ...(receipt.name ? { name: receipt.name } : {}) };
    switch (destination.type) {
      case "formField":
        setUploads(prev => ({ ...prev, [destination.fieldId]: unionMedia(prev[destination.fieldId], [media]) }));
        return;
      case "jobTask":
        setTaskDrafts(prev => ({ ...prev, [destination.taskId]: { ...prev[destination.taskId], proof: unionMedia(prev[destination.taskId]?.proof, [media]) } }));
        return;
      case "bulkPool":
        setBulkPool(prev => unionMedia(prev, [media]));
        return;
      case "laundry":
        setLaundryPhoto(prev => unionMedia(prev, [media]));
        return;
      case "carryForwardNew":
        setCarryPhotos(prev => unionMedia(prev, [media]));
        return;
    }
  }, []);
  useJobUploadRecovery({ scope: evidenceScope, locked, labelFor: uploadLabelFor, onAttached: applyAttachedEvidence });

  if (loading) {
    return (
      <div className="flex items-center justify-center py-24 text-[hsl(var(--e-muted-foreground))]">
        <Loader2 className="h-5 w-5 animate-spin" />
      </div>
    );
  }
  if (error || !job) {
    return (
      <div className="space-y-4">
        <BackLink />
        <EAlert tone="danger" title="Could not load job">
          {error || "This job is unavailable."}
        </EAlert>
        <EButton variant="outline" onClick={() => identityChanged ? window.location.reload() : void load()}>
          {identityChanged ? "Reload workspace" : "Try again"}
        </EButton>
      </div>
    );
  }

  // A device charge task counts as decided only when done with a photo, or not done with a reason (2026-11-20).
  const allTasksDecided = jobTasks.every((t) => {
    const draft = taskDrafts[t.id];
    const decision = draft?.decision ?? "OPEN";
    if (decision === "OPEN") return false;
    if (t.metadata?.kind !== "DEVICE_CHARGE") return true;
    return decision === "COMPLETED" ? (draft?.proof.length ?? 0) > 0 : Boolean(draft?.note.trim());
  });

  const readFirstItems: ReadFirstItem[] = buildReadFirstItems(payload);
  const contact = (payload?.contact ?? null) as JobContact | null;
  const navUrl = googleMapsDirectionsUrl({
    address: property?.address,
    suburb: property?.suburb,
    state: property?.state,
    postcode: property?.postcode,
    latitude: property?.latitude,
    longitude: property?.longitude,
    placeId: (property as any)?.placeId,
    name: property?.name,
  });

  // The single slice of workspace state each journey stage renders. All logic
  // (gates, autosave, validation, submit) still lives here — the stages are
  // presentation only.
  const api: WorkspaceApi = {
    draftSaveState: draftSave,
    retryDraftSave: () => { void flushDraft(); },
    prepareBulkAutoAssign: async () => {
      if (!draftHydratedRef.current || locked || draftSubmittedRef.current) throw new Error("Reload the current editable form before auto assigning.");
      const scope = evidenceScopeRef.current;
      if (!scope) throw new Error("Reload the current form before auto assigning.");
      return withEvidenceSubmissionLock(scope, async () => {
      const recovered = await restoreConfirmedUploads();
      if (recovered.activeCaptureIds.length || getActiveEvidenceUploadCount(evidenceScopeRef.current)) throw new Error("Wait for the current uploads to finish before auto assigning.");
      if (recovered.changed) throw new Error("Saved uploads restored. Tap Auto assign again to analyse the updated photo pool.");
      if (draftTimerRef.current) { clearTimeout(draftTimerRef.current); draftTimerRef.current = null; }
      const confirmed = await saveDraft(jobId, editorSessionIdRef.current, mirrorDraft());
      if (!confirmed) throw new Error("The current draft save was not confirmed. Finish saving, then try auto assign again.");
      });
    },
    reminderConfirm,
    cleaningFocus,
    payload,
    job,
    property,
    briefing,
    template,
    schema,
    jobId,
    status,
    locked,
    needsAcceptance,
    hasStarted,
    hasCheckin,
    propertyId,
    addressLine,
    propertyCode,
    navUrl,
    jobTypeLabel: job?.jobType ? titleCase(job.jobType) : "Job",
    expectedDurationMinutes,
    formatDurationMinutes,
    jobTasks,
    importantRequests,
    readFirstItems,
    contact,
    restockNeeds,
    recurringIssues,
    requiredChecklistTicksBlockSubmit,
    canUseNoPhoto,
    enforceExtendedRules,
    setupGuideEntries,
    teamStarted,
    ownStarted,
    laundryEnabled,
    bagLabel,
    bagColor,
    laundryBagLocationOptions: Array.isArray(payload?.laundryBagLocationOptions)
      ? (payload.laundryBagLocationOptions as string[])
      : [],
    timeState,
    busy,
    activeStage,
    setActiveStage,
    startGateBlocks,
    startGateSatisfied,
    clockInDisabled: onlineAction.blocked || (startGateBlocks && !startGateSatisfied),
    clockInStatus,
    propertyCodeConfirmed,
    setPropertyCodeConfirmed,
    laundryBagConfirmRequired,
    laundryBagConfirmed,
    setLaundryBagConfirmed,
    answers,
    uploads,
    onAnswer: (id, v) => setAnswers((prev) => ({ ...prev, [id]: v })),
    onUpload: (id, m) => setUploads((prev) => ({ ...prev, [id]: m })),
    taskDrafts,
    setTask,
    allTasksDecided,
    bulkPool,
    setBulkPool,
    setUploads,
    bulkAssignOpen,
    openBulkAssign: () => setBulkAssignOpen(true),
    closeBulkAssign: () => setBulkAssignOpen(false),
    laundryOutcome,
    setLaundryOutcome,
    laundryBagLocation,
    setLaundryBagLocation,
    laundryBagCount,
    setLaundryBagCount,
    laundryBagCountRecorded,
    laundryPhoto,
    setLaundryPhoto,
    laundrySkipCode,
    setLaundrySkipCode,
    laundrySkipNote,
    setLaundrySkipNote,
    laundryLocked,
    laundryAmendedSinceSend,
    beginLaundryEdit: () => setLaundryEditingAfterSend(true),
    laundryEarlySending,
    laundryEarlySentAt,
    laundryEarlyNotice,
    sendLaundryEarlyUpdate,
    carryHasNew,
    setCarryHasNew,
    carryNotes,
    setCarryNotes,
    carryPhotos,
    setCarryPhotos,
    finalCheckupItems,
    timingRules,
    flash,
    clockIn,
    pauseClock,
    clockOutEarly,
    submit,
    requestSubmit,
    load,
    openInfoDrawer: () => setInfoDrawerOpen(true),
    openContactSheet: () => setContactSheetOpen(true),
    openQuickActions: () => setQuickActionsOpen(true),
  };

  return (
    <EvidenceContext.Provider value={evidenceScope}>
    {/* data-tour-busy: no tour starts or continues while this cleaner's clock runs (tutorials). */}
    <div className="space-y-5" data-tour-busy={timeState?.isRunning ? "clock" : undefined}>
      {locationGate.element}
      {/* The header carries Back (to Today), the title and Property info (board "One job, four moments"). */}
      <JobHeader api={api} />
      {/* The five-stage rail sits right under the header; the written job
          status stays in the header badge (the workflow strip duplicated it). */}
      <StageNav api={api} />
      {!locked ? <DraftSaveStatus state={draftSave} onRetry={() => flushDraft()} /> : null}
      {!onlineAction.online ? <EAlert tone="warning" title="Saved on this phone, not sent yet">
        No signal. You can continue your draft and retain photos on this device. Nothing counts as sent until the save status says the draft save is confirmed. Clock changes, job offers, laundry updates and submission need a connection and are never queued automatically.
      </EAlert> : null}
      {onlineAction.uncertain ? <EAlert tone="danger" title="Action outcome needs checking">
        {onlineAction.uncertain} may have reached the server. Your draft and retained photos are unchanged.
        <EButton variant="outline" disabled={!onlineAction.online || onlineAction.checking} onClick={() => void checkActionStatus()}>
          {onlineAction.checking ? "Checking status…" : "Check latest server status"}
        </EButton>
      </EAlert> : null}
      {!locked && localRecoveryWarning ? <EAlert tone="info" title="Local recovery">{localRecoveryWarning}</EAlert> : null}
      {!locked && legacyDraftPresent ? <EAlert tone="info" title="Older local draft">
        An older unscoped local draft was not loaded or changed. Its ownership cannot be confirmed.
      </EAlert> : null}

      {/* Early-check-in / late-checkout rules (R6c) — visible on every stage.
          Same-day check-in rides along here: v1 job details surfaced it and v2
          dropped it (CP-9), leaving the cleaner blind to the hardest deadline on
          the job. It reads straight off the job row (the form route uses a
          Prisma `include`, so every Job scalar is already on the payload). */}
      {!locked ? (
        <TimingRuleBanners
          rules={timingRules}
          startTime={job?.startTime}
          dueTime={job?.dueTime}
          sameDayCheckin={{ active: job?.sameDayCheckin === true, time: job?.sameDayCheckinTime ?? null }}
        />
      ) : null}
      {/* The office changed the guest timing after this cleaner confirmed it
          (or they are working without a confirmation): read it again. */}
      {!locked ? (
        <TimingReconfirm
          jobId={jobId}
          ack={readTimingAckPayload(payload?.timingAck)}
          jobUnderway={Boolean(ownStarted)}
          onSaved={load}
        />
      ) : null}

      {/* "Looks unused — ask the office": the open question or the office's answer (Airbnb turnovers). */}
      {String(job?.jobType ?? "") === "AIRBNB_TURNOVER" ? (
        <UnusedCheckStatus key={jobId} jobId={jobId} revision={unusedCheckRevision} />
      ) : null}

      {notice ? (
        <EAlert tone={notice.tone === "danger" ? "danger" : notice.tone === "success" ? "success" : "info"}>
          {notice.text}
        </EAlert>
      ) : null}

      {/* Property access guide — self-fetching; hides when the property has none. */}
      {evidenceSyncError ? <p role="status" className="text-sm">Other-device photo updates are temporarily unavailable. Your current work is kept; syncing will retry.</p> : null}

      {/* Saved progress restored from another device / co-cleaner */}
      {!locked && draftInfo.updatedAt ? (
        <EAlert tone="info" title="Saved progress restored">
          {draftInfo.updatedByName ? `Last saved by ${draftInfo.updatedByName}` : "Draft restored"}
          {" · "}
          {new Date(draftInfo.updatedAt).toLocaleString("en-AU", {
            day: "2-digit",
            month: "short",
            hour: "2-digit",
            minute: "2-digit",
          })}
          . Your checklist and form answers keep saving automatically.
        </EAlert>
      ) : null}

      <div>
        {activeStage === 1 ? <StageAccept api={api} /> : null}
        {activeStage === 2 ? <StageTravel api={api} /> : null}
        {activeStage === 3 ? <StageSetup api={api} /> : null}
        {activeStage === 4 ? <StageClean api={api} /> : null}
        {activeStage === 5 ? <StageWrapup api={api} /> : null}

        <StageFooterNav api={api} />
      </div>

      {job?.laundryTask?.id ? (
        <OperationsDisclosure
          key={job.laundryTask.id}
          title="Track individual bags (optional)"
          description="Note labelled bags you saw at this property. This does not change the laundry run."
          icon={<Tags />}
        >
          <LinenBags initialTaskId={job.laundryTask.id} role="CLEANER" panel />
        </OperationsDisclosure>
      ) : null}

      {!locked && ((laundryPhoto.length > 0 && (!laundryEnabled || laundryOutcome !== "READY_FOR_PICKUP")) || (carryPhotos.length > 0 && (!carryHasNew || !carryNotes.some(note => note.trim())))) ? <EAlert tone="info" title="Unused attachments">
        These photos need an active laundry outcome or next-clean flag. Remove these successful attachments if they are no longer needed.
        {[...((!laundryEnabled || laundryOutcome !== "READY_FOR_PICKUP") ? laundryPhoto : []), ...((!carryHasNew || !carryNotes.some(note => note.trim())) ? carryPhotos : [])].map(media => <button type="button" key={media.key} className="block underline" onClick={() => {
          if (!evidenceScope) { flash("danger", "Reload the form before removing evidence."); return; }
          void removeEvidence(evidenceScope, media.key).then(() => {
            setLaundryPhoto(previous => previous.filter(item => item.key !== media.key));
            setCarryPhotos(previous => previous.filter(item => item.key !== media.key));
          }).catch(error => flash("danger", error instanceof Error ? error.message : "Removal failed."));
        }}>Remove {media.name || "photo"}</button>)}
      </EAlert> : null}
      <ActionFab
        api={api}
        open={quickActionsOpen}
        onOpenChange={setQuickActionsOpen}
        onUnusedCheckChanged={() => setUnusedCheckRevision((value) => value + 1)}
      />

      {/* One-time attention popup for client / admin requests on this job. */}
      <EModal
        open={importantOpen}
        onClose={() => setImportantOpen(false)}
        size="wide"
        eyebrow="Please read"
        title={
          <span className="flex items-center gap-2">
            <AlertTriangle className="h-5 w-5 text-[hsl(var(--e-gold))]" /> Important requests for this job
          </span>
        }
      >
        <div className="space-y-4">
          <p className="text-[0.875rem] text-[hsl(var(--e-text-secondary))]">
            The client and admin flagged these specific requests for this job. Please read them before you begin.
          </p>
          <ul className="space-y-3">
            {importantRequests.map((r) => (
              <li
                key={r.key}
                className={`rounded-[var(--e-radius)] ${toneNoticeClass("attention")} p-3`}
              >
                <p className="text-[0.9375rem] font-[600]">{r.title}</p>
                {r.detail ? (
                  <p className="mt-1 whitespace-pre-wrap text-[0.8125rem] text-[hsl(var(--e-text-secondary))]">
                    {r.detail}
                  </p>
                ) : null}
                <p className="mt-1.5 text-[0.625rem] uppercase tracking-[0.06em] text-[hsl(var(--e-text-faint))]">
                  {r.source}
                </p>
              </li>
            ))}
          </ul>
          <EButton variant="gold" className="w-full" onClick={acknowledgeImportant}>
            <CheckCircle2 className="h-4 w-4" /> I&apos;ve read these
          </EButton>
        </div>
      </EModal>

      {/* Location refused / unavailable — clock-in is blocked until it's on. */}
      <EModal
        open={Boolean(gpsBlocked)}
        onClose={() => setGpsBlocked(null)}
        eyebrow="Location required"
        title="We couldn't get your location"
      >
        <div className="space-y-4">
          <p className="text-[0.875rem] text-[hsl(var(--e-text-secondary))]">
            {gpsBlocked} Your arrival location is the evidence that you were at the property, so a
            job can&apos;t be started without it.
          </p>
          <div className="rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] p-3 text-[0.8125rem] text-[hsl(var(--e-text-secondary))]">
            <p className="font-[600] text-[hsl(var(--e-text-primary))]">To turn it back on</p>
            <p className="mt-1.5">
              <span className="font-[600]">iPhone:</span> Settings → Privacy &amp; Security →
              Location Services → Safari Websites → While Using the App. Then reload this page.
            </p>
            <p className="mt-1.5">
              <span className="font-[600]">Android:</span> tap the padlock in the address bar →
              Permissions → Location → Allow. Then reload this page.
            </p>
            <p className="mt-1.5">
              Still stuck outdoors or in a basement? Step outside for a moment, or call the office
              so they can start the job for you.
            </p>
          </div>
          <EButton
            variant="gold"
            className="w-full"
            onClick={() => {
              setGpsBlocked(null);
              void clockIn();
            }}
          >
            Try again
          </EButton>
        </div>
      </EModal>

      {/* Another job is on the clock — refused before any location wait (F10). */}
      <ActiveJobConflictDialog conflict={activeJobConflict} onClose={() => setActiveJobConflict(null)} />

      {/* Beyond the on-site radius — a coded reason is required before we record it. */}
      <EModal
        open={Boolean(offSitePrompt)}
        onClose={() => setOffSitePrompt(null)}
        size="wide"
        eyebrow="Check your location"
        title="Why are you starting from here?"
      >
        <div className="space-y-4">
          <p className="text-[0.875rem] text-[hsl(var(--e-text-secondary))]">
            {offSitePrompt?.message ??
              "You look like you're away from the property. Tell us why so we can record it properly."}
          </p>
          <div className="space-y-2">
            {(offSitePrompt?.reasons ?? []).map((reason) => (
              <label
                key={reason.code}
                className="flex cursor-pointer items-start gap-2.5 rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] p-3 text-[0.875rem]"
              >
                <input
                  type="radio"
                  name="off-site-reason"
                  className="mt-1"
                  checked={offSiteDraft.code === reason.code}
                  onChange={() => setOffSiteDraft((d) => ({ ...d, code: reason.code }))}
                />
                <span>{reason.label}</span>
              </label>
            ))}
          </div>
          <textarea
            className="w-full rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] bg-transparent p-3 text-[0.875rem]"
            rows={3}
            placeholder="Add any detail that helps (optional unless you picked 'Something else')."
            value={offSiteDraft.note}
            onChange={(e) => setOffSiteDraft((d) => ({ ...d, note: e.target.value }))}
          />
          <p className="text-[0.75rem] text-[hsl(var(--e-text-faint))]">
            This is sent to the office along with your distance from the property.
          </p>
          <EButton
            variant="gold"
            className="w-full"
            disabled={
              !offSiteDraft.code ||
              (offSiteDraft.code === "OTHER" && offSiteDraft.note.trim().length < 5)
            }
            onClick={() => {
              const answer = { code: offSiteDraft.code, note: offSiteDraft.note.trim() };
              setOffSitePrompt(null);
              void clockIn(answer);
            }}
          >
            Start the job
          </EButton>
        </div>
      </EModal>

      {/* Cleaning focus — once per job per cleaner, after the other popups; never blocks clock-in. */}
      {!locked ? (
        <CleaningFocusDialog
          api={cleaningFocus}
          suppressed={importantOpen || Boolean(briefingPrompt) || Boolean(gpsBlocked) || Boolean(offSitePrompt) || finalCheckupOpen}
        />
      ) : null}

      {/* Start briefing — opens on clock-in when the job carries anything the
          cleaner must have read first (timing rules, tasks, the job note). */}
      <StartBriefingDialog
        open={Boolean(briefingPrompt)}
        items={briefingPrompt?.items ?? []}
        stale={briefingPrompt?.stale}
        onClose={() => setBriefingPrompt(null)}
        onComplete={(ack) => {
          // Fingerprint what was READ, before the prompt (and its items) is cleared.
          const shownHash = startBriefingHash(briefingPrompt?.items ?? []);
          setBriefingPrompt(null);
          void clockIn(undefined, ack, shownHash);
        }}
      />

      {/* Final check-up acknowledgement — opens on submit when items apply. */}
      <FinalCheckupDialog
        open={finalCheckupOpen}
        items={finalCheckupItems}
        onClose={() => setFinalCheckupOpen(false)}
        onComplete={(ack) => {
          setFinalCheckupOpen(false);
          void submit({ finalCheckupAck: ack });
        }}
      />

      <ContactSheet
        open={contactSheetOpen}
        onClose={() => setContactSheetOpen(false)}
        contact={contact ?? ({} as JobContact)}
      />
      <PropertyInfoDrawer
        open={infoDrawerOpen}
        onClose={() => setInfoDrawerOpen(false)}
        property={property}
        propertyId={propertyId}
        showAccess={false}
        showReferences={false}
        keyPickupLocation={payload?.keyPickupLocation ?? null}
        contact={contact}
        nextGuest={payload?.nextGuest ?? null}
        departingGuest={payload?.departingGuest ?? null}
        readFirstItems={readFirstItems}
        restockNeeds={restockNeeds}
      />
    </div>
    </EvidenceContext.Provider>
  );
}

function BackLink() {
  return (
    <Link
      href="/v2/cleaner/jobs"
      className="inline-flex items-center gap-1.5 text-[0.8125rem] text-[hsl(var(--e-muted-foreground))] hover:text-[hsl(var(--e-foreground))]"
    >
      <ArrowLeft className="h-3.5 w-3.5" /> All jobs
    </Link>
  );
}

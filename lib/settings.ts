import { JobType, Role } from "@prisma/client";
import { DEFAULT_FORM_VALIDATION_SETTINGS, sanitizeFormValidationSettings, type FormValidationSettings } from "@/lib/forms/validation-enforcement";
import { db } from "@/lib/db";
import { canUseNodePrisma } from "@/lib/database-runtime";
import { EDITABLE_RULE_SPECS, SETTING_RULE_KEYS, readSettingPath } from "@/lib/scheduling-rules/values";
import {
  getDefaultEmailTemplates,
  sanitizeEmailTemplates,
  type AppEmailTemplates,
} from "@/lib/email-templates";
import {
  getDefaultNotificationTemplates,
  sanitizeNotificationTemplates,
  type AppNotificationTemplates,
} from "@/lib/notification-templates";
import {
  DEFAULT_EMAIL_AUTOMATION,
  sanitizeEmailAutomation,
  type EmailAutomationSettings,
} from "@/lib/notifications/email-kinds";
import {
  DEFAULT_NOTIFICATION_AUDIENCE_CONTROLS,
  sanitizeNotificationAudienceControls,
  type NotificationAudienceControls,
} from "@/lib/notifications/audience-controls";
import {
  DEFAULT_WEBSITE_CONTENT,
  sanitizeWebsiteContent,
  type WebsiteContent,
} from "@/lib/public-site/content";
import {
  DEFAULT_PUBLIC_WIDGETS,
  type PublicWidgetFlags,
} from "@/lib/public-site/widgets-types";
import {
  DEFAULT_PRICING_VARIABLES,
  sanitizePricingVariables,
  type PricingVariable,
} from "@/lib/pricing/variables";

export { DEFAULT_PUBLIC_WIDGETS, type PublicWidgetFlags };
export { type PricingVariable };

export type SmsProvider = "none" | "twilio" | "cellcast";

export interface ProfileEditPolicy {
  canEditName: boolean;
  canEditPhone: boolean;
  canEditEmail: boolean;
}

export interface ClientPortalVisibility {
  showProperties: boolean;
  showJobs: boolean;
  showBooking: boolean;
  showCalendar: boolean;
  showReports: boolean;
  showInventory: boolean;
  showShopping: boolean;
  showStockRuns: boolean;
  showFinanceDetails: boolean;
  showOngoingJobs: boolean;
  showCases: boolean;
  showExtraPayRequests: boolean;
  showCleanerNames: boolean;
  showLaundryUpdates: boolean;
  showLaundryImages: boolean;
  showLaundryCosts: boolean;
  showChecklistPreview: boolean;
  showClientTaskRequests: boolean;
  /** Live mid-clean checklist progress on the client job page. Ships OFF. */
  showLiveProgress: boolean;
  showQuoteRequests: boolean;
  showApprovals: boolean;
  showReportDownloads: boolean;
  allowInventoryThresholdEdits: boolean;
  allowStockRuns: boolean;
  allowCaseReplies: boolean;
}

/**
 * How a cleaner records stock inside the job form.
 *
 * CLASSIC records USAGE as form answers and deducts on submit — one write, at
 * the end, reversible by editing the form before it goes.
 * SCAN adjusts the shelf immediately, one barcode at a time.
 *
 * Both are kept because they suit different properties: a site with printed
 * labels is far faster to scan, while one without them would leave a cleaner
 * with nothing to point a camera at.
 */
export type StockUpdateMode = "CLASSIC" | "SCAN";

export interface CleanerPortalVisibility {
  showJobs: boolean;
  showCalendar: boolean;
  showShopping: boolean;
  showStockRuns: boolean;
  showInvoices: boolean;
  showPayRequests: boolean;
  showLostFound: boolean;
  /** Which stock control the job form shows. Defaults to CLASSIC so nothing
   *  changes for a business that has not printed any labels yet. */
  stockUpdateMode: StockUpdateMode;
}

export interface LaundryPortalVisibility {
  showCalendar: boolean;
  showInvoices: boolean;
  showHistoryTab: boolean;
  showCostTracking: boolean;
  showPickupPhoto: boolean;
  showSkipReasons: boolean;
  requireDropoffPhoto: boolean;
  requireEarlyDropoffReason: boolean;
}

export type NotificationCategory =
  | "account"
  | "jobs"
  | "laundry"
  | "cases"
  | "reports"
  | "quotes"
  | "shopping"
  | "billing"
  | "approvals"
  | "ical";

export interface NotificationChannelPreference {
  web: boolean;
  email: boolean;
  sms: boolean;
}

export type NotificationPreferenceMap = Record<NotificationCategory, NotificationChannelPreference>;

export interface NotificationDefaultsSettings {
  categories: NotificationPreferenceMap;
}

export interface ScheduledNotificationSettings {
  reminder24hEnabled: boolean;
  reminder2hEnabled: boolean;
  tomorrowPrepEnabled: boolean;
  tomorrowPrepTime: string;
  stockAlertsEnabled: boolean;
  stockAlertsTime: string;
  adminAttentionSummaryEnabled: boolean;
  adminAttentionSummaryTime: string;
  autoApproveLaundrySyncDrafts: boolean;
  laundrySyncNotificationHorizonDays: number;
}

export interface AutoClockOutSettings {
  enabled: boolean;
  /**
   * When true, the legacy behaviour applies: a running timer is cut off at
   * the job's estimated duration. Default false — the timer keeps running
   * past the estimate; only due-time + grace / midnight / max-length apply.
   */
  stopAtEstimatedDuration: boolean;
  graceMinutes: number;
  fallbackAtMidnight: boolean;
  maxJobLengthHours: number;
  /**
   * Auto clock-out when GPS confirms the cleaner left the job site (sustained
   * outside-geofence run — see lib/gps/departure.ts). Default true.
   */
  geofenceExit: boolean;
  /**
   * Owner request 2026-12-23: stop a clock on a job with assigned hours only
   * at this multiple of them (e.g. 4 = four times the assigned hours), not at
   * the due or end time, midnight or the maximum job length. 0 = off: the
   * rules above apply as before. Jobs with no assigned hours are unaffected.
   */
  assignedHoursMultiple: number;
}

export interface LaundryOperationsSettings {
  pickupCutoffTime: string;
  defaultPickupTime: string;
  defaultDropoffTime: string;
  maxOutdoorDays: number;
  fastReturnWhenNoNextClean: boolean;
  fastReturnDaysWhenNoNextClean: number;
}

export interface SlaSettings {
  enabled: boolean;
  warnHoursBeforeDue: number;
  overdueEscalationMinutes: number;
  createIssueOnOverdue: boolean;
  notifyAdminOnOverdue: boolean;
}

export type CaseSeverityLevel = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";

/**
 * Controls how aggressively the platform opens *formal* cases for automated
 * breach detection (overdue jobs, SLA misses, QA fails). The goal is to avoid
 * flooding the case queue with minor breaches: small breaches surface only as
 * soft "immediate attention" items, while anything past the configured
 * thresholds becomes a real, deduped, self-healing case.
 */
export interface CaseAutomationSettings {
  /**
   * Minimum severity an automated breach must reach before a formal case is
   * opened. Below this, the breach is a soft attention item only.
   */
  autoOpenMinSeverity: CaseSeverityLevel;
  /**
   * Extra grace (in minutes) added on top of the SLA escalation window before
   * an overdue job is allowed to open a case. Lets minor overruns clear on
   * their own without paperwork.
   */
  overdueGraceMinutes: number;
  /** Never open a second open case for the same job + type. */
  dedupeByJobAndType: boolean;
  /**
   * When the underlying condition clears (job completed, QA passes on
   * re-review), auto-resolve the matching auto-created case with a transition
   * note instead of leaving it stale.
   */
  autoResolveOnClear: boolean;
}

export interface RecurringJobSettings {
  enabled: boolean;
  lookaheadDays: number;
}

export interface AutoAssignSettings {
  enabled: boolean;
  maxDailyJobsPerCleaner: number;
  weightSuburbHistory: number;
  weightQaScore: number;
  weightCurrentLoad: number;
}

export interface RouteOptimizationSettings {
  enabled: boolean;
  groupBySuburb: boolean;
  maxStopsPerRun: number;
}

export interface QaAutomationSettings {
  failureThreshold: number;
  autoCreateReworkJob: boolean;
  reworkDelayHours: number;
  createIssueTicket: boolean;
  /**
   * Assign-only inspecting: an inspector sees ONLY the inspections they were
   * given or picked up, never the open pool of unassigned jobs.
   *
   * Previously this was hardcoded to `role === QA_INSPECTOR`, so an inspector
   * provisioned as OPS_MANAGER legitimately saw the entire business's job
   * board — which reads, correctly, as "it shows all the jobs even though I
   * assign". Defaults ON: the safe direction is to show less, and an admin who
   * wants an open pool can say so explicitly.
   */
  assignedOnly: boolean;
  /**
   * Auto-score a submitted job that never got a real QA inspection, once its
   * submission is `autoScoreAfterHours` old. The score is the same suggestion
   * the admin's quick-score queue shows, filed as an AUTO review — a real
   * inspection (kind "QA") always outranks it and is never overwritten.
   */
  autoScoreEnabled: boolean;
  /** Hours after submission before the auto score applies (1-720). */
  autoScoreAfterHours: number;
}

/**
 * Global defaults for what a QA inspection pays. Per-assignment overrides live
 * on QaAssignment (payMode/payAmount/payHourlyRate/payHoursAllocated) and an
 * inspector-level default rate lives on User.hourlyRate; the resolution order is
 * assignment → inspector → these settings. See lib/finance/qa-pay.ts.
 */
export interface QaPaySettings {
  /** FIXED (flat per inspection) | HOURLY (rate × hours) | NONE (unpaid). */
  defaultMode: "FIXED" | "HOURLY" | "NONE";
  /** FIXED-mode default. 0 = "not configured" (surfaces as rate-missing). */
  defaultFixedAmount: number;
  /** HOURLY-mode fallback rate when neither the assignment nor the inspector has one. */
  defaultHourlyRate: number;
  /** HOURLY-mode fallback hours when neither an allocation nor an on-site timer exists. */
  defaultHoursPerInspection: number;
  /**
   * Paid once per DAY an inspector worked, not per inspection — four properties
   * on a Tuesday is one journey. 0 = not offered.
   */
  transportAllowancePerDay: number;
}

export interface AccountabilityScoringSettings {
  minorDeduction: number;
  /** Major (inspections on the earlier Major / Critical scale; lib/qa/verdict-scale.ts). */
  majorDeduction: number;
  /** Critical (earlier scale). */
  criticalDeduction: number;
  /**
   * Fail (current scale, from 2026-11-13). When never saved it reads the
   * configured Major deduction, so the change itself moves no score.
   */
  failDeduction: number;
  /**
   * Fail with the inspector's "Serious" tick. When never saved it reads the
   * configured Critical deduction: Serious keeps what Critical did.
   */
  seriousFailDeduction: number;
  missingMandatoryEvidenceDeduction: number;
  falseConfirmationExtraDeduction: number;
  floor: number;
  excellentMin: number;
  passMin: number;
  needsImprovementMin: number;
  /** Critical (earlier scale) or a serious Fail sends the review to management. */
  criticalTriggersManagementReview: boolean;
}

export interface AccountabilityBonusSettings {
  streakLength: number;
  streakAmount: number;
  extendedStreakLength: number;
  extendedStreakAmount: number;
  streakMinScore: number;
  monthlyFirstAmount: number;
  monthlySecondAmount: number;
  monthlyMinCleans: number;
  monthlyMinAvgScore: number;
}

export interface AccountabilityRectificationSettings {
  bands: { maxMinutes: number; amount: number }[];
  managerReviewOverMinutes: number;
  reworkDeductionsRequireApproval: boolean;
  /** Minutes an original-cleaner rework offer stays open before it expires. */
  reworkOfferTtlMinutes: number;
}

/**
 * One admin-defined item in the pre-submit "final check-up" acknowledgement
 * dialog (R7). `appliesTo` holds JobType values; empty/undefined = every job
 * type. `referenceImageKeys` are S3 keys uploaded via /api/uploads/direct
 * (folder "final-checkup") and resolved to signed URLs client-side.
 */
export interface FinalCheckupItem {
  id: string;
  title: string;
  detail?: string;
  referenceImageKeys: string[];
  appliesTo?: string[];
}

export interface FinalCheckupSettings {
  enabled: boolean;
  items: FinalCheckupItem[];
}

export interface AccountabilitySettings {
  scoring: AccountabilityScoringSettings;
  bonuses: AccountabilityBonusSettings;
  rectification: AccountabilityRectificationSettings;
  issueCategories: { key: string; label: string }[];
  patternSameCategoryCount: number;
  patternWindowDays: number;
  requireJobStartConfirmation: boolean;
  selfInspectionBlocksSubmit: boolean;
  /**
   * Hard-block submit on any UNTICKED required checkbox (default OFF).
   *
   * Generated checklist items are themselves `type: "checkbox", required: true`
   * (lib/checklists/compose.ts), so turning this on makes the ENTIRE cleaning
   * checklist blocking — every item must be ticked before a cleaner can submit.
   * With it off, an unticked required checkbox behaves like any other answered
   * `false` and does not block. The final self-inspection section is exempt
   * either way: it keeps its own gate + `selfInspectionBlocksSubmit` opt-out.
   */
  requiredChecklistTicksBlockSubmit: boolean;
}

export interface PricingSettings {
  gstEnabled: boolean;
  /** What a cleaner is paid per hour — the cost base for the margin floor. */
  cleanerHourlyCost: number;
  /** Standard customer-facing effective rate per hour the rate card is built on. */
  rackHourlyRate: number;
  /** Minimum gross margin (%) any quote must keep after discounts. Discounts are
   *  auto-clamped so the price never drops below this. */
  marginFloorPercent: number;
}

export type StampDateFormat = "DD/MM/YYYY" | "MM/DD/YYYY" | "YYYY-MM-DD" | "DD MMM YYYY";
export type StampTimeFormat = "HH:mm" | "hh:mm a";

export interface EvidenceStampSettings {
  /** Date line format burned into evidence photos. */
  dateFormat: StampDateFormat;
  /** Time line format (24h "HH:mm" or 12h "hh:mm a"). */
  timeFormat: StampTimeFormat;
  /** Show the weekday (e.g. "Sat") under the date. */
  showWeekday: boolean;
}

export type PropertyFormTemplateOverrides = Record<string, Partial<Record<JobType, string>>>;

export type PortalTheme = "dark" | "light" | "public";

export interface AppSettings {
  companyName: string;
  /** Office / dispatch phone number surfaced to cleaners on their jobs (and
   *  usable on documents). Empty string = not configured. */
  companyPhone: string;
  /** When true (default) cleaners see the client's name & phone on their jobs;
   *  when false the client contact is withheld from the cleaner portal. */
  cleanerClientContact: boolean;
  /**
   * Which look everyone lands in: "v1" = the classic app, "v2" = the Estate
   * redesign. Both remain fully routable — this only decides where the entry
   * points (login, `/`, a portal root) send people, so a deep link into either
   * version keeps working and nobody can be stranded. Defaults to "v2" (Estate)
   * since the 2026-08 cutover: v2 is the product every role is built for, and
   * v1 is legacy kept routable for deep links and for anyone who deliberately
   * switches back. An install that explicitly stored "v1" still gets v1.
   */
  defaultPortalVersion: "v1" | "v2";
  projectName: string;
  // Primary logo, for LIGHT backgrounds (white/ivory) — quotes, invoices,
  // checklists, reports, emails. Should be the coloured/dark artwork.
  logoUrl: string;
  // Logo for DARK backgrounds (a white/inverse variant) — used on any dark
  // surface. Falls back to logoUrl when empty.
  logoDarkBgUrl: string;
  // Legacy: an optional light-background logo override just for PDF reports /
  // cleaner invoices. Falls back to logoUrl when empty.
  reportLogoUrl: string;
  // Cleaners (user ids) allowed to use the "no photo taken" option on upload
  // fields — an admin-granted exemption for unavoidable circumstances only.
  noPhotoExemptCleanerIds: string[];
  accountsEmail: string;
  timezone: string;
  websiteContent: WebsiteContent;
  portalTheme: PortalTheme;
  smsProvider: SmsProvider;
  reminder24hHours: number;
  reminder2hHours: number;
  cleanerStartRequireDateMatch: boolean;
  cleanerStartRequireChecklistConfirm: boolean;
  strictClientAdminOnly: boolean;
  quoteDefaultValidityDays: number;
  quoteDefaultEmailSubject: string;
  laundryBagLocationOptions: string[];
  laundryDropoffLocationOptions: string[];
  selectAllAllowedCleanerIds: string[];
  // Cleaners allowed to clock out before completing the job form (finish later).
  clockOutWithoutFormAllowedCleanerIds: string[];
  // When false, the app's "recently typed" history dropdown on text inputs is
  // disabled everywhere (it's always off on login/signup regardless).
  inputHistorySuggestionsEnabled: boolean;
  cleanerJobHourlyRates: Record<string, Partial<Record<JobType, number>>>;
  profileEditPolicy: Record<Role, ProfileEditPolicy>;
  profileEditOverrides: Record<string, ProfileEditPolicy>;
  clientPortalVisibility: ClientPortalVisibility;
  cleanerPortalVisibility: CleanerPortalVisibility;
  laundryPortalVisibility: LaundryPortalVisibility;
  notificationDefaults: NotificationDefaultsSettings;
  scheduledNotifications: ScheduledNotificationSettings;
  emailAutomation: EmailAutomationSettings;
  /** Audience-level outbound controls (global + per-audience email/sms/push). */
  notificationAudienceControls: NotificationAudienceControls;
  autoClockOut: AutoClockOutSettings;
  laundryOperations: LaundryOperationsSettings;
  sla: SlaSettings;
  caseAutomation: CaseAutomationSettings;
  recurringJobs: RecurringJobSettings;
  autoAssign: AutoAssignSettings;
  routeOptimization: RouteOptimizationSettings;
  qaAutomation: QaAutomationSettings;
  /** What a QA inspection pays by default (per-assignment overrides win). */
  qaPay: QaPaySettings;
  accountability: AccountabilitySettings;
  /**
   * "Reject submissions that break these checks" (extended form rules).
   * Optional for older fixtures; read through sanitizeFormValidationSettings
   * (lib/forms/validation-enforcement.ts), default off.
   */
  formValidation?: FormValidationSettings;
  /** Pre-submit final check-up acknowledgement dialog for cleaners (R7). */
  finalCheckup: FinalCheckupSettings;
  pricing: PricingSettings;
  evidenceStamp: EvidenceStampSettings;
  propertyFormTemplateOverrides: PropertyFormTemplateOverrides;
  emailTemplates: AppEmailTemplates;
  notificationTemplates: AppNotificationTemplates;
  invoicing: InvoicingSettings;
  publicWidgets: PublicWidgetFlags;
  /** Admin-defined variables that adjust quote pricing (condition, zone,
   *  parking, stairs, pets, access, …). Applied via applyPricingVariables. */
  pricingVariables: PricingVariable[];
}

export interface InvoicingSettings {
  defaultPaymentTermsDays: number;
  bankName: string;
  bankBsb: string;
  bankAccountNumber: string;
  bankAccountName: string;
  paymentNote: string;
  abn: string;
  companyAddress: string;
  /**
   * Owner default pending confirmation (2026-11-18): an approved pay request
   * linked to a job, of category SERVICE, is billed to the job's client by
   * default (the approval dialog states it and the office can switch it off
   * per request). Never applies to parking, reimbursements or unlinked
   * requests, and never to requests approved before this setting existed.
   */
  payRequestsBillClientByDefault: boolean;
}

function sanitizePublicWidgets(
  input: unknown,
  fallback: PublicWidgetFlags
): PublicWidgetFlags {
  if (!input || typeof input !== "object") return fallback;
  const row = input as Record<string, unknown>;
  return {
    instantQuoteEstimator:
      typeof row.instantQuoteEstimator === "boolean"
        ? row.instantQuoteEstimator
        : fallback.instantQuoteEstimator,
    availabilityChecker:
      typeof row.availabilityChecker === "boolean"
        ? row.availabilityChecker
        : fallback.availabilityChecker,
    liveChat:
      typeof row.liveChat === "boolean" ? row.liveChat : fallback.liveChat,
    newsletterSignup:
      typeof row.newsletterSignup === "boolean"
        ? row.newsletterSignup
        : fallback.newsletterSignup,
    testimonialCarousel:
      typeof row.testimonialCarousel === "boolean"
        ? row.testimonialCarousel
        : fallback.testimonialCarousel,
    serviceCalculator:
      typeof row.serviceCalculator === "boolean"
        ? row.serviceCalculator
        : fallback.serviceCalculator,
  };
}

export const NOTIFICATION_CATEGORIES: NotificationCategory[] = [
  "account",
  "jobs",
  "laundry",
  "cases",
  "reports",
  "quotes",
  "shopping",
  "billing",
  "approvals",
  "ical",
];

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferenceMap = {
  account: { web: true, email: true, sms: false },
  jobs: { web: true, email: true, sms: false },
  laundry: { web: true, email: true, sms: false },
  cases: { web: true, email: true, sms: false },
  reports: { web: true, email: true, sms: false },
  quotes: { web: true, email: true, sms: false },
  shopping: { web: true, email: true, sms: false },
  billing: { web: true, email: true, sms: false },
  approvals: { web: true, email: true, sms: false },
  ical: { web: true, email: true, sms: false },
};

/**
 * Human-friendly label + description for every notification category, used to
 * render the notification controls in an organised, self-explanatory way.
 */
export const NOTIFICATION_CATEGORY_META: Record<
  NotificationCategory,
  { label: string; description: string }
> = {
  account: { label: "Account & access", description: "New profiles, invitations, password/2FA and login changes." },
  jobs: { label: "Jobs & scheduling", description: "Job offers, assignments, reminders, reschedules and completions." },
  laundry: { label: "Laundry", description: "Laundry ready for pickup, skips and status updates." },
  cases: { label: "Cases & issues", description: "Damage reports, complaints and case updates." },
  reports: { label: "Reports", description: "Job reports generated and shared." },
  quotes: { label: "Quotes & leads", description: "New quotes, lead activity and quote responses." },
  shopping: { label: "Inventory & shopping", description: "Stock alerts, shopping runs and restock approvals." },
  billing: { label: "Billing & payroll", description: "Invoices, payouts and pay adjustments." },
  approvals: { label: "Approvals", description: "Items waiting on your approval (tasks, pay, time, rework)." },
  ical: { label: "iCal / calendar sync", description: "Automatic iCal sync alerts when bookings create or change jobs." },
};

/**
 * Seeded accountability issue taxonomy — {key, label} pairs. Admins may extend
 * these; keys are deduped and always fall back to this set.
 *
 * ADD, NEVER RENAME OR REMOVE. `QaIssue.category` stores the raw key, and
 * `sanitizeAccountabilityAssessment` silently coerces an unrecognised key to
 * "other" (lib/accountability/scoring.ts) — so retiring a key doesn't just
 * relabel history, it quietly destroys the categorisation of every future
 * verdict that used it. The original fourteen keys are therefore preserved
 * verbatim below.
 *
 * Expanded 2026-08 to cover what real turnover checklists actually ask for —
 * reset-to-reference-image standards, appliance interiors, per-surface detail
 * and the human failure modes behind them — so an inspector can name what went
 * wrong instead of reaching for "other".
 */
export const DEFAULT_ACCOUNTABILITY_ISSUE_CATEGORIES: { key: string; label: string }[] = [
  // ── Original set (keys frozen) ──────────────────────────────────────────
  { key: "dusting", label: "Dusting" },
  { key: "laundry_bag", label: "Laundry bag" },
  { key: "laundry_linen", label: "Laundry / linen" },
  { key: "restock", label: "Restock" },
  { key: "kitchen_reset", label: "Kitchen reset" },
  { key: "bathroom_detail", label: "Bathroom detail" },
  { key: "bed_setup", label: "Bed setup" },
  { key: "furniture_reset", label: "Furniture reset" },
  { key: "balcony_setup", label: "Balcony setup" },
  { key: "rubbish", label: "Rubbish" },
  { key: "damage_missed", label: "Damage missed" },
  { key: "evidence_quality", label: "Evidence quality" },
  { key: "coffee_machine", label: "Coffee machine" },

  // ── Presentation & staging ─────────────────────────────────────────────
  { key: "reset_reference", label: "Not reset to reference images" },
  { key: "staging_presentation", label: "Staging & welcome presentation" },
  { key: "sofa_bed_linen", label: "Sofa bed & spare linen" },

  // ── Appliance interiors (the places a rushed clean skips) ──────────────
  { key: "oven_interior", label: "Oven interior, racks & door glass" },
  { key: "microwave_interior", label: "Microwave inside & out" },
  { key: "fridge_freezer", label: "Fridge / freezer — leftovers & wipe-down" },
  { key: "dishwasher", label: "Dishwasher — run, empty, put away" },
  { key: "kettle_toaster", label: "Kettle & toaster (emptied, crumbs)" },
  { key: "rangehood_stovetop", label: "Stovetop & rangehood" },
  { key: "appliance_fault", label: "Appliance fault not reported" },

  // ── Surfaces & detail ──────────────────────────────────────────────────
  { key: "benchtops_splashback", label: "Benchtops & splashback" },
  { key: "cupboards_drawers", label: "Cupboards & drawers (inside and out)" },
  { key: "sink_tapware", label: "Sink & tapware polish" },
  { key: "glass_mirrors", label: "Glass, mirrors & windows" },
  { key: "shower_screen_grout", label: "Shower screen, tiles & grout" },
  { key: "toilet_sanitising", label: "Toilet cleaning & sanitising" },
  { key: "high_touch_points", label: "High-touch points (switches, handles)" },
  { key: "skirting_edges", label: "Skirting boards, edges & corners" },
  { key: "under_furniture", label: "Under beds & behind furniture" },
  { key: "wardrobe_hangers", label: "Wardrobe, hangers & drawers" },

  // ── Floors, air & waste ────────────────────────────────────────────────
  { key: "floors_vacuum", label: "Vacuuming missed" },
  { key: "floors_mop", label: "Mopping missed or streaked" },
  { key: "vacuum_not_emptied", label: "Vacuum cleaner not emptied" },
  { key: "odour", label: "Odour / air freshness" },
  { key: "bin_liners", label: "Bins & liners" },

  // ── Handover, access & safety ──────────────────────────────────────────
  { key: "guest_belongings", label: "Belongings left behind" },
  { key: "keys_lockbox", label: "Keys, lockbox & access" },
  { key: "windows_doors_secured", label: "Windows & doors not secured" },
  { key: "safety_hazard", label: "Safety hazard" },
  { key: "consumables_par", label: "Consumables below par level" },

  // ── Process & conduct ──────────────────────────────────────────────────
  { key: "timing_attendance", label: "Timing / attendance" },
  { key: "checklist_accuracy", label: "Checklist marked complete inaccurately" },
  { key: "laundry_handling", label: "Laundry handling & bag location" },
  { key: "communication", label: "Communication / not reporting an issue" },

  { key: "other", label: "Other" },
];

/**
 * QA pay defaults. HOURLY at the same $32/hr cost base the pricing rate card
 * uses (settings.pricing.cleanerHourlyCost), 1 hour per inspection — a sane
 * starting point the owner can retune from /admin/settings without a deploy.
 */
export const DEFAULT_QA_PAY_SETTINGS: QaPaySettings = {
  defaultMode: "HOURLY",
  defaultFixedAmount: 0,
  defaultHourlyRate: 32,
  defaultHoursPerInspection: 1,
  // Zero by default: an allowance nobody configured must not start appearing on
  // invoices the day this ships.
  transportAllowancePerDay: 0,
};

export const DEFAULT_ACCOUNTABILITY_SETTINGS: AccountabilitySettings = {
  scoring: {
    minorDeduction: 3,
    majorDeduction: 10,
    criticalDeduction: 25,
    // Fail starts at today's Major (10) and a serious Fail at Critical (25).
    failDeduction: 10,
    seriousFailDeduction: 25,
    missingMandatoryEvidenceDeduction: 5,
    falseConfirmationExtraDeduction: 10,
    floor: 0,
    excellentMin: 97,
    passMin: 93,
    needsImprovementMin: 85,
    criticalTriggersManagementReview: true,
  },
  bonuses: {
    streakLength: 5,
    streakAmount: 20,
    extendedStreakLength: 10,
    extendedStreakAmount: 40,
    streakMinScore: 97,
    monthlyFirstAmount: 75,
    monthlySecondAmount: 40,
    monthlyMinCleans: 10,
    monthlyMinAvgScore: 95,
  },
  rectification: {
    bands: [
      { maxMinutes: 10, amount: 5 },
      { maxMinutes: 20, amount: 10 },
      { maxMinutes: 30, amount: 15 },
    ],
    managerReviewOverMinutes: 30,
    reworkDeductionsRequireApproval: true,
    reworkOfferTtlMinutes: 30,
  },
  issueCategories: DEFAULT_ACCOUNTABILITY_ISSUE_CATEGORIES,
  patternSameCategoryCount: 3,
  patternWindowDays: 30,
  requireJobStartConfirmation: true,
  selfInspectionBlocksSubmit: true,
  // OFF by default: switching it on makes every generated checklist tick
  // mandatory, which is a deliberate owner decision, not a silent upgrade.
  requiredChecklistTicksBlockSubmit: false,
};

export const DEFAULT_SETTINGS: AppSettings = {
  companyName: "sNeek Property Services",
  companyPhone: "",
  cleanerClientContact: true,
  defaultPortalVersion: "v2",
  projectName: "sneek-ops-dashboard",
  logoUrl: "",
  logoDarkBgUrl: "",
  reportLogoUrl: "",
  noPhotoExemptCleanerIds: [],
  accountsEmail: "accounts@sneekproservices.com.au",
  timezone: "Australia/Sydney",
  websiteContent: DEFAULT_WEBSITE_CONTENT,
  portalTheme: "light",
  smsProvider: "twilio",
  reminder24hHours: 24,
  reminder2hHours: 2,
  cleanerStartRequireDateMatch: true,
  cleanerStartRequireChecklistConfirm: true,
  strictClientAdminOnly: true,
  quoteDefaultValidityDays: 14,
  quoteDefaultEmailSubject: "Your sNeek Property Services Quote",
  laundryBagLocationOptions: [
    "Laundry room shelf",
    "Laundry bin",
    "Near front door",
    "Inside linen cupboard",
    "Building concierge",
    "Garage storage",
  ],
  laundryDropoffLocationOptions: [
    "Front door",
    "Laundry bin",
    "Laundry room shelf",
    "Linen cupboard",
    "Concierge desk",
    "Garage storage",
  ],
  selectAllAllowedCleanerIds: [],
  clockOutWithoutFormAllowedCleanerIds: [],
  inputHistorySuggestionsEnabled: true,
  cleanerJobHourlyRates: {},
  profileEditPolicy: {
    [Role.ADMIN]: { canEditName: true, canEditPhone: true, canEditEmail: true },
    [Role.OPS_MANAGER]: { canEditName: true, canEditPhone: true, canEditEmail: true },
    [Role.QA_INSPECTOR]: { canEditName: true, canEditPhone: true, canEditEmail: true },
    [Role.CLEANER]: { canEditName: true, canEditPhone: true, canEditEmail: true },
    [Role.CLIENT]: { canEditName: true, canEditPhone: true, canEditEmail: true },
    [Role.LAUNDRY]: { canEditName: true, canEditPhone: true, canEditEmail: true },
    [Role.MAINTENANCE]: { canEditName: true, canEditPhone: true, canEditEmail: true },
    // A VA edits their own name and phone, but not their email: the login is
    // issued by the client who engaged them, and letting a VA move it would let
    // a departing assistant keep the account.
    [Role.VA]: { canEditName: true, canEditPhone: true, canEditEmail: false },
  },
  profileEditOverrides: {},
  clientPortalVisibility: {
    showProperties: true,
    showJobs: true,
    showBooking: true,
    showCalendar: true,
    showReports: true,
    showInventory: true,
    showShopping: true,
    showStockRuns: true,
    showFinanceDetails: false,
    showOngoingJobs: true,
    showCases: false,
    showExtraPayRequests: false,
    showCleanerNames: false,
    showLaundryUpdates: true,
    showLaundryImages: true,
    showLaundryCosts: true,
    showChecklistPreview: true,
    showClientTaskRequests: true,
    showLiveProgress: false,
    showQuoteRequests: true,
    showApprovals: true,
    showReportDownloads: true,
    allowInventoryThresholdEdits: false,
    allowStockRuns: true,
    allowCaseReplies: true,
  },
  cleanerPortalVisibility: {
    showJobs: true,
    showCalendar: true,
    showShopping: true,
    showStockRuns: true,
    showInvoices: true,
    showPayRequests: true,
    showLostFound: true,
    stockUpdateMode: "CLASSIC",
  },
  laundryPortalVisibility: {
    showCalendar: true,
    showInvoices: true,
    showHistoryTab: true,
    showCostTracking: true,
    showPickupPhoto: true,
    showSkipReasons: true,
    requireDropoffPhoto: true,
    requireEarlyDropoffReason: true,
  },
  notificationDefaults: {
    categories: DEFAULT_NOTIFICATION_PREFERENCES,
  },
  emailAutomation: DEFAULT_EMAIL_AUTOMATION,
  notificationAudienceControls: DEFAULT_NOTIFICATION_AUDIENCE_CONTROLS,
  scheduledNotifications: {
    reminder24hEnabled: true,
    reminder2hEnabled: true,
    tomorrowPrepEnabled: true,
    tomorrowPrepTime: "17:00",
    stockAlertsEnabled: true,
    stockAlertsTime: "07:00",
    adminAttentionSummaryEnabled: true,
    adminAttentionSummaryTime: "08:00",
    autoApproveLaundrySyncDrafts: false,
    laundrySyncNotificationHorizonDays: 30,
  },
  autoClockOut: {
    enabled: true,
    stopAtEstimatedDuration: false,
    graceMinutes: 30,
    fallbackAtMidnight: true,
    maxJobLengthHours: 8,
    geofenceExit: true,
    assignedHoursMultiple: 0,
  },
  laundryOperations: {
    pickupCutoffTime: "10:00",
    defaultPickupTime: "09:00",
    defaultDropoffTime: "16:00",
    maxOutdoorDays: 3,
    fastReturnWhenNoNextClean: true,
    fastReturnDaysWhenNoNextClean: 1,
  },
  sla: {
    enabled: true,
    warnHoursBeforeDue: 2,
    overdueEscalationMinutes: 30,
    createIssueOnOverdue: true,
    notifyAdminOnOverdue: true,
  },
  caseAutomation: {
    // Only open a formal case once a breach is HIGH or above — minor overdue
    // jobs stay as soft attention items, not paperwork.
    autoOpenMinSeverity: "HIGH",
    // Add an hour of grace on top of the SLA escalation window before a case
    // is opened, so small overruns clear on their own.
    overdueGraceMinutes: 60,
    dedupeByJobAndType: true,
    autoResolveOnClear: true,
  },
  recurringJobs: {
    enabled: true,
    lookaheadDays: 14,
  },
  autoAssign: {
    enabled: true,
    maxDailyJobsPerCleaner: 4,
    weightSuburbHistory: 40,
    weightQaScore: 35,
    weightCurrentLoad: 25,
  },
  routeOptimization: {
    enabled: true,
    groupBySuburb: true,
    maxStopsPerRun: 12,
  },
  qaAutomation: {
    failureThreshold: 80,
    autoCreateReworkJob: true,
    reworkDelayHours: 24,
    createIssueTicket: true,
    assignedOnly: true,
    autoScoreEnabled: true,
    autoScoreAfterHours: 24,
  },
  qaPay: DEFAULT_QA_PAY_SETTINGS,
  accountability: DEFAULT_ACCOUNTABILITY_SETTINGS,
  formValidation: DEFAULT_FORM_VALIDATION_SETTINGS,
  finalCheckup: { enabled: false, items: [] },
  pricing: {
    gstEnabled: true,
    cleanerHourlyCost: 32,
    rackHourlyRate: 58,
    marginFloorPercent: 40,
  },
  evidenceStamp: {
    dateFormat: "DD/MM/YYYY",
    timeFormat: "HH:mm",
    showWeekday: true,
  },
  propertyFormTemplateOverrides: {},
  emailTemplates: getDefaultEmailTemplates(),
  notificationTemplates: getDefaultNotificationTemplates(),
  invoicing: {
    defaultPaymentTermsDays: 14,
    bankName: "",
    bankBsb: "",
    bankAccountNumber: "",
    bankAccountName: "",
    paymentNote: "Please include the invoice number as payment reference.",
    abn: "",
    companyAddress: "",
    payRequestsBillClientByDefault: true,
  },
  publicWidgets: DEFAULT_PUBLIC_WIDGETS,
  pricingVariables: DEFAULT_PRICING_VARIABLES,
};

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function sanitizeHourlyRates(
  input: unknown,
  fallback: Record<string, Partial<Record<JobType, number>>>
) {
  if (!input || typeof input !== "object") return fallback;
  const parsed = input as Record<string, unknown>;
  const output: Record<string, Partial<Record<JobType, number>>> = {};
  const jobTypes = Object.values(JobType);

  for (const [cleanerId, rawRates] of Object.entries(parsed)) {
    if (!cleanerId || typeof rawRates !== "object" || !rawRates) continue;
    const row = rawRates as Record<string, unknown>;
    const sanitizedRow: Partial<Record<JobType, number>> = {};

    for (const jobType of jobTypes) {
      const rawValue = row[jobType];
      if (rawValue === undefined || rawValue === null || rawValue === "") continue;
      const numeric = Number(rawValue);
      if (!Number.isFinite(numeric)) continue;
      if (numeric < 0) continue;
      sanitizedRow[jobType] = clamp(numeric, 0, 1000);
    }

    if (Object.keys(sanitizedRow).length > 0) {
      output[cleanerId] = sanitizedRow;
    }
  }

  return output;
}

function sanitizeRolePolicy(input: unknown, fallback: Record<Role, ProfileEditPolicy>) {
  if (!input || typeof input !== "object") return fallback;
  const parsed = input as Record<string, unknown>;

  const out: Record<Role, ProfileEditPolicy> = { ...fallback };
  const roles = Object.values(Role);
  for (const role of roles) {
    const row = parsed[role] as Record<string, unknown> | undefined;
    if (!row || typeof row !== "object") continue;
    out[role] = {
      canEditName: typeof row.canEditName === "boolean" ? row.canEditName : fallback[role].canEditName,
      canEditPhone: typeof row.canEditPhone === "boolean" ? row.canEditPhone : fallback[role].canEditPhone,
      canEditEmail: typeof row.canEditEmail === "boolean" ? row.canEditEmail : fallback[role].canEditEmail,
    };
  }

  return out;
}

function sanitizeClientPortalVisibility(
  input: unknown,
  fallback: ClientPortalVisibility
): ClientPortalVisibility {
  if (!input || typeof input !== "object") return fallback;
  const row = input as Record<string, unknown>;
  return {
    showProperties: typeof row.showProperties === "boolean" ? row.showProperties : fallback.showProperties,
    showJobs: typeof row.showJobs === "boolean" ? row.showJobs : fallback.showJobs,
    showBooking: typeof row.showBooking === "boolean" ? row.showBooking : fallback.showBooking,
    showCalendar: typeof row.showCalendar === "boolean" ? row.showCalendar : fallback.showCalendar,
    showReports: typeof row.showReports === "boolean" ? row.showReports : fallback.showReports,
    showInventory: typeof row.showInventory === "boolean" ? row.showInventory : fallback.showInventory,
    showShopping: typeof row.showShopping === "boolean" ? row.showShopping : fallback.showShopping,
    showStockRuns: typeof row.showStockRuns === "boolean" ? row.showStockRuns : fallback.showStockRuns,
    showFinanceDetails:
      typeof row.showFinanceDetails === "boolean" ? row.showFinanceDetails : fallback.showFinanceDetails,
    showOngoingJobs: typeof row.showOngoingJobs === "boolean" ? row.showOngoingJobs : fallback.showOngoingJobs,
    showCases: typeof row.showCases === "boolean" ? row.showCases : fallback.showCases,
    showExtraPayRequests:
      typeof row.showExtraPayRequests === "boolean"
        ? row.showExtraPayRequests
        : fallback.showExtraPayRequests,
    showCleanerNames:
      typeof row.showCleanerNames === "boolean" ? row.showCleanerNames : fallback.showCleanerNames,
    showLaundryUpdates:
      typeof row.showLaundryUpdates === "boolean" ? row.showLaundryUpdates : fallback.showLaundryUpdates,
    showLaundryImages:
      typeof row.showLaundryImages === "boolean" ? row.showLaundryImages : fallback.showLaundryImages,
    showLaundryCosts:
      typeof row.showLaundryCosts === "boolean" ? row.showLaundryCosts : fallback.showLaundryCosts,
    showChecklistPreview:
      typeof row.showChecklistPreview === "boolean" ? row.showChecklistPreview : fallback.showChecklistPreview,
    showClientTaskRequests:
      typeof row.showClientTaskRequests === "boolean"
        ? row.showClientTaskRequests
        : fallback.showClientTaskRequests,
    showLiveProgress:
      typeof row.showLiveProgress === "boolean" ? row.showLiveProgress : fallback.showLiveProgress,
    showQuoteRequests:
      typeof row.showQuoteRequests === "boolean" ? row.showQuoteRequests : fallback.showQuoteRequests,
    showApprovals:
      typeof row.showApprovals === "boolean" ? row.showApprovals : fallback.showApprovals,
    showReportDownloads:
      typeof row.showReportDownloads === "boolean" ? row.showReportDownloads : fallback.showReportDownloads,
    allowInventoryThresholdEdits:
      typeof row.allowInventoryThresholdEdits === "boolean"
        ? row.allowInventoryThresholdEdits
        : fallback.allowInventoryThresholdEdits,
    allowStockRuns:
      typeof row.allowStockRuns === "boolean" ? row.allowStockRuns : fallback.allowStockRuns,
    allowCaseReplies:
      typeof row.allowCaseReplies === "boolean"
        ? row.allowCaseReplies
        : fallback.allowCaseReplies,
  };
}

function sanitizeCleanerPortalVisibility(
  input: unknown,
  fallback: CleanerPortalVisibility
): CleanerPortalVisibility {
  if (!input || typeof input !== "object") return fallback;
  const row = input as Record<string, unknown>;
  return {
    showJobs: typeof row.showJobs === "boolean" ? row.showJobs : fallback.showJobs,
    showCalendar: typeof row.showCalendar === "boolean" ? row.showCalendar : fallback.showCalendar,
    showShopping: typeof row.showShopping === "boolean" ? row.showShopping : fallback.showShopping,
    showStockRuns: typeof row.showStockRuns === "boolean" ? row.showStockRuns : fallback.showStockRuns,
    showInvoices: typeof row.showInvoices === "boolean" ? row.showInvoices : fallback.showInvoices,
    showPayRequests: typeof row.showPayRequests === "boolean" ? row.showPayRequests : fallback.showPayRequests,
    showLostFound: typeof row.showLostFound === "boolean" ? row.showLostFound : fallback.showLostFound,
    // Anything unrecognised falls back rather than defaulting to SCAN: a
    // corrupt settings row must not silently switch every property onto a
    // control that needs printed labels nobody has stuck up yet.
    stockUpdateMode:
      row.stockUpdateMode === "SCAN" || row.stockUpdateMode === "CLASSIC"
        ? row.stockUpdateMode
        : fallback.stockUpdateMode,
  };
}

function sanitizeLaundryPortalVisibility(
  input: unknown,
  fallback: LaundryPortalVisibility
): LaundryPortalVisibility {
  if (!input || typeof input !== "object") return fallback;
  const row = input as Record<string, unknown>;
  return {
    showCalendar: typeof row.showCalendar === "boolean" ? row.showCalendar : fallback.showCalendar,
    showInvoices: typeof row.showInvoices === "boolean" ? row.showInvoices : fallback.showInvoices,
    showHistoryTab: typeof row.showHistoryTab === "boolean" ? row.showHistoryTab : fallback.showHistoryTab,
    showCostTracking: typeof row.showCostTracking === "boolean" ? row.showCostTracking : fallback.showCostTracking,
    showPickupPhoto: typeof row.showPickupPhoto === "boolean" ? row.showPickupPhoto : fallback.showPickupPhoto,
    showSkipReasons: typeof row.showSkipReasons === "boolean" ? row.showSkipReasons : fallback.showSkipReasons,
    requireDropoffPhoto:
      typeof row.requireDropoffPhoto === "boolean" ? row.requireDropoffPhoto : fallback.requireDropoffPhoto,
    requireEarlyDropoffReason:
      typeof row.requireEarlyDropoffReason === "boolean"
        ? row.requireEarlyDropoffReason
        : fallback.requireEarlyDropoffReason,
  };
}

function sanitizeNotificationPreferences(
  input: unknown,
  fallback: NotificationPreferenceMap
): NotificationPreferenceMap {
  if (!input || typeof input !== "object") return fallback;
  const row = input as Record<string, unknown>;
  const next = { ...fallback };
  for (const category of NOTIFICATION_CATEGORIES) {
    const categoryRow = row[category];
    if (!categoryRow || typeof categoryRow !== "object" || Array.isArray(categoryRow)) continue;
    const prefRow = categoryRow as Record<string, unknown>;
    next[category] = {
      web: typeof prefRow.web === "boolean" ? prefRow.web : fallback[category].web,
      email: typeof prefRow.email === "boolean" ? prefRow.email : fallback[category].email,
      sms: typeof prefRow.sms === "boolean" ? prefRow.sms : fallback[category].sms,
    };
  }
  return next;
}

function sanitizeNotificationDefaults(
  input: unknown,
  fallback: NotificationDefaultsSettings
): NotificationDefaultsSettings {
  if (!input || typeof input !== "object" || Array.isArray(input)) return fallback;
  const row = input as Record<string, unknown>;
  return {
    categories: sanitizeNotificationPreferences(row.categories, fallback.categories),
  };
}

function sanitizeScheduledNotifications(
  input: unknown,
  fallback: ScheduledNotificationSettings
): ScheduledNotificationSettings {
  if (!input || typeof input !== "object" || Array.isArray(input)) return fallback;
  const row = input as Record<string, unknown>;
  const timePattern = /^\d{2}:\d{2}$/;
  return {
    reminder24hEnabled:
      typeof row.reminder24hEnabled === "boolean"
        ? row.reminder24hEnabled
        : fallback.reminder24hEnabled,
    reminder2hEnabled:
      typeof row.reminder2hEnabled === "boolean"
        ? row.reminder2hEnabled
        : fallback.reminder2hEnabled,
    tomorrowPrepEnabled:
      typeof row.tomorrowPrepEnabled === "boolean"
        ? row.tomorrowPrepEnabled
        : fallback.tomorrowPrepEnabled,
    tomorrowPrepTime:
      typeof row.tomorrowPrepTime === "string" && timePattern.test(row.tomorrowPrepTime)
        ? row.tomorrowPrepTime
        : fallback.tomorrowPrepTime,
    stockAlertsEnabled:
      typeof row.stockAlertsEnabled === "boolean"
        ? row.stockAlertsEnabled
        : fallback.stockAlertsEnabled,
    stockAlertsTime:
      typeof row.stockAlertsTime === "string" && timePattern.test(row.stockAlertsTime)
        ? row.stockAlertsTime
        : fallback.stockAlertsTime,
    adminAttentionSummaryEnabled:
      typeof row.adminAttentionSummaryEnabled === "boolean"
        ? row.adminAttentionSummaryEnabled
        : fallback.adminAttentionSummaryEnabled,
    adminAttentionSummaryTime:
      typeof row.adminAttentionSummaryTime === "string" && timePattern.test(row.adminAttentionSummaryTime)
        ? row.adminAttentionSummaryTime
        : fallback.adminAttentionSummaryTime,
    autoApproveLaundrySyncDrafts:
      typeof row.autoApproveLaundrySyncDrafts === "boolean"
        ? row.autoApproveLaundrySyncDrafts
        : fallback.autoApproveLaundrySyncDrafts,
    laundrySyncNotificationHorizonDays: clamp(
      Number(row.laundrySyncNotificationHorizonDays ?? fallback.laundrySyncNotificationHorizonDays),
      1,
      120
    ),
  };
}

function sanitizeAutoClockOut(
  input: unknown,
  fallback: AutoClockOutSettings
): AutoClockOutSettings {
  if (!input || typeof input !== "object" || Array.isArray(input)) return fallback;
  const row = input as Record<string, unknown>;
  return {
    enabled: typeof row.enabled === "boolean" ? row.enabled : fallback.enabled,
    stopAtEstimatedDuration:
      typeof row.stopAtEstimatedDuration === "boolean"
        ? row.stopAtEstimatedDuration
        : fallback.stopAtEstimatedDuration,
    graceMinutes: clamp(Number(row.graceMinutes ?? fallback.graceMinutes), 0, 240),
    fallbackAtMidnight:
      typeof row.fallbackAtMidnight === "boolean"
        ? row.fallbackAtMidnight
        : fallback.fallbackAtMidnight,
    maxJobLengthHours: clamp(
      Number(row.maxJobLengthHours ?? fallback.maxJobLengthHours),
      1,
      24
    ),
    geofenceExit:
      typeof row.geofenceExit === "boolean" ? row.geofenceExit : fallback.geofenceExit,
    assignedHoursMultiple: Math.round(
      clamp(Number(row.assignedHoursMultiple ?? fallback.assignedHoursMultiple ?? 0), 0, 10)
    ),
  };
}

function sanitizeLaundryOperations(
  input: unknown,
  fallback: LaundryOperationsSettings
): LaundryOperationsSettings {
  if (!input || typeof input !== "object") return fallback;
  const row = input as Record<string, unknown>;
  const timePattern = /^\d{2}:\d{2}$/;
  return {
    pickupCutoffTime:
      typeof row.pickupCutoffTime === "string" && timePattern.test(row.pickupCutoffTime)
        ? row.pickupCutoffTime
        : fallback.pickupCutoffTime,
    defaultPickupTime:
      typeof row.defaultPickupTime === "string" && timePattern.test(row.defaultPickupTime)
        ? row.defaultPickupTime
        : fallback.defaultPickupTime,
    defaultDropoffTime:
      typeof row.defaultDropoffTime === "string" && timePattern.test(row.defaultDropoffTime)
        ? row.defaultDropoffTime
        : fallback.defaultDropoffTime,
    maxOutdoorDays: clamp(Number(row.maxOutdoorDays ?? fallback.maxOutdoorDays), 1, 14),
    fastReturnWhenNoNextClean:
      typeof row.fastReturnWhenNoNextClean === "boolean"
        ? row.fastReturnWhenNoNextClean
        : fallback.fastReturnWhenNoNextClean,
    fastReturnDaysWhenNoNextClean: clamp(
      Number(row.fastReturnDaysWhenNoNextClean ?? fallback.fastReturnDaysWhenNoNextClean),
      1,
      7
    ),
  };
}

function sanitizeSlaSettings(input: unknown, fallback: SlaSettings): SlaSettings {
  if (!input || typeof input !== "object") return fallback;
  const row = input as Record<string, unknown>;
  return {
    enabled: typeof row.enabled === "boolean" ? row.enabled : fallback.enabled,
    warnHoursBeforeDue: clamp(Number(row.warnHoursBeforeDue ?? fallback.warnHoursBeforeDue), 1, 72),
    overdueEscalationMinutes: clamp(Number(row.overdueEscalationMinutes ?? fallback.overdueEscalationMinutes), 5, 1440),
    createIssueOnOverdue:
      typeof row.createIssueOnOverdue === "boolean"
        ? row.createIssueOnOverdue
        : fallback.createIssueOnOverdue,
    notifyAdminOnOverdue:
      typeof row.notifyAdminOnOverdue === "boolean"
        ? row.notifyAdminOnOverdue
        : fallback.notifyAdminOnOverdue,
  };
}

const CASE_SEVERITY_LEVELS: CaseSeverityLevel[] = ["LOW", "MEDIUM", "HIGH", "CRITICAL"];

function sanitizeCaseAutomationSettings(
  input: unknown,
  fallback: CaseAutomationSettings
): CaseAutomationSettings {
  if (!input || typeof input !== "object" || Array.isArray(input)) return fallback;
  const row = input as Record<string, unknown>;
  const rawSeverity = String(row.autoOpenMinSeverity ?? "").trim().toUpperCase();
  return {
    autoOpenMinSeverity: CASE_SEVERITY_LEVELS.includes(rawSeverity as CaseSeverityLevel)
      ? (rawSeverity as CaseSeverityLevel)
      : fallback.autoOpenMinSeverity,
    overdueGraceMinutes: clamp(
      Number(row.overdueGraceMinutes ?? fallback.overdueGraceMinutes),
      0,
      1440
    ),
    dedupeByJobAndType:
      typeof row.dedupeByJobAndType === "boolean"
        ? row.dedupeByJobAndType
        : fallback.dedupeByJobAndType,
    autoResolveOnClear:
      typeof row.autoResolveOnClear === "boolean"
        ? row.autoResolveOnClear
        : fallback.autoResolveOnClear,
  };
}

function sanitizeRecurringJobSettings(input: unknown, fallback: RecurringJobSettings): RecurringJobSettings {
  if (!input || typeof input !== "object") return fallback;
  const row = input as Record<string, unknown>;
  return {
    enabled: typeof row.enabled === "boolean" ? row.enabled : fallback.enabled,
    lookaheadDays: clamp(Number(row.lookaheadDays ?? fallback.lookaheadDays), 1, 60),
  };
}

function sanitizeAutoAssignSettings(input: unknown, fallback: AutoAssignSettings): AutoAssignSettings {
  if (!input || typeof input !== "object") return fallback;
  const row = input as Record<string, unknown>;
  return {
    enabled: typeof row.enabled === "boolean" ? row.enabled : fallback.enabled,
    maxDailyJobsPerCleaner: clamp(Number(row.maxDailyJobsPerCleaner ?? fallback.maxDailyJobsPerCleaner), 1, 20),
    weightSuburbHistory: clamp(Number(row.weightSuburbHistory ?? fallback.weightSuburbHistory), 0, 100),
    weightQaScore: clamp(Number(row.weightQaScore ?? fallback.weightQaScore), 0, 100),
    weightCurrentLoad: clamp(Number(row.weightCurrentLoad ?? fallback.weightCurrentLoad), 0, 100),
  };
}

function sanitizeRouteOptimizationSettings(
  input: unknown,
  fallback: RouteOptimizationSettings
): RouteOptimizationSettings {
  if (!input || typeof input !== "object") return fallback;
  const row = input as Record<string, unknown>;
  return {
    enabled: typeof row.enabled === "boolean" ? row.enabled : fallback.enabled,
    groupBySuburb:
      typeof row.groupBySuburb === "boolean" ? row.groupBySuburb : fallback.groupBySuburb,
    maxStopsPerRun: clamp(Number(row.maxStopsPerRun ?? fallback.maxStopsPerRun), 1, 30),
  };
}

function sanitizeQaAutomationSettings(
  input: unknown,
  fallback: QaAutomationSettings
): QaAutomationSettings {
  if (!input || typeof input !== "object") return fallback;
  const row = input as Record<string, unknown>;
  return {
    failureThreshold: clamp(Number(row.failureThreshold ?? fallback.failureThreshold), 0, 100),
    autoCreateReworkJob:
      typeof row.autoCreateReworkJob === "boolean"
        ? row.autoCreateReworkJob
        : fallback.autoCreateReworkJob,
    reworkDelayHours: clamp(Number(row.reworkDelayHours ?? fallback.reworkDelayHours), 1, 168),
    createIssueTicket:
      typeof row.createIssueTicket === "boolean"
        ? row.createIssueTicket
        : fallback.createIssueTicket,
    assignedOnly:
      typeof row.assignedOnly === "boolean" ? row.assignedOnly : fallback.assignedOnly,
    autoScoreEnabled:
      typeof row.autoScoreEnabled === "boolean" ? row.autoScoreEnabled : fallback.autoScoreEnabled,
    // Up to 30 days: some clients only dispute a clean a week later, so an
    // admin may legitimately want a long grace period before automation closes
    // the job out.
    autoScoreAfterHours: clamp(
      Number(row.autoScoreAfterHours ?? fallback.autoScoreAfterHours),
      1,
      720
    ),
  };
}

export function sanitizeQaPaySettings(
  input: unknown,
  fallback: QaPaySettings
): QaPaySettings {
  if (!input || typeof input !== "object" || Array.isArray(input)) return fallback;
  const row = input as Record<string, unknown>;
  const mode =
    row.defaultMode === "FIXED" || row.defaultMode === "HOURLY" || row.defaultMode === "NONE"
      ? row.defaultMode
      : fallback.defaultMode;
  // Money/hours are clamped to a sane, non-negative band. A non-numeric value
  // falls back rather than becoming NaN — a NaN rate would silently pay $0.
  const num = (value: unknown, fb: number, max: number) => {
    const n = Number(value);
    return Number.isFinite(n) ? clamp(n, 0, max) : fb;
  };
  return {
    defaultMode: mode,
    defaultFixedAmount: num(row.defaultFixedAmount, fallback.defaultFixedAmount, 10000),
    defaultHourlyRate: num(row.defaultHourlyRate, fallback.defaultHourlyRate, 1000),
    defaultHoursPerInspection: num(
      row.defaultHoursPerInspection,
      fallback.defaultHoursPerInspection,
      24
    ),
    transportAllowancePerDay: num(
      row.transportAllowancePerDay,
      fallback.transportAllowancePerDay,
      1000
    ),
  };
}

export function sanitizeAccountabilitySettings(
  input: unknown,
  fallback: AccountabilitySettings
): AccountabilitySettings {
  if (!input || typeof input !== "object" || Array.isArray(input)) return fallback;
  const row = input as Record<string, unknown>;

  // Clamp any finite number to >= 0, otherwise fall back.
  const nonNeg = (value: unknown, fb: number) => {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? Math.max(0, numeric) : fb;
  };

  const scoringRow =
    row.scoring && typeof row.scoring === "object" && !Array.isArray(row.scoring)
      ? (row.scoring as Record<string, unknown>)
      : {};
  const majorDeduction = nonNeg(scoringRow.majorDeduction, fallback.scoring.majorDeduction);
  const criticalDeduction = nonNeg(scoringRow.criticalDeduction, fallback.scoring.criticalDeduction);
  const scoring: AccountabilityScoringSettings = {
    minorDeduction: nonNeg(scoringRow.minorDeduction, fallback.scoring.minorDeduction),
    majorDeduction,
    criticalDeduction,
    // Never saved: the Fail values follow the organisation's own Major and
    // Critical deductions, not the shipped defaults.
    failDeduction: nonNeg(scoringRow.failDeduction, majorDeduction),
    seriousFailDeduction: nonNeg(scoringRow.seriousFailDeduction, criticalDeduction),
    missingMandatoryEvidenceDeduction: nonNeg(
      scoringRow.missingMandatoryEvidenceDeduction,
      fallback.scoring.missingMandatoryEvidenceDeduction
    ),
    falseConfirmationExtraDeduction: nonNeg(
      scoringRow.falseConfirmationExtraDeduction,
      fallback.scoring.falseConfirmationExtraDeduction
    ),
    floor: nonNeg(scoringRow.floor, fallback.scoring.floor),
    excellentMin: nonNeg(scoringRow.excellentMin, fallback.scoring.excellentMin),
    passMin: nonNeg(scoringRow.passMin, fallback.scoring.passMin),
    needsImprovementMin: nonNeg(scoringRow.needsImprovementMin, fallback.scoring.needsImprovementMin),
    criticalTriggersManagementReview:
      typeof scoringRow.criticalTriggersManagementReview === "boolean"
        ? scoringRow.criticalTriggersManagementReview
        : fallback.scoring.criticalTriggersManagementReview,
  };

  const bonusRow =
    row.bonuses && typeof row.bonuses === "object" && !Array.isArray(row.bonuses)
      ? (row.bonuses as Record<string, unknown>)
      : {};
  const bonuses: AccountabilityBonusSettings = {
    streakLength: nonNeg(bonusRow.streakLength, fallback.bonuses.streakLength),
    streakAmount: nonNeg(bonusRow.streakAmount, fallback.bonuses.streakAmount),
    extendedStreakLength: nonNeg(bonusRow.extendedStreakLength, fallback.bonuses.extendedStreakLength),
    extendedStreakAmount: nonNeg(bonusRow.extendedStreakAmount, fallback.bonuses.extendedStreakAmount),
    streakMinScore: nonNeg(bonusRow.streakMinScore, fallback.bonuses.streakMinScore),
    monthlyFirstAmount: nonNeg(bonusRow.monthlyFirstAmount, fallback.bonuses.monthlyFirstAmount),
    monthlySecondAmount: nonNeg(bonusRow.monthlySecondAmount, fallback.bonuses.monthlySecondAmount),
    monthlyMinCleans: nonNeg(bonusRow.monthlyMinCleans, fallback.bonuses.monthlyMinCleans),
    monthlyMinAvgScore: nonNeg(bonusRow.monthlyMinAvgScore, fallback.bonuses.monthlyMinAvgScore),
  };

  const rectRow =
    row.rectification && typeof row.rectification === "object" && !Array.isArray(row.rectification)
      ? (row.rectification as Record<string, unknown>)
      : {};
  let bands: { maxMinutes: number; amount: number }[] = [];
  if (Array.isArray(rectRow.bands)) {
    bands = rectRow.bands
      .filter((b): b is Record<string, unknown> => Boolean(b) && typeof b === "object")
      .map((b) => ({
        maxMinutes: nonNeg(b.maxMinutes, 0),
        amount: nonNeg(b.amount, 0),
      }))
      .sort((a, b) => a.maxMinutes - b.maxMinutes);
  }
  if (bands.length === 0) {
    bands = fallback.rectification.bands.map((b) => ({ ...b }));
  }
  const rectification: AccountabilityRectificationSettings = {
    bands,
    managerReviewOverMinutes: nonNeg(
      rectRow.managerReviewOverMinutes,
      fallback.rectification.managerReviewOverMinutes
    ),
    reworkDeductionsRequireApproval:
      typeof rectRow.reworkDeductionsRequireApproval === "boolean"
        ? rectRow.reworkDeductionsRequireApproval
        : fallback.rectification.reworkDeductionsRequireApproval,
    reworkOfferTtlMinutes:
      nonNeg(rectRow.reworkOfferTtlMinutes, fallback.rectification.reworkOfferTtlMinutes) ||
      fallback.rectification.reworkOfferTtlMinutes,
  };

  let issueCategories: { key: string; label: string }[] = [];
  if (Array.isArray(row.issueCategories)) {
    const seen = new Set<string>();
    for (const raw of row.issueCategories) {
      if (!raw || typeof raw !== "object") continue;
      const item = raw as Record<string, unknown>;
      const key = typeof item.key === "string" ? item.key.trim() : "";
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const label = typeof item.label === "string" && item.label.trim() ? item.label.trim() : key;
      issueCategories.push({ key, label });
    }
  }
  if (issueCategories.length === 0) {
    issueCategories = fallback.issueCategories.map((c) => ({ ...c }));
  }

  return {
    scoring,
    bonuses,
    rectification,
    issueCategories,
    patternSameCategoryCount: nonNeg(row.patternSameCategoryCount, fallback.patternSameCategoryCount),
    patternWindowDays: nonNeg(row.patternWindowDays, fallback.patternWindowDays),
    requireJobStartConfirmation:
      typeof row.requireJobStartConfirmation === "boolean"
        ? row.requireJobStartConfirmation
        : fallback.requireJobStartConfirmation,
    selfInspectionBlocksSubmit:
      typeof row.selfInspectionBlocksSubmit === "boolean"
        ? row.selfInspectionBlocksSubmit
        : fallback.selfInspectionBlocksSubmit,
    requiredChecklistTicksBlockSubmit:
      typeof row.requiredChecklistTicksBlockSubmit === "boolean"
        ? row.requiredChecklistTicksBlockSubmit
        : fallback.requiredChecklistTicksBlockSubmit,
  };
}

export function sanitizeFinalCheckupSettings(
  input: unknown,
  fallback: FinalCheckupSettings
): FinalCheckupSettings {
  if (!input || typeof input !== "object" || Array.isArray(input)) return fallback;
  const row = input as Record<string, unknown>;

  const jobTypes = new Set<string>(Object.values(JobType));
  const items: FinalCheckupItem[] = [];
  const seenIds = new Set<string>();
  if (Array.isArray(row.items)) {
    for (const raw of row.items) {
      if (!raw || typeof raw !== "object") continue;
      const item = raw as Record<string, unknown>;
      const id = typeof item.id === "string" ? item.id.trim() : "";
      const title = typeof item.title === "string" ? item.title.trim() : "";
      if (!id || !title || seenIds.has(id)) continue;
      seenIds.add(id);
      const detail = typeof item.detail === "string" && item.detail.trim() ? item.detail.trim() : undefined;
      const referenceImageKeys = Array.isArray(item.referenceImageKeys)
        ? item.referenceImageKeys
            .filter((k): k is string => typeof k === "string")
            .map((k) => k.trim())
            .filter(Boolean)
        : [];
      const appliesToRaw = Array.isArray(item.appliesTo)
        ? item.appliesTo
            .filter((v): v is string => typeof v === "string")
            .map((v) => v.trim())
            .filter((v) => jobTypes.has(v))
        : [];
      items.push({
        id,
        title,
        ...(detail ? { detail } : {}),
        referenceImageKeys,
        ...(appliesToRaw.length > 0 ? { appliesTo: Array.from(new Set(appliesToRaw)) } : {}),
      });
    }
  }

  return {
    enabled: typeof row.enabled === "boolean" ? row.enabled : fallback.enabled,
    items,
  };
}

function sanitizePricingSettings(input: unknown, fallback: PricingSettings): PricingSettings {
  if (!input || typeof input !== "object" || Array.isArray(input)) return fallback;
  const row = input as Record<string, unknown>;
  const num = (value: unknown, fb: number, min: number, max: number) =>
    typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fb;
  return {
    gstEnabled: typeof row.gstEnabled === "boolean" ? row.gstEnabled : fallback.gstEnabled,
    cleanerHourlyCost: num(row.cleanerHourlyCost, fallback.cleanerHourlyCost, 0, 500),
    rackHourlyRate: num(row.rackHourlyRate, fallback.rackHourlyRate, 1, 1000),
    marginFloorPercent: num(row.marginFloorPercent, fallback.marginFloorPercent, 0, 95),
  };
}

function sanitizeEvidenceStamp(
  input: unknown,
  fallback: EvidenceStampSettings
): EvidenceStampSettings {
  if (!input || typeof input !== "object" || Array.isArray(input)) return fallback;
  const row = input as Record<string, unknown>;
  const dateFormats: StampDateFormat[] = ["DD/MM/YYYY", "MM/DD/YYYY", "YYYY-MM-DD", "DD MMM YYYY"];
  const timeFormats: StampTimeFormat[] = ["HH:mm", "hh:mm a"];
  return {
    dateFormat:
      typeof row.dateFormat === "string" && dateFormats.includes(row.dateFormat as StampDateFormat)
        ? (row.dateFormat as StampDateFormat)
        : fallback.dateFormat,
    timeFormat:
      typeof row.timeFormat === "string" && timeFormats.includes(row.timeFormat as StampTimeFormat)
        ? (row.timeFormat as StampTimeFormat)
        : fallback.timeFormat,
    showWeekday:
      typeof row.showWeekday === "boolean" ? row.showWeekday : fallback.showWeekday,
  };
}

function sanitizePropertyFormTemplateOverrides(
  input: unknown,
  fallback: PropertyFormTemplateOverrides
): PropertyFormTemplateOverrides {
  if (!input || typeof input !== "object") return fallback;
  const parsed = input as Record<string, unknown>;
  const output: PropertyFormTemplateOverrides = {};
  const jobTypes = Object.values(JobType);

  for (const [propertyId, rawRow] of Object.entries(parsed)) {
    const propertyKey = String(propertyId ?? "").trim();
    if (!propertyKey) continue;
    if (!rawRow || typeof rawRow !== "object") continue;
    const row = rawRow as Record<string, unknown>;
    const cleanRow: Partial<Record<JobType, string>> = {};

    for (const jobType of jobTypes) {
      const rawTemplateId = row[jobType];
      if (typeof rawTemplateId !== "string") continue;
      const templateId = rawTemplateId.trim();
      if (!templateId) continue;
      cleanRow[jobType] = templateId;
    }

    if (Object.keys(cleanRow).length > 0) {
      output[propertyKey] = cleanRow;
    }
  }

  return output;
}

function sanitizeSettings(input: unknown): AppSettings {
  if (!input || typeof input !== "object") return DEFAULT_SETTINGS;
  const parsed = input as Partial<AppSettings> & {
    profileEditPolicy?: unknown;
    profileEditOverrides?: unknown;
  };

  let profileEditOverrides: Record<string, ProfileEditPolicy> = {};
  if (parsed.profileEditOverrides && typeof parsed.profileEditOverrides === "object") {
    for (const [userId, value] of Object.entries(parsed.profileEditOverrides as Record<string, unknown>)) {
      if (!value || typeof value !== "object") continue;
      const row = value as Record<string, unknown>;
      profileEditOverrides[userId] = {
        canEditName: typeof row.canEditName === "boolean" ? row.canEditName : true,
        canEditPhone: typeof row.canEditPhone === "boolean" ? row.canEditPhone : true,
        canEditEmail: typeof row.canEditEmail === "boolean" ? row.canEditEmail : true,
      };
    }
  }

  let laundryBagLocationOptions = DEFAULT_SETTINGS.laundryBagLocationOptions;
  if (Array.isArray(parsed.laundryBagLocationOptions)) {
    const cleaned = parsed.laundryBagLocationOptions
      .filter((v): v is string => typeof v === "string")
      .map((v) => v.trim())
      .filter(Boolean);
    if (cleaned.length > 0) {
      laundryBagLocationOptions = Array.from(new Set(cleaned));
    }
  }
  if (!laundryBagLocationOptions.includes("Laundry bin")) {
    laundryBagLocationOptions = [...laundryBagLocationOptions, "Laundry bin"];
  }

  let laundryDropoffLocationOptions = DEFAULT_SETTINGS.laundryDropoffLocationOptions;
  if (Array.isArray((parsed as any).laundryDropoffLocationOptions)) {
    const cleaned = (parsed as any).laundryDropoffLocationOptions
      .filter((v: unknown): v is string => typeof v === "string")
      .map((v: string) => v.trim())
      .filter(Boolean);
    if (cleaned.length > 0) {
      laundryDropoffLocationOptions = Array.from(new Set(cleaned));
    }
  }
  if (!laundryDropoffLocationOptions.includes("Laundry bin")) {
    laundryDropoffLocationOptions = [...laundryDropoffLocationOptions, "Laundry bin"];
  }

  let selectAllAllowedCleanerIds = DEFAULT_SETTINGS.selectAllAllowedCleanerIds;
  if (Array.isArray((parsed as any).selectAllAllowedCleanerIds)) {
    const cleaned = (parsed as any).selectAllAllowedCleanerIds
      .filter((v: unknown): v is string => typeof v === "string")
      .map((v: string) => v.trim())
      .filter((v: string) => v.length > 0);
    selectAllAllowedCleanerIds = Array.from(new Set(cleaned));
  }

  let clockOutWithoutFormAllowedCleanerIds = DEFAULT_SETTINGS.clockOutWithoutFormAllowedCleanerIds;
  if (Array.isArray((parsed as any).clockOutWithoutFormAllowedCleanerIds)) {
    const cleaned = (parsed as any).clockOutWithoutFormAllowedCleanerIds
      .filter((v: unknown): v is string => typeof v === "string")
      .map((v: string) => v.trim())
      .filter((v: string) => v.length > 0);
    clockOutWithoutFormAllowedCleanerIds = Array.from(new Set(cleaned));
  }

  const cleanerJobHourlyRates = sanitizeHourlyRates(
    (parsed as any).cleanerJobHourlyRates,
    DEFAULT_SETTINGS.cleanerJobHourlyRates
  );

  return {
    companyName: typeof (parsed as any).companyName === "string" && (parsed as any).companyName.trim()
      ? (parsed as any).companyName.trim()
      : DEFAULT_SETTINGS.companyName,
    companyPhone:
      typeof (parsed as any).companyPhone === "string"
        ? (parsed as any).companyPhone.trim()
        : DEFAULT_SETTINGS.companyPhone,
    cleanerClientContact:
      typeof (parsed as any).cleanerClientContact === "boolean"
        ? (parsed as any).cleanerClientContact
        : DEFAULT_SETTINGS.cleanerClientContact,
    // Anything other than the two known versions falls back to the default —
    // a typo in this field must never route users into a 404.
    defaultPortalVersion:
      (parsed as any).defaultPortalVersion === "v2"
        ? "v2"
        : (parsed as any).defaultPortalVersion === "v1"
          ? "v1"
          : DEFAULT_SETTINGS.defaultPortalVersion,
    projectName: typeof parsed.projectName === "string" && parsed.projectName.trim()
      ? parsed.projectName.trim()
      : DEFAULT_SETTINGS.projectName,
    logoUrl:
      typeof (parsed as any).logoUrl === "string"
        ? (parsed as any).logoUrl.trim()
        : DEFAULT_SETTINGS.logoUrl,
    logoDarkBgUrl:
      typeof (parsed as any).logoDarkBgUrl === "string"
        ? (parsed as any).logoDarkBgUrl.trim()
        : DEFAULT_SETTINGS.logoDarkBgUrl,
    reportLogoUrl:
      typeof (parsed as any).reportLogoUrl === "string"
        ? (parsed as any).reportLogoUrl.trim()
        : DEFAULT_SETTINGS.reportLogoUrl,
    noPhotoExemptCleanerIds: Array.isArray((parsed as any).noPhotoExemptCleanerIds)
      ? ((parsed as any).noPhotoExemptCleanerIds as unknown[])
          .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
          .map((id) => id.trim())
      : DEFAULT_SETTINGS.noPhotoExemptCleanerIds,
    accountsEmail:
      typeof (parsed as any).accountsEmail === "string" && (parsed as any).accountsEmail.trim()
        ? (parsed as any).accountsEmail.trim()
        : DEFAULT_SETTINGS.accountsEmail,
    timezone: typeof parsed.timezone === "string" && parsed.timezone.trim()
      ? parsed.timezone.trim()
      : DEFAULT_SETTINGS.timezone,
    websiteContent: sanitizeWebsiteContent(
      (parsed as any).websiteContent,
      DEFAULT_SETTINGS.websiteContent
    ),
    portalTheme: (parsed as any).portalTheme === "dark" || (parsed as any).portalTheme === "light" || (parsed as any).portalTheme === "public"
      ? (parsed as any).portalTheme as PortalTheme
      : DEFAULT_SETTINGS.portalTheme,
    smsProvider:
      parsed.smsProvider === "none" || parsed.smsProvider === "twilio" || parsed.smsProvider === "cellcast"
        ? parsed.smsProvider
        : DEFAULT_SETTINGS.smsProvider,
    reminder24hHours: clamp(Number(parsed.reminder24hHours ?? DEFAULT_SETTINGS.reminder24hHours), 1, 168),
    reminder2hHours: clamp(Number(parsed.reminder2hHours ?? DEFAULT_SETTINGS.reminder2hHours), 1, 48),
    cleanerStartRequireDateMatch:
      typeof parsed.cleanerStartRequireDateMatch === "boolean"
        ? parsed.cleanerStartRequireDateMatch
        : DEFAULT_SETTINGS.cleanerStartRequireDateMatch,
    cleanerStartRequireChecklistConfirm:
      typeof parsed.cleanerStartRequireChecklistConfirm === "boolean"
        ? parsed.cleanerStartRequireChecklistConfirm
        : DEFAULT_SETTINGS.cleanerStartRequireChecklistConfirm,
    strictClientAdminOnly:
      typeof (parsed as any).strictClientAdminOnly === "boolean"
        ? (parsed as any).strictClientAdminOnly
        : DEFAULT_SETTINGS.strictClientAdminOnly,
    quoteDefaultValidityDays: clamp(Number(parsed.quoteDefaultValidityDays ?? DEFAULT_SETTINGS.quoteDefaultValidityDays), 1, 90),
    quoteDefaultEmailSubject:
      typeof parsed.quoteDefaultEmailSubject === "string" && parsed.quoteDefaultEmailSubject.trim()
        ? parsed.quoteDefaultEmailSubject.trim()
        : DEFAULT_SETTINGS.quoteDefaultEmailSubject,
    laundryBagLocationOptions,
    laundryDropoffLocationOptions,
    selectAllAllowedCleanerIds,
    clockOutWithoutFormAllowedCleanerIds,
    inputHistorySuggestionsEnabled:
      typeof (parsed as any).inputHistorySuggestionsEnabled === "boolean"
        ? (parsed as any).inputHistorySuggestionsEnabled
        : DEFAULT_SETTINGS.inputHistorySuggestionsEnabled,
    cleanerJobHourlyRates,
    profileEditPolicy: sanitizeRolePolicy(parsed.profileEditPolicy, DEFAULT_SETTINGS.profileEditPolicy),
    profileEditOverrides,
    clientPortalVisibility: sanitizeClientPortalVisibility(
      (parsed as any).clientPortalVisibility,
      DEFAULT_SETTINGS.clientPortalVisibility
    ),
    cleanerPortalVisibility: sanitizeCleanerPortalVisibility(
      (parsed as any).cleanerPortalVisibility,
      DEFAULT_SETTINGS.cleanerPortalVisibility
    ),
    laundryPortalVisibility: sanitizeLaundryPortalVisibility(
      (parsed as any).laundryPortalVisibility,
      DEFAULT_SETTINGS.laundryPortalVisibility
    ),
    notificationDefaults: sanitizeNotificationDefaults(
      (parsed as any).notificationDefaults,
      DEFAULT_SETTINGS.notificationDefaults
    ),
    scheduledNotifications: sanitizeScheduledNotifications(
      (parsed as any).scheduledNotifications,
      DEFAULT_SETTINGS.scheduledNotifications
    ),
    emailAutomation: sanitizeEmailAutomation(
      (parsed as any).emailAutomation,
      DEFAULT_SETTINGS.emailAutomation
    ),
    notificationAudienceControls: sanitizeNotificationAudienceControls(
      (parsed as any).notificationAudienceControls
    ),
    autoClockOut: sanitizeAutoClockOut(
      (parsed as any).autoClockOut,
      DEFAULT_SETTINGS.autoClockOut
    ),
    laundryOperations: sanitizeLaundryOperations(
      (parsed as any).laundryOperations,
      DEFAULT_SETTINGS.laundryOperations
    ),
    sla: sanitizeSlaSettings((parsed as any).sla, DEFAULT_SETTINGS.sla),
    caseAutomation: sanitizeCaseAutomationSettings(
      (parsed as any).caseAutomation,
      DEFAULT_SETTINGS.caseAutomation
    ),
    recurringJobs: sanitizeRecurringJobSettings(
      (parsed as any).recurringJobs,
      DEFAULT_SETTINGS.recurringJobs
    ),
    autoAssign: sanitizeAutoAssignSettings((parsed as any).autoAssign, DEFAULT_SETTINGS.autoAssign),
    routeOptimization: sanitizeRouteOptimizationSettings(
      (parsed as any).routeOptimization,
      DEFAULT_SETTINGS.routeOptimization
    ),
    qaAutomation: sanitizeQaAutomationSettings(
      (parsed as any).qaAutomation,
      DEFAULT_SETTINGS.qaAutomation
    ),
    qaPay: sanitizeQaPaySettings((parsed as any).qaPay, DEFAULT_SETTINGS.qaPay),
    accountability: sanitizeAccountabilitySettings(
      (parsed as any).accountability,
      DEFAULT_SETTINGS.accountability
    ),
    formValidation: sanitizeFormValidationSettings((parsed as any).formValidation),
    finalCheckup: sanitizeFinalCheckupSettings(
      (parsed as any).finalCheckup,
      DEFAULT_SETTINGS.finalCheckup
    ),
    pricing: sanitizePricingSettings((parsed as any).pricing, DEFAULT_SETTINGS.pricing),
    evidenceStamp: sanitizeEvidenceStamp(
      (parsed as any).evidenceStamp,
      DEFAULT_SETTINGS.evidenceStamp
    ),
    propertyFormTemplateOverrides: sanitizePropertyFormTemplateOverrides(
      (parsed as any).propertyFormTemplateOverrides,
      DEFAULT_SETTINGS.propertyFormTemplateOverrides
    ),
    emailTemplates: sanitizeEmailTemplates(
      (parsed as any).emailTemplates,
      DEFAULT_SETTINGS.emailTemplates
    ),
    notificationTemplates: sanitizeNotificationTemplates(
      (parsed as any).notificationTemplates,
      DEFAULT_SETTINGS.notificationTemplates
    ),
    invoicing: {
      defaultPaymentTermsDays:
        typeof (parsed as any).invoicing?.defaultPaymentTermsDays === "number"
          ? Math.max(0, Math.min(365, (parsed as any).invoicing.defaultPaymentTermsDays))
          : DEFAULT_SETTINGS.invoicing.defaultPaymentTermsDays,
      bankName: typeof (parsed as any).invoicing?.bankName === "string" ? (parsed as any).invoicing.bankName : DEFAULT_SETTINGS.invoicing.bankName,
      bankBsb: typeof (parsed as any).invoicing?.bankBsb === "string" ? (parsed as any).invoicing.bankBsb : DEFAULT_SETTINGS.invoicing.bankBsb,
      bankAccountNumber: typeof (parsed as any).invoicing?.bankAccountNumber === "string" ? (parsed as any).invoicing.bankAccountNumber : DEFAULT_SETTINGS.invoicing.bankAccountNumber,
      bankAccountName: typeof (parsed as any).invoicing?.bankAccountName === "string" ? (parsed as any).invoicing.bankAccountName : DEFAULT_SETTINGS.invoicing.bankAccountName,
      paymentNote: typeof (parsed as any).invoicing?.paymentNote === "string" ? (parsed as any).invoicing.paymentNote : DEFAULT_SETTINGS.invoicing.paymentNote,
      abn: typeof (parsed as any).invoicing?.abn === "string" ? (parsed as any).invoicing.abn : DEFAULT_SETTINGS.invoicing.abn,
      companyAddress: typeof (parsed as any).invoicing?.companyAddress === "string" ? (parsed as any).invoicing.companyAddress : DEFAULT_SETTINGS.invoicing.companyAddress,
      payRequestsBillClientByDefault:
        typeof (parsed as any).invoicing?.payRequestsBillClientByDefault === "boolean"
          ? (parsed as any).invoicing.payRequestsBillClientByDefault
          : DEFAULT_SETTINGS.invoicing.payRequestsBillClientByDefault,
    },
    publicWidgets: sanitizePublicWidgets(
      (parsed as any).publicWidgets,
      DEFAULT_SETTINGS.publicWidgets
    ),
    pricingVariables: sanitizePricingVariables(
      (parsed as any).pricingVariables,
      DEFAULT_SETTINGS.pricingVariables
    ),
  };
}

export async function getAppSettings(): Promise<AppSettings> {
  if (!canUseNodePrisma()) {
    return DEFAULT_SETTINGS;
  }

  try {
    const row = await db.appSetting.findUnique({ where: { key: "app" } });
    if (!row) return DEFAULT_SETTINGS;
    return sanitizeSettings(row.value);
  } catch (error) {
    if (process.env.NODE_ENV !== "production") {
      console.warn("[settings] Falling back to default app settings:", error);
    }
    return DEFAULT_SETTINGS;
  }
}

/** Contract reads inside a mutation must not hide database errors as defaults. */
export async function getTransactionAppSettings(database: Pick<typeof db, "appSetting">): Promise<AppSettings> {
  const row = await database.appSetting.findUnique({ where: { key: "app" } });
  return row ? sanitizeSettings(row.value) : DEFAULT_SETTINGS;
}

/**
 * One lock for every write of the "app" settings row: generic saves here and
 * the scheduling-rule mirror below. A transaction-scoped advisory lock (not a
 * row lock) so it also serializes the very first insert.
 */
export const APP_SETTINGS_WRITE_LOCK = "AppSetting:app";

type SettingsWriteClient = Pick<typeof db, "appSetting" | "$executeRaw">;

async function lockAppSettingsRow(tx: SettingsWriteClient) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${APP_SETTINGS_WRITE_LOCK}))`;
}

/**
 * Scheduling rules that were already settings (laundryOperations, recurringJobs,
 * autoAssign, ...) are OWNED by the versioned rule service (lib/scheduling-rules):
 * a generic save — the settings PATCH, a whole-blob settings restore, any other
 * caller — always keeps the stored values of those fields. Returns the merged
 * object with every rule-owned path copied from `stored`.
 */
export function keepSchedulingRuleFields(merged: AppSettings, stored: AppSettings): AppSettings {
  const next = { ...merged } as unknown as Record<string, Record<string, unknown>>;
  for (const key of SETTING_RULE_KEYS) {
    const spec = EDITABLE_RULE_SPECS[key];
    if (spec.storage.kind !== "setting") continue;
    const [group, field] = spec.storage.path;
    next[group] = { ...(next[group] ?? {}), [field]: readSettingPath(stored, spec.storage.path) };
  }
  return next as unknown as AppSettings;
}

/** The rule-owned fields a requested settings change tried to alter (for the PATCH response). */
export function schedulingRuleFieldsChanged(input: Partial<AppSettings>, stored: AppSettings): string[] {
  const changed: string[] = [];
  for (const key of SETTING_RULE_KEYS) {
    const spec = EDITABLE_RULE_SPECS[key];
    if (spec.storage.kind !== "setting") continue;
    const requested = readSettingPath(input, spec.storage.path);
    if (requested !== undefined && requested !== readSettingPath(stored, spec.storage.path)) changed.push(spec.storage.path.join("."));
  }
  return changed;
}

/**
 * The ONLY writer of the rule-owned settings fields: the scheduling-rule
 * service mirrors a version's values here when it becomes live. Patches the
 * stored JSON in place (other groups and fields untouched) under the same lock
 * as saveAppSettings, so neither can overwrite the other with a stale read.
 */
export async function writeSchedulingRuleSettings(
  tx: SettingsWriteClient,
  entries: ReadonlyArray<{ path: readonly [string, string]; value: unknown }>,
): Promise<void> {
  await lockAppSettingsRow(tx);
  const row = await tx.appSetting.findUnique({ where: { key: "app" } });
  const raw = (row?.value && typeof row.value === "object" && !Array.isArray(row.value) ? { ...(row.value as Record<string, unknown>) } : {}) as Record<string, unknown>;
  for (const entry of entries) {
    const [group, field] = entry.path;
    const current = raw[group] && typeof raw[group] === "object" && !Array.isArray(raw[group]) ? (raw[group] as Record<string, unknown>) : {};
    raw[group] = { ...current, [field]: entry.value };
  }
  const value = sanitizeSettings(raw) as any;
  await tx.appSetting.upsert({ where: { key: "app" }, create: { key: "app", value }, update: { value } });
}

export async function saveAppSettings(
  /**
   * The change, or a function of the CURRENT settings read inside the lock
   * (2026-12-18: one cleaner's entry in a list is added or removed without
   * overwriting a list someone else saved meanwhile).
   */
  input: Partial<AppSettings> | ((current: AppSettings) => Partial<AppSettings>),
  options: {
    /**
     * Runs on the CURRENT settings inside the write lock, before anything is
     * written; throwing refuses the whole save (the website editor's
     * stale-write check, lib/public-site/website-publish.ts).
     */
    guard?: (current: AppSettings) => void;
  } = {}
): Promise<AppSettings> {
  // Read-merge-write under the settings write lock, reading the CURRENT row in
  // the same transaction (a read failure now fails the save instead of merging
  // over defaults), and never writing the rule-owned scheduling fields.
  return db.$transaction(async (tx) => {
    await lockAppSettingsRow(tx);
    const current = await getTransactionAppSettings(tx);
    options.guard?.(current);
    const change = typeof input === "function" ? input(current) : input;
    const merged = keepSchedulingRuleFields(mergeAppSettingsInput(current, change), current);
    await tx.appSetting.upsert({
      where: { key: "app" },
      create: { key: "app", value: merged as any },
      update: { value: merged as any },
    });
    return merged;
  });
}

function mergeAppSettingsInput(current: AppSettings, input: Partial<AppSettings>): AppSettings {
  return sanitizeSettings({
    ...current,
    ...input,
    smsProvider: input.smsProvider ?? current.smsProvider,
    profileEditPolicy: input.profileEditPolicy ?? current.profileEditPolicy,
    profileEditOverrides: input.profileEditOverrides ?? current.profileEditOverrides,
    sla: input.sla ?? current.sla,
    caseAutomation: input.caseAutomation ?? current.caseAutomation,
    recurringJobs: input.recurringJobs ?? current.recurringJobs,
    autoAssign: input.autoAssign ?? current.autoAssign,
    routeOptimization: input.routeOptimization ?? current.routeOptimization,
    // Merge: the Safeguards screen sends only the five fields it edits, and a
    // replace used to reset assignedOnly and createIssueTicket to defaults.
    qaAutomation: input.qaAutomation ? { ...current.qaAutomation, ...input.qaAutomation } : current.qaAutomation,
    // Merge rather than replace so a partial PATCH (e.g. just the default rate)
    // doesn't blank the other QA-pay defaults.
    qaPay: sanitizeQaPaySettings({ ...current.qaPay, ...(input.qaPay ?? {}) }, current.qaPay),
    accountability: input.accountability ?? current.accountability,
    finalCheckup: input.finalCheckup ?? current.finalCheckup,
    formValidation: input.formValidation ?? current.formValidation,
    pricing: { ...current.pricing, ...(input.pricing ?? {}) },
    evidenceStamp: input.evidenceStamp ?? current.evidenceStamp,
    websiteContent: input.websiteContent ?? current.websiteContent,
    notificationDefaults: input.notificationDefaults ?? current.notificationDefaults,
    scheduledNotifications: input.scheduledNotifications ?? current.scheduledNotifications,
    emailAutomation: input.emailAutomation
      ? sanitizeEmailAutomation(input.emailAutomation, current.emailAutomation)
      : current.emailAutomation,
    notificationAudienceControls: input.notificationAudienceControls
      ? sanitizeNotificationAudienceControls(input.notificationAudienceControls)
      : current.notificationAudienceControls,
    autoClockOut: input.autoClockOut ?? current.autoClockOut,
    propertyFormTemplateOverrides:
      input.propertyFormTemplateOverrides ?? current.propertyFormTemplateOverrides,
    emailTemplates: input.emailTemplates ?? current.emailTemplates,
    notificationTemplates: input.notificationTemplates ?? current.notificationTemplates,
    invoicing: {
      ...current.invoicing,
      ...(input.invoicing ?? {}),
    },
    publicWidgets: {
      ...current.publicWidgets,
      ...(input.publicWidgets ?? {}),
    },
    // Full-array replacement (admins can add/remove variables); an explicitly
    // sent [] clears them, undefined keeps the current set.
    pricingVariables: input.pricingVariables ?? current.pricingVariables,
  });
}

export async function getProfilePolicyForRole(role: Role): Promise<ProfileEditPolicy> {
  const settings = await getAppSettings();
  return settings.profileEditPolicy[role] ?? DEFAULT_SETTINGS.profileEditPolicy[role];
}

export async function getProfilePolicyForUser(userId: string, role: Role): Promise<ProfileEditPolicy> {
  const settings = await getAppSettings();
  return (
    settings.profileEditOverrides[userId] ??
    settings.profileEditPolicy[role] ??
    DEFAULT_SETTINGS.profileEditPolicy[role]
  );
}

export async function setProfileOverrideForUser(userId: string, policy: ProfileEditPolicy | null) {
  const settings = await getAppSettings();
  const nextOverrides = { ...settings.profileEditOverrides };
  if (policy) {
    nextOverrides[userId] = policy;
  } else {
    delete nextOverrides[userId];
  }
  return saveAppSettings({ profileEditOverrides: nextOverrides });
}

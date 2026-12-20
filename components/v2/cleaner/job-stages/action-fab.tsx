"use client";

/**
 * Quick actions sheet (stages 2–5, while unlocked). Since batch A
 * (2026-12-17) the + that opens it sits in the bottom dock (stage-footer.tsx,
 * QuickActionsButton); this component owns only the sheet, controlled by the
 * workspace. Each row renders the EXISTING JobActions body standalone
 * (embedded mode) or routes to the right place — nothing here re-implements a
 * request flow.
 */
import * as React from "react";
import {
  X,
  ChevronLeft,
  AlertTriangle,
  Wrench,
  DollarSign,
  CalendarClock,
  WashingMachine,
  ShieldCheck,
  PackageSearch,
  PackageX,
  HelpCircle,
  Timer,
  UserX,
  Home,
  ListChecks,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  ExtraPayRequest,
  ContinuationRequest,
} from "@/components/v2/cleaner/job-actions";
import { DamageReportForm } from "@/components/v2/cleaner/damage-report-form";
import { ReportMaintenance } from "@/components/v2/cleaner/report-maintenance";
import { SafetyCheckin } from "@/components/v2/cleaner/job-actions";
import { LostFoundForm } from "@/components/v2/cleaner/lost-found-form";
import { UrgentStockWorkspace } from "@/components/inventory/urgent-stock-workspace";
import { UnusedCheckRequest } from "@/components/v2/cleaner/unused-check";
import { AttendanceNoticeForm } from "@/components/v2/cleaner/attendance-notice-form";
import { PropertyDetailsReport } from "@/components/v2/cleaner/property-details-report";
import { ChecklistSuggestionReport } from "@/components/v2/cleaner/checklist-suggestion-report";
import type { WorkspaceApi } from "@/components/v2/cleaner/job-stages/shared";

type ActionKey =
  | "damage"
  | "urgentstock"
  | "maintenance"
  | "pay"
  | "continuation"
  | "laundry"
  | "safety"
  | "lostfound"
  | "unusedcheck"
  | "runninglate"
  | "cantattend"
  | "amenity"
  | "checklist";

/** Animate in, then leave no transform behind (see the sheet panel below). */
export const SHEET_ENTRANCE_STYLE: React.CSSProperties = { animationFillMode: "backwards" };

interface Row {
  key: ActionKey;
  label: string;
  detail?: string;
  icon: React.ReactNode;
  show: boolean;
}

export interface ActionFabProps {
  api: WorkspaceApi;
  /** Whether the sheet is showing; the dock's + opens it through the workspace. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** "Looks unused — ask the office" was asked, so the job screen re-reads its answer. */
  onUnusedCheckChanged?: () => void;
}

export function ActionFab({ api, open, onOpenChange, onUnusedCheckChanged }: ActionFabProps) {
  const [active, setActive] = React.useState<ActionKey | null>(null);
  // Whatever had focus when the sheet opened (the dock's +) gets it back on close.
  const returnFocusRef = React.useRef<HTMLElement | null>(null);
  const sheetRef = React.useRef<HTMLDivElement>(null);

  React.useLayoutEffect(() => {
    if (!open) return;
    const focused = document.activeElement;
    returnFocusRef.current = focused instanceof HTMLElement && focused !== document.body ? focused : null;
  }, [open]);

  // Escape (F16, walk 2026-12-03): from an open action, back to the list; from
  // the list, close the sheet and return focus to the + button. A key pressed
  // inside a dialog opened FROM an action (rendered outside the sheet) is that
  // dialog's own Escape and is left alone.
  React.useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const target = event.target instanceof Node ? event.target : null;
      const sheet = sheetRef.current;
      const outsideEverything = !target || target === document.body || target === returnFocusRef.current;
      if (!outsideEverything && !(sheet && sheet.contains(target))) return;
      event.preventDefault();
      if (active) {
        setActive(null);
        return;
      }
      onOpenChange(false);
      returnFocusRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, active, onOpenChange]);

  const visible = !api.locked && !api.needsAcceptance && api.activeStage >= 2;
  if (!visible) return null;

  const isAirbnb = String(api.job?.jobType ?? "") === "AIRBNB_TURNOVER";
  const requiresSafety = Boolean(api.job?.requiresSafetyCheckin);

  // "Looks unused — ask the office" (2026-11-28): Airbnb turnovers, once the
  // cleaner is at the job (Set up onward). The server re-checks job and status.
  // Pilot "Looks unused — ask the office", decided by the server for this cleaner and property.
  const offersUnusedCheck = isAirbnb && api.activeStage >= 3 && api.payload?.pilots?.unusedCheck === true;

  // Board order: the unused-property question first (it comes before any
  // cleaning), then damage, urgent stock, lost item, maintenance, extra pay,
  // pause or continue, then the conditional laundry and safety rows.
  // Pilot "Before-you-start extras", decided by the server: tell the office before clocking in.
  const offersAttendance = api.payload?.pilots?.beforeStartExtras === true && !api.ownStarted;

  const allRows: Row[] = [
    { key: "runninglate", label: "Running late", detail: "Tell the office how late and why", icon: <Timer className="h-4 w-4" />, show: offersAttendance },
    { key: "cantattend", label: "I can't attend", detail: "Tell the office now; they decide what happens", icon: <UserX className="h-4 w-4 text-[hsl(var(--e-warning))]" />, show: offersAttendance },
    { key: "unusedcheck", label: "Looks unused — ask the office", detail: "Nobody seems to have stayed? Ask before you clean", icon: <HelpCircle className="h-4 w-4" />, show: offersUnusedCheck },
    { key: "damage", label: "Report damage", detail: "Photo markup, severity, cause", icon: <AlertTriangle className="h-4 w-4 text-[hsl(var(--e-warning))]" />, show: true },
    { key: "urgentstock", label: "Urgent stock for this property", detail: "Tells the office; does not order anything", icon: <PackageX className="h-4 w-4" />, show: Boolean(api.job?.propertyId) },
    { key: "lostfound", label: "Lost item found", icon: <PackageSearch className="h-4 w-4" />, show: true },
    { key: "maintenance", label: "Maintenance issue", detail: "Airbnb turnovers", icon: <Wrench className="h-4 w-4" />, show: isAirbnb },
    { key: "amenity", label: "Property details wrong?", detail: "No BBQ, a pool, no balcony? Tell the office", icon: <Home className="h-4 w-4" />, show: Boolean(api.job?.propertyId) },
    { key: "checklist", label: "Suggest a checklist change", detail: "A task to add, or an item never needed here", icon: <ListChecks className="h-4 w-4" />, show: Boolean(api.job?.propertyId) },
    { key: "pay", label: "Extra pay request", icon: <DollarSign className="h-4 w-4" />, show: true },
    { key: "continuation", label: "Pause or continue tomorrow", icon: <CalendarClock className="h-4 w-4" />, show: true },
    { key: "laundry", label: "Early laundry update", icon: <WashingMachine className="h-4 w-4" />, show: api.laundryEnabled },
    { key: "safety", label: "Safety check-in", icon: <ShieldCheck className="h-4 w-4" />, show: requiresSafety },
  ];
  const rows = allRows.filter((r) => r.show);

  function close() {
    onOpenChange(false);
    setActive(null);
    returnFocusRef.current?.focus();
  }

  function choose(key: ActionKey) {
    if (key === "laundry") {
      // Early laundry update lives in the Wrap up laundry card.
      api.setActiveStage(5);
      close();
      setTimeout(() => {
        document.getElementById("wrapup-laundry")?.scrollIntoView({ behavior: "smooth", block: "center" });
      }, 80);
      return;
    }
    setActive(key);
  }

  const activeRow = rows.find((r) => r.key === active) ?? null;

  return (
    <>
      {open ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center" role="dialog" aria-modal="true" aria-label="Quick actions">
          <div className="fixed inset-0 bg-[hsl(160_18%_8%/0.45)] backdrop-blur-[2px]" onClick={close} />
          {/* The entrance animation must not keep a transform once it ends: a lasting
              transform makes this sheet the containing block of every
              position: fixed child (a dialog or photo viewer opened from an
              action), which was then laid out inside the sheet and clipped. */}
          <div
            ref={sheetRef}
            className="e-rise relative z-10 max-h-[85vh] w-full overflow-y-auto overscroll-contain rounded-t-[var(--e-radius-lg)] border border-[hsl(var(--e-border))] bg-[hsl(var(--e-surface))] p-4 shadow-[var(--e-elevation-3)] sm:mx-4 sm:max-w-lg sm:rounded-[var(--e-radius-lg)]"
            style={SHEET_ENTRANCE_STYLE}
          >
            <div className="mb-3 flex items-center justify-between gap-2">
              {active ? (
                <button
                  type="button"
                  onClick={() => setActive(null)}
                  className="inline-flex min-h-11 items-center gap-1 text-[0.8125rem] font-[550] text-[hsl(var(--e-muted-foreground))]"
                >
                  <ChevronLeft className="h-4 w-4" /> Back
                </button>
              ) : (
                <p className="e-eyebrow">Quick actions</p>
              )}
              <button
                type="button"
                onClick={close}
                aria-label="Close"
                className="flex h-11 w-11 items-center justify-center rounded-full border border-[hsl(var(--e-border))] text-[hsl(var(--e-muted-foreground))] hover:bg-[hsl(var(--e-muted))]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {!active ? (
              <div className="space-y-1.5">
                {rows.map((r) => (
                  <button
                    key={r.key}
                    type="button"
                    onClick={() => choose(r.key)}
                    className="flex min-h-12 w-full items-center gap-3 rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] bg-[hsl(var(--e-surface))] px-3 py-2.5 text-left text-[0.9375rem] font-[550] transition-colors hover:bg-[hsl(var(--e-muted))]"
                  >
                    {r.icon}
                    <span className="min-w-0 flex-1">
                      <span className="block">{r.label}</span>
                      {r.detail ? <span className="block text-[0.75rem] font-[400] text-[hsl(var(--e-muted-foreground))]">{r.detail}</span> : null}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <div>
                <p className="mb-3 text-[0.9375rem] font-[600]">{activeRow?.label}</p>
                <ActionBody
                  api={api}
                  action={active}
                  onDone={() => api.load()}
                  onUnusedCheckChanged={onUnusedCheckChanged}
                />
              </div>
            )}
          </div>
        </div>
      ) : null}
    </>
  );
}

function ActionBody({
  api,
  action,
  onDone,
  onUnusedCheckChanged,
}: {
  api: WorkspaceApi;
  action: ActionKey;
  onDone: () => void;
  onUnusedCheckChanged?: () => void;
}) {
  const jobId = api.jobId;
  switch (action) {
    case "damage":
      return <DamageReportForm jobId={jobId} onSubmitted={onDone} embedded />;
    case "maintenance":
      return <ReportMaintenance jobId={jobId} onChanged={onDone} embedded />;
    case "pay":
      return <ExtraPayRequest jobId={jobId} onChanged={onDone} embedded />;
    case "continuation":
      return <ContinuationRequest jobId={jobId} hasStarted={api.hasStarted} onChanged={onDone} embedded />;
    case "safety":
      return (
        <SafetyCheckin
          jobId={jobId}
          safetyCheckinAt={api.job?.safetyCheckinAt ?? null}
          onChanged={onDone}
          embedded
        />
      );
    case "urgentstock":
      // The existing workspace, locked to this job's property and recording the job.
      return api.job?.propertyId ? (
        <UrgentStockWorkspace key={api.job.propertyId} isAdmin={false} panel lockProperty initialPropertyId={api.job.propertyId} jobId={jobId} />
      ) : null;
    case "unusedcheck":
      return <UnusedCheckRequest key={jobId} jobId={jobId} onChanged={onUnusedCheckChanged} />;
    case "runninglate":
      return <AttendanceNoticeForm jobId={jobId} kind="RUNNING_LATE" />;
    case "cantattend":
      return <AttendanceNoticeForm jobId={jobId} kind="CANT_ATTEND" />;
    case "amenity":
      return <PropertyDetailsReport key={jobId} jobId={jobId} />;
    case "checklist":
      return <ChecklistSuggestionReport key={jobId} jobId={jobId} />;
    case "lostfound":
      return <LostFoundForm panel jobs={[{ id: jobId, label: api.propertyCode || api.addressLine || "This job" }]} />;
    default:
      return null;
  }
}

"use client";

/**
 * Native Estate per-job cleaner actions — the parity surface that mirrors the v1
 * cleaner job page's in-workspace requests. Each block hits the SAME endpoint the
 * v1 page used:
 *
 *   POST /api/cleaner/jobs/[id]/reschedule-request        → continuation approval
 *   GET  /api/cleaner/jobs/[id]/early-checkout-requests    → view admin-raised
 *                                                            early check-in / late
 *                                                            checkout requests
 *   PATCH /api/cleaner/job-early-checkouts/[requestId]     → approve / decline a
 *                                                            pending timing request
 *   POST /api/cleaner/jobs/[id]/approval-request           → per-job extra-pay
 *   POST /api/cleaner/jobs/[id]/damage-report              → damage + cost recovery
 *   POST /api/cleaner/jobs/[id]/safety-checkin             → "I'm safe" confirmation
 *   POST /api/cleaner/jobs/[id]/laundry-status             → early laundry update
 *
 * Rendered inside JobWorkspace once the job is live (not while OFFERED / locked).
 * Zero dependency on the v1 component tree — Estate primitives + tokens only.
 *
 * Each inner block is also EXPORTED and accepts an `embedded` prop so the
 * journey-stage ActionFab can render just its body inside a bottom sheet
 * (no card chrome, form open by default). `JobActions` itself is unchanged.
 */
import * as React from "react";
import {
  AlertTriangle,
  CalendarClock,
  DollarSign,
  Loader2,
  LogOut,
  Shield,
  ShieldCheck,
  Shirt,
} from "lucide-react";
import { EBadge, EButton, ECard, ECardBody, EAlert } from "@/components/v2/ui/primitives";
import { EField, EInput, ESelect, ETextarea } from "@/components/v2/cleaner/fields";
import { MediaCapture, type CapturedMedia } from "@/components/v2/cleaner/media-capture";
import { ReportMaintenance } from "@/components/v2/cleaner/report-maintenance";
import { DamageReportForm } from "@/components/v2/cleaner/damage-report-form";

type Notice = { tone: "success" | "danger" | "info"; text: string } | null;

async function postJson(url: string, body: unknown) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Request failed");
  return data;
}

function titleCase(v: string) {
  return v.toLowerCase().split("_").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
}

/**
 * Chrome wrapper: full card (default) OR a bare block when `embedded` — so the
 * same body renders standalone inside the ActionFab sheet.
 */
function Block({
  embedded,
  children,
}: {
  embedded?: boolean;
  children: React.ReactNode;
}) {
  if (embedded) return <div className="space-y-3">{children}</div>;
  return (
    <ECard>
      <ECardBody className="space-y-3 pt-6">{children}</ECardBody>
    </ECard>
  );
}

export function JobActions({
  jobId,
  requiresSafetyCheckin,
  safetyCheckinAt,
  hasStarted,
  onChanged,
}: {
  jobId: string;
  requiresSafetyCheckin?: boolean;
  safetyCheckinAt?: string | null;
  /** Laundry updates + continuation are only meaningful once the job has started. */
  hasStarted?: boolean;
  onChanged?: () => void;
}) {
  return (
    <div className="space-y-3">
      <p className="e-eyebrow">Requests &amp; reports</p>

      {requiresSafetyCheckin ? (
        <SafetyCheckin jobId={jobId} safetyCheckinAt={safetyCheckinAt} onChanged={onChanged} />
      ) : null}

      <EarlyCheckoutStatus jobId={jobId} />

      <ContinuationRequest jobId={jobId} hasStarted={hasStarted} onChanged={onChanged} />

      <ExtraPayRequest jobId={jobId} onChanged={onChanged} />

      <DamageReportForm jobId={jobId} onSubmitted={onChanged} />

      <ReportMaintenance jobId={jobId} onChanged={onChanged} />
    </div>
  );
}

function LocalNotice({ notice }: { notice: Notice }) {
  if (!notice) return null;
  return (
    <EAlert tone={notice.tone === "danger" ? "danger" : notice.tone === "success" ? "success" : "info"}>
      {notice.text}
    </EAlert>
  );
}

/* ── Safety check-in ─────────────────────────────────────────────────────── */
export function SafetyCheckin({
  jobId,
  safetyCheckinAt,
  onChanged,
  embedded,
}: {
  jobId: string;
  safetyCheckinAt?: string | null;
  onChanged?: () => void;
  embedded?: boolean;
}) {
  const [busy, setBusy] = React.useState(false);
  const [done, setDone] = React.useState(Boolean(safetyCheckinAt));
  const [notice, setNotice] = React.useState<Notice>(null);

  async function confirm() {
    setBusy(true);
    setNotice(null);
    try {
      await postJson(`/api/cleaner/jobs/${jobId}/safety-checkin`, {});
      setDone(true);
      setNotice({ tone: "success", text: "Safety check-in recorded. Admin has your confirmation." });
      onChanged?.();
    } catch (e: any) {
      setNotice({ tone: "danger", text: e.message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Block embedded={embedded}>
      <div className="flex items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-[0.9375rem] font-[600]">
          {done ? <ShieldCheck className="h-4 w-4 text-[hsl(var(--e-success))]" /> : <Shield className="h-4 w-4" />}
          {done ? "Safety check-in confirmed" : "Safety check-in required"}
        </p>
        {done ? <EBadge tone="success" soft>Confirmed</EBadge> : <EBadge tone="warning" soft>Pending</EBadge>}
      </div>
      {!done ? (
        <>
          <p className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">
            This job needs a safety confirmation. Tap once you&apos;re on site and safe.
          </p>
          <EButton variant="primary" size="sm" disabled={busy} onClick={confirm}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
            I&apos;m safe
          </EButton>
        </>
      ) : null}
      <LocalNotice notice={notice} />
    </Block>
  );
}

/* ── Early checkout / check-in requests — view + approve/decline ──────────── */
export function EarlyCheckoutStatus({ jobId, embedded }: { jobId: string; embedded?: boolean }) {
  const [rows, setRows] = React.useState<any[] | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<Notice>(null);

  const load = React.useCallback(async () => {
    try {
      const res = await fetch(`/api/cleaner/jobs/${jobId}/early-checkout-requests`, { cache: "no-store" });
      const data = await res.json().catch(() => []);
      if (res.ok) setRows(Array.isArray(data) ? data : []);
    } catch {
      /* soft — the section simply hides */
    }
  }, [jobId]);

  React.useEffect(() => {
    void load();
  }, [load]);

  async function respond(requestId: string, decision: "APPROVE" | "DECLINE") {
    setBusy(decision);
    setNotice(null);
    try {
      const res = await fetch(`/api/cleaner/job-early-checkouts/${requestId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "Could not update timing request");
      setNotice({
        tone: "success",
        text: decision === "APPROVE" ? "Timing update approved." : "Timing update declined.",
      });
      await load();
    } catch (e: any) {
      setNotice({ tone: "danger", text: e?.message || "Could not update timing request." });
    } finally {
      setBusy(null);
    }
  }

  if (!rows || rows.length === 0) return null;
  const latest = rows[0];
  const pending = String(latest.status ?? "").toUpperCase() === "PENDING";

  const content = (
    <>
      <p className="flex items-center gap-1.5 text-[0.9375rem] font-[600]">
        <LogOut className="h-4 w-4" /> Timing request
      </p>
      <div className="flex flex-wrap items-center gap-2 text-[0.8125rem] text-[hsl(var(--e-text-secondary))]">
        <EBadge tone="info" soft>
          {latest.requestType === "LATE_CHECKOUT" ? "Late checkout" : "Early check-in"}
        </EBadge>
        {latest.status ? (
          <EBadge tone={pending ? "warning" : "neutral"} soft>
            {titleCase(String(latest.status))}
          </EBadge>
        ) : null}
      </div>
      {latest.reason ? <p className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">{latest.reason}</p> : null}
      <LocalNotice notice={notice} />
      {pending ? (
        <div className="flex flex-wrap gap-2 pt-1">
          <EButton size="sm" disabled={busy !== null} onClick={() => void respond(latest.id, "APPROVE")}>
            {busy === "APPROVE" ? <Loader2 className="h-4 w-4 animate-spin" /> : null} Approve
          </EButton>
          <EButton size="sm" variant="outline" disabled={busy !== null} onClick={() => void respond(latest.id, "DECLINE")}>
            {busy === "DECLINE" ? <Loader2 className="h-4 w-4 animate-spin" /> : null} Decline
          </EButton>
        </div>
      ) : null}
    </>
  );

  if (embedded) return <div className="space-y-2">{content}</div>;
  return (
    <ECard variant={pending ? "ceremony" : "default"}>
      <ECardBody className="space-y-2 pt-6">{content}</ECardBody>
    </ECard>
  );
}

/* ── Continuation / reschedule request ───────────────────────────────────── */
export function ContinuationRequest({
  jobId,
  hasStarted,
  onChanged,
  embedded,
}: {
  jobId: string;
  hasStarted?: boolean;
  onChanged?: () => void;
  embedded?: boolean;
}) {
  const [open, setOpen] = React.useState(false);
  const [reason, setReason] = React.useState("");
  const [preferredDate, setPreferredDate] = React.useState("");
  const [remainingHours, setRemainingHours] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [notice, setNotice] = React.useState<Notice>(null);
  const [pending, setPending] = React.useState(false);
  const showForm = embedded || open;

  React.useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch(`/api/cleaner/jobs/${jobId}/reschedule-request`, { cache: "no-store" });
        const data = await res.json().catch(() => []);
        if (alive && res.ok && Array.isArray(data)) {
          setPending(data.some((r: any) => r.status === "PENDING"));
        }
      } catch {
        /* soft */
      }
    })();
    return () => {
      alive = false;
    };
  }, [jobId]);

  async function submit() {
    if (reason.trim().length < 5) {
      setNotice({ tone: "danger", text: "Add a reason (at least 5 characters)." });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const hours = remainingHours.trim() ? Number(remainingHours) : null;
      await postJson(`/api/cleaner/jobs/${jobId}/reschedule-request`, {
        reason: reason.trim(),
        preferredDate: preferredDate || null,
        estimatedRemainingHours: hours && Number.isFinite(hours) && hours > 0 ? hours : null,
      });
      setNotice({ tone: "success", text: "Continuation request sent for admin approval." });
      setPending(true);
      setOpen(false);
      setReason("");
      setPreferredDate("");
      setRemainingHours("");
      onChanged?.();
    } catch (e: any) {
      setNotice({ tone: "danger", text: e.message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Block embedded={embedded}>
      <p className="flex items-center gap-1.5 text-[0.9375rem] font-[600]">
        <CalendarClock className="h-4 w-4" /> Can&apos;t finish today?
      </p>
      <p className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">
        Request continuation approval to finish this job on another visit.
      </p>
      {pending ? (
        <EBadge tone="warning" soft>Waiting for continuation approval</EBadge>
      ) : !showForm ? (
        <EButton variant="outline" size="sm" disabled={!hasStarted} onClick={() => setOpen(true)}>
          <CalendarClock className="h-4 w-4" /> Request continuation
        </EButton>
      ) : (
        <div className="space-y-3">
          <EField label="Reason (required)">
            <ETextarea
              placeholder="Why can't the job be completed today?"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </EField>
          <EField label="Preferred continuation date (optional)">
            <EInput type="date" value={preferredDate} onChange={(e) => setPreferredDate(e.target.value)} />
          </EField>
          <EField label="Estimated remaining hours (optional)">
            <EInput
              type="number"
              min="0"
              step="0.5"
              value={remainingHours}
              onChange={(e) => setRemainingHours(e.target.value)}
            />
          </EField>
          <div className="flex gap-2">
            <EButton variant="gold" size="sm" disabled={busy || !hasStarted} onClick={submit}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              Send request
            </EButton>
            {!embedded ? (
              <EButton variant="ghost" size="sm" disabled={busy} onClick={() => setOpen(false)}>
                Cancel
              </EButton>
            ) : null}
          </div>
        </div>
      )}
      {!hasStarted && !pending ? (
        <p className="text-[0.75rem] text-[hsl(var(--e-text-faint))]">Start the job before requesting continuation.</p>
      ) : null}
      <LocalNotice notice={notice} />
    </Block>
  );
}

/* ── Extra pay request ───────────────────────────────────────────────────── */
type SentExtraPay = {
  id: string;
  title: string | null;
  status: "PENDING" | "APPROVED" | "REJECTED";
  requestedAmount: number;
  approvedAmount: number | null;
  decisionMessage: string | null;
  requestedAt: string;
};

type SentExtraPayState =
  | { kind: "loading" }
  | { kind: "failed" }
  | { kind: "ready"; requests: SentExtraPay[] };

const SENT_STATUS: Record<SentExtraPay["status"], { label: string; tone: "warning" | "success" | "danger" }> = {
  PENDING: { label: "Waiting for the office", tone: "warning" },
  APPROVED: { label: "Approved", tone: "success" },
  REJECTED: { label: "Declined", tone: "danger" },
};

function formatAud(value: number): string {
  return `$${value.toFixed(2)}`;
}

/** This cleaner's extra pay requests on this job, newest first. */
function SentExtraPayList({ jobId, reloadKey }: { jobId: string; reloadKey: number }) {
  const [state, setState] = React.useState<SentExtraPayState>({ kind: "loading" });
  React.useEffect(() => {
    const controller = new AbortController();
    setState({ kind: "loading" });
    (async () => {
      try {
        const res = await fetch(`/api/cleaner/jobs/${encodeURIComponent(jobId)}/approval-request`, { signal: controller.signal, cache: "no-store" });
        const body = (await res.json().catch(() => null)) as { requests?: SentExtraPay[] } | null;
        if (controller.signal.aborted) return;
        if (!res.ok || !body || !Array.isArray(body.requests)) {
          setState({ kind: "failed" });
          return;
        }
        setState({ kind: "ready", requests: body.requests });
      } catch {
        if (!controller.signal.aborted) setState({ kind: "failed" });
      }
    })();
    return () => controller.abort();
  }, [jobId, reloadKey]);

  if (state.kind === "loading") return <p className="text-[0.75rem] text-[hsl(var(--e-text-faint))]">Loading your requests for this job…</p>;
  if (state.kind === "failed") return <p className="text-[0.75rem] text-[hsl(var(--e-text-faint))]">Your requests for this job could not be loaded. They are still in Pay requests.</p>;
  if (state.requests.length === 0) return null;
  return (
    <div className="space-y-1.5">
      <p className="text-[0.75rem] font-[600] text-[hsl(var(--e-muted-foreground))]">Sent for this job</p>
      <ul className="space-y-1.5">
        {state.requests.map((request) => {
          const status = SENT_STATUS[request.status] ?? SENT_STATUS.PENDING;
          const amount = request.status === "APPROVED" && request.approvedAmount != null ? request.approvedAmount : request.requestedAmount;
          return (
            <li key={request.id} className="rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] px-3 py-2 text-[0.8125rem]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 font-[550] [overflow-wrap:anywhere]">{request.title || "Extra pay"}</span>
                <span className="e-numeral">{formatAud(amount)}</span>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <EBadge tone={status.tone} soft>{status.label}</EBadge>
                {request.status === "APPROVED" && request.approvedAmount != null && request.approvedAmount !== request.requestedAmount ? (
                  <span className="text-[0.75rem] text-[hsl(var(--e-text-faint))]">asked {formatAud(request.requestedAmount)}</span>
                ) : null}
              </div>
              {request.decisionMessage ? (
                <p className="mt-1 text-[0.75rem] text-[hsl(var(--e-muted-foreground))] [overflow-wrap:anywhere]">Office: {request.decisionMessage}</p>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function ExtraPayRequest({
  jobId,
  onChanged,
  embedded,
}: {
  jobId: string;
  onChanged?: () => void;
  embedded?: boolean;
}) {
  const [open, setOpen] = React.useState(false);
  const [title, setTitle] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [amount, setAmount] = React.useState("");
  const [photos, setPhotos] = React.useState<CapturedMedia[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [notice, setNotice] = React.useState<Notice>(null);
  const [sentReload, setSentReload] = React.useState(0);
  const showForm = embedded || open;

  // A different job starts with an empty form.
  React.useEffect(() => {
    setTitle("");
    setDescription("");
    setAmount("");
    setPhotos([]);
    setNotice(null);
  }, [jobId]);

  async function submit() {
    setNotice(null);
    const amt = Number(amount);
    if (!title.trim()) {
      setNotice({ tone: "danger", text: "Add a title for the request." });
      return;
    }
    if (!Number.isFinite(amt) || amt <= 0) {
      setNotice({ tone: "danger", text: "Enter an amount greater than 0." });
      return;
    }
    setBusy(true);
    try {
      const sent = await postJson(`/api/cleaner/jobs/${jobId}/approval-request`, {
        title: title.trim(),
        description: description.trim(),
        amount: amt,
        attachmentKeys: photos.map((photo) => photo.key),
      });
      const jobRef = typeof sent?.jobNumber === "string" && sent.jobNumber ? ` (job ${sent.jobNumber})` : "";
      setNotice({ tone: "success", text: `Pay request sent to the office, linked to this job${jobRef}.` });
      setOpen(false);
      setTitle("");
      setDescription("");
      setAmount("");
      setPhotos([]);
      setSentReload((value) => value + 1);
      onChanged?.();
    } catch (e: any) {
      // The draft stays as typed so the cleaner can send it again.
      setNotice({ tone: "danger", text: e.message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Block embedded={embedded}>
      <p className="flex items-center gap-1.5 text-[0.9375rem] font-[600]">
        <DollarSign className="h-4 w-4" /> Extra pay request
      </p>
      {!showForm ? (
        <>
          <p className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">
            Request additional pay for extra work on this job — routed to admin, never the client.
          </p>
          <EButton variant="outline" size="sm" onClick={() => setOpen(true)}>
            <DollarSign className="h-4 w-4" /> Request extra pay
          </EButton>
        </>
      ) : (
        <fieldset className="space-y-3" disabled={busy}>
          <EField label="Title (required)">
            <EInput placeholder="e.g. Extra bathroom deep clean" value={title} onChange={(e) => setTitle(e.target.value)} />
          </EField>
          <EField label="Details (optional)">
            <ETextarea value={description} onChange={(e) => setDescription(e.target.value)} />
          </EField>
          <EField label="Amount (AUD, required)">
            <EInput
              type="number"
              min="0"
              step="0.01"
              placeholder="0.00"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </EField>
          <EField label="Photos or receipts (optional)">
            <MediaCapture value={photos} onChange={setPhotos} mode="photo" folder="pay-adjustments" multiple />
          </EField>
          <div className="flex gap-2">
            <EButton variant="gold" size="sm" disabled={busy} onClick={submit}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              Send request
            </EButton>
            {!embedded ? (
              <EButton variant="ghost" size="sm" disabled={busy} onClick={() => setOpen(false)}>
                Cancel
              </EButton>
            ) : null}
          </div>
        </fieldset>
      )}
      <LocalNotice notice={notice} />
      <SentExtraPayList jobId={jobId} reloadKey={sentReload} />
    </Block>
  );
}

/* ── Damage report ───────────────────────────────────────────────────────── */
const DAMAGE_SEVERITY: Array<{ value: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL"; label: string }> = [
  { value: "LOW", label: "Low" },
  { value: "MEDIUM", label: "Medium" },
  { value: "HIGH", label: "High" },
  { value: "CRITICAL", label: "Critical" },
];

export function DamageReport({
  jobId,
  onChanged,
  embedded,
}: {
  jobId: string;
  onChanged?: () => void;
  embedded?: boolean;
}) {
  const [open, setOpen] = React.useState(false);
  const [title, setTitle] = React.useState("");
  const [area, setArea] = React.useState("");
  const [severity, setSeverity] = React.useState<"LOW" | "MEDIUM" | "HIGH" | "CRITICAL">("HIGH");
  const [description, setDescription] = React.useState("");
  const [estimatedCost, setEstimatedCost] = React.useState("");
  const [photos, setPhotos] = React.useState<CapturedMedia[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [notice, setNotice] = React.useState<Notice>(null);
  const showForm = embedded || open;

  async function submit() {
    setNotice(null);
    if (!title.trim()) {
      setNotice({ tone: "danger", text: "Add a damage title." });
      return;
    }
    if (photos.length === 0) {
      setNotice({ tone: "danger", text: "At least one evidence photo is required." });
      return;
    }
    setBusy(true);
    try {
      const fullDescription = [area.trim() ? `Area: ${area.trim()}` : null, description.trim()]
        .filter(Boolean)
        .join("\n\n");
      const cost = estimatedCost.trim() ? Number(estimatedCost) : null;
      await postJson(`/api/cleaner/jobs/${jobId}/damage-report`, {
        title: title.trim(),
        description: fullDescription || title.trim(),
        severity,
        estimatedCost: cost && Number.isFinite(cost) ? cost : null,
        mediaKeys: photos.map((p) => p.key),
      });
      setNotice({ tone: "success", text: "Damage report submitted. A case has been opened for admin." });
      setOpen(false);
      setTitle("");
      setArea("");
      setDescription("");
      setEstimatedCost("");
      setPhotos([]);
      onChanged?.();
    } catch (e: any) {
      setNotice({ tone: "danger", text: e.message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Block embedded={embedded}>
      <p className="flex items-center gap-1.5 text-[0.9375rem] font-[600]">
        <AlertTriangle className="h-4 w-4 text-[hsl(var(--e-warning))]" /> Report damage
      </p>
      {!showForm ? (
        <>
          <p className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">
            Found damage or something needing cost recovery? Report it with photos.
          </p>
          <EButton variant="outline" size="sm" onClick={() => setOpen(true)}>
            <AlertTriangle className="h-4 w-4" /> Report damage
          </EButton>
        </>
      ) : (
        <div className="space-y-3">
          <EField label="Title (required)">
            <EInput placeholder="e.g. Cracked shower screen" value={title} onChange={(e) => setTitle(e.target.value)} />
          </EField>
          <EField label="Area / room (optional)">
            <EInput value={area} onChange={(e) => setArea(e.target.value)} />
          </EField>
          <EField label="Severity">
            <ESelect value={severity} onChange={(e) => setSeverity(e.target.value as any)}>
              {DAMAGE_SEVERITY.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </ESelect>
          </EField>
          <EField label="Description (optional)">
            <ETextarea value={description} onChange={(e) => setDescription(e.target.value)} />
          </EField>
          <EField label="Estimated cost (AUD, optional)">
            <EInput
              type="number"
              min="0"
              step="0.01"
              value={estimatedCost}
              onChange={(e) => setEstimatedCost(e.target.value)}
            />
          </EField>
          <EField label="Evidence photos (required)">
            <MediaCapture value={photos} onChange={setPhotos} mode="photo" folder="evidence" multiple stamp={{ tag: "damage", contextLabel: "Damage report" }} />
          </EField>
          <div className="flex gap-2">
            <EButton variant="danger" size="sm" disabled={busy} onClick={submit}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              Submit damage report
            </EButton>
            {!embedded ? (
              <EButton variant="ghost" size="sm" disabled={busy} onClick={() => setOpen(false)}>
                Cancel
              </EButton>
            ) : null}
          </div>
        </div>
      )}
      <LocalNotice notice={notice} />
    </Block>
  );
}

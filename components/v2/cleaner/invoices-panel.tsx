"use client";

/**
 * Estate self-invoicing tool, shared by BOTH payee kinds on the cleaner invoice
 * rail: cleaners (/v2/cleaner/invoices) and QA inspectors (/v2/qa/invoices).
 * One component on purpose — a forked copy would drift away from the money
 * rules that the shared endpoints enforce. Everything role-specific is a prop
 * (`payeeKind`, `profileHref`); the data, totals and actions are identical
 * because the API derives the payee from the session, not from the caller.
 *
 * Fully native Estate (only /v2 primitives + the estate-kit + Estate form
 * fields + lucide), wired to the SAME cleaner invoice endpoints the live
 * workspace (components/cleaner/invoices-page.tsx) uses:
 *   POST /api/cleaner/invoice/preview   { startDate?, endDate?, showSpentHours,
 *                                         jobComments, jobHourOverrides,
 *                                         excludedJobIds, excludedRunIds } → data
 *   POST /api/cleaner/invoice/download  { …same payload } → PDF blob
 *   POST /api/cleaner/invoice/send      { …same payload, confirmEmail: true }
 *   GET  /api/cleaner/invoice/submissions
 *   GET  /api/me/profile-completeness   → { missing: [{ key, label }] }
 */
import { postUploadForm } from "@/lib/uploads/upload-form";
import type { PayeeAmendmentView } from "@/lib/cleaner/invoice-amend-history";
import { useEffect, useMemo, useRef, useState } from "react";
import type { OfficePayRule } from "@/lib/cleaner/invoice-started-jobs";
import { cleanerExtraText, type CleanerExtraDetail } from "@/lib/pay-adjustments/invoice-text";
import {
  Download,
  Mail,
  ReceiptText,
  RefreshCw,
  RotateCcw,
  Upload,
  X,
} from "lucide-react";
import {
  EAlert,
  EBadge,
  EButton,
  ECard,
  ECardBody,
  ECardHeader,
  ECardTitle,
  EEmptyState,
  EStatCard,
} from "@/components/v2/ui/primitives";
import { EModal } from "@/components/v2/admin/estate-kit";
import { EField, EInput, ESwitch, ETextarea } from "@/components/v2/cleaner/fields";
import {
  PayAdjustmentList,
  type PayAdjustmentListItem,
} from "@/components/v2/shared/pay-adjustment-list";
import { EvidenceThumbs, type EvidenceThumbItem } from "@/components/v2/shared/evidence-thumbs";
import { toast } from "@/hooks/use-toast";
import { InvoiceSteps, UnfinishedJobsLine, invoicePdfHref, type UnfinishedJobView } from "@/components/v2/cleaner/invoice-history-parts";
import {
  FinishJobsNotice,
  JobGroupHeading,
  PausedJobsCard,
  PausedJobAmountField,
  PausedJobsDialog,
  WorkStatePill,
  WorkSummaryLines,
  recordedTimeText,
  type InvoiceWorkGroup,
  type InvoiceWorkSummary,
  type PausedJobChoice,
} from "@/components/v2/cleaner/invoice-started-jobs";

interface InvoiceRow {
  jobId: string;
  date: string;
  jobName: string;
  property?: string;
  jobType: string;
  split: number;
  rate: number | null;
  hours: number;
  originalHours: number;
  isHoursOverridden: boolean;
  hoursChangeNote?: string;
  spentHours: number | null;
  baseAmount: number;
  approvedExtraAmount: number;
  transportAllowance: number;
  amount: number;
  comment?: string;
  /** Approved extras folded into this line (2026-11-18). */
  extraDetails?: CleanerExtraDetail[];
  /** FINISHED, or billed while unfinished for the time recorded so far. */
  workState?: InvoiceWorkGroup;
  recordedHours?: number;
  /** Base pay an earlier invoice already billed for this job. */
  alreadyPaidBase?: number;
  /** A paused job: how the office set the job to be paid. */
  officePayRule?: OfficePayRule;
  /** A paused job whose amount the payee changed: the office's figure. */
  officeBaseAmount?: number;
}

/** What is generated once the paused-jobs popup is answered. */
type PausedNextStep = "preview" | "download" | "email" | "none";

const JOB_GROUPS: InvoiceWorkGroup[] = ["FINISHED", "STARTED", "PAUSED"];

interface ExpenseRow {
  runId: string;
  date: string;
  runName: string;
  properties: string;
  amount: number;
  paymentMethod: string;
  note?: string;
}

interface ShoppingTimeRow {
  runId: string;
  date: string;
  runName: string;
  properties: string;
  minutes: number;
  hourlyRate: number;
  amount: number;
  note?: string;
}

interface InvoicePreview {
  hours: number;
  estimatedPay: number;
  /** Jobs the period window MISSED (scheduled inside, completed outside) — see lib/cleaner/invoice.ts. */
  gapJobs?: Array<{
    jobId: string;
    jobNumber: string | null;
    property: string;
    scheduledDate: string;
    completedAt: string;
  }>;
  rows: InvoiceRow[];
  /** Paused jobs in the period that are not on the invoice. */
  pausedJobs?: PausedJobChoice[];
  workSummary?: InvoiceWorkSummary;
  expenseRows?: ExpenseRow[];
  expenseTotal?: number;
  shoppingTimeRows?: ShoppingTimeRow[];
  shoppingTimeTotal?: number;
  extraLineRows?: Array<{
    id: string;
    date: string;
    description: string;
    amount: number;
    origin?: "AUTOMATIC" | "MANUAL";
    originLabel?: string;
    jobId?: string | null;
    reason?: string | null;
    relatedJob?: string | null;
  }>;
  extraLineTotal?: number;
  qaInspectionRows?: Array<{ assignmentId: string; date: string; property: string; amount: number }>;
  qaInspectionTotal?: number;
  pendingAdjustmentCount?: number;
  pendingAdjustmentAmount?: number;
}

interface Submission {
  id: string;
  /** Null on every invoice submitted before numbering existed — see the render. */
  invoiceNumber?: string | null;
  periodStart: string;
  periodEnd: string;
  hours: number;
  totalAmount: number;
  jobCount: number;
  status: string;
  createdAt: string;
  /** Set once the payee said the money arrived; confirmed only by an admin. */
  paidClaimedAt?: string | null;
  paidClaimedNote?: string | null;
  paidClaimedProofUrls?: EvidenceThumbItem[];
  /** The office sent this one back. Cleared server-side the moment the invoice
   *  moves on, so a note here always describes the CURRENT state. */
  changesRequestedAt?: string | null;
  changesRequestedNote?: string | null;
  /** The office amended this invoice after it was sent (2026-11-23); null when never. */
  amendment?: PayeeAmendmentView | null;
  amendmentCount?: number | null;
  /** Jobs billed before they were finished that are still not finished; null when unreadable. */
  unfinishedJobs?: UnfinishedJobView[] | null;
  /** Unfinished jobs the office took off this invoice. */
  heldJobCount?: number;
}

function money(value: number | null | undefined) {
  return `$${Number(value ?? 0).toFixed(2)}`;
}

/**
 * Business-timezone renderings. Both are pinned to Australia/Sydney rather than
 * the device clock: a payee travelling (or on a phone with the wrong timezone)
 * would otherwise be told the office sent their invoice back on a different day
 * than the office recorded, and reload a period a day out at either end.
 */
function sydneyStamp(iso: string) {
  return new Date(iso).toLocaleString("en-AU", {
    timeZone: "Australia/Sydney",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}
function sydneyDay(iso: string) {
  return new Date(iso).toLocaleDateString("en-AU", { timeZone: "Australia/Sydney" });
}
/** yyyy-MM-dd for a <input type="date">, in Sydney. en-CA is ISO-ordered. */
function sydneyDateInput(iso: string) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Australia/Sydney",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(iso));
}

function isoLocal(d: Date) {
  const tz = d.getTimezoneOffset() * 60000;
  return new Date(d.getTime() - tz).toISOString().slice(0, 10);
}

function presetRange(kind: "thisMonth" | "lastMonth" | "last2Weeks"): { start: string; end: string } {
  const now = new Date();
  if (kind === "thisMonth") {
    const start = new Date(now.getFullYear(), now.getMonth(), 1);
    return { start: isoLocal(start), end: isoLocal(now) };
  }
  if (kind === "lastMonth") {
    const start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const end = new Date(now.getFullYear(), now.getMonth(), 0);
    return { start: isoLocal(start), end: isoLocal(end) };
  }
  const start = new Date(now);
  start.setDate(start.getDate() - 13);
  return { start: isoLocal(start), end: isoLocal(now) };
}

type ProofAttachment = { key: string; url: string; label: string };

/**
 * Same upload path the pay-request evidence uses (POST /api/uploads/direct,
 * multipart `file` + `folder`, returns `{ key, url }`). The submissions GET
 * turns those keys back into public urls, so a key from anywhere else — a
 * presigned-only rail, say — would store fine and then render as a broken
 * thumbnail on the payee's own screen and in the approval queue.
 */
async function uploadPaymentProofFile(file: File): Promise<ProofAttachment> {
  const form = new FormData();
  form.append("file", file);
  form.append("folder", "invoice-payment-proof");
  const res = await postUploadForm(form);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? "Could not upload that file.");
  return { key: String(body.key), url: String(body.url), label: file.name };
}

export type InvoicePayeeKind = "cleaner" | "inspector";

/**
 * "Amended by the office" (2026-11-23): what the office changed on an invoice
 * the payee had sent, the original against the amended total, the office's
 * reason, and the amended invoice to download. Every amendment is listed,
 * newest first; dates in Sydney time like the rest of this list.
 */
function AmendedByOffice({ submissionId, amendment }: { submissionId: string; amendment: PayeeAmendmentView }) {
  return (
    <div className="mt-2.5 border-t border-[hsl(var(--e-warning)/0.4)] pt-2.5">
      <p className="text-[0.75rem] font-[600] uppercase tracking-[0.06em] text-[hsl(var(--e-warning))]">Amended by the office</p>
      <p className="mt-1 text-[0.8125rem]">
        You sent <span className="e-numeral">{money(amendment.originalTotal)}</span> · amended total <span className="e-numeral font-[600]">{money(amendment.amendedTotal)}</span>
      </p>
      <ol className="mt-1.5 space-y-2">
        {amendment.amendments.map((entry) => (
          <li key={entry.revision} className="text-[0.8125rem]">
            <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">Amendment {entry.revision} · {sydneyStamp(entry.at)}</p>
            <ul className="list-disc pl-5">
              {entry.changes.map((change) => <li key={change}>{change}</li>)}
            </ul>
            <p className="mt-0.5">The office&apos;s reason: {entry.reason}</p>
            {entry.note ? <p className="text-[hsl(var(--e-muted-foreground))]">Note: {entry.note}</p> : null}
          </li>
        ))}
      </ol>
      <a href={`/api/cleaner/invoice/submissions/${encodeURIComponent(submissionId)}/pdf`} className="mt-2 inline-flex min-h-11 items-center text-[0.8125rem] font-[550] text-[hsl(var(--e-primary))] underline underline-offset-2 sm:min-h-0">
        Download the amended invoice (PDF)
      </a>
    </div>
  );
}

export function InvoicesPanel({
  payeeKind = "cleaner",
  profileHref,
  initialPreset,
}: {
  /** Drives copy only. An inspector's invoice may legitimately contain no cleans. */
  payeeKind?: InvoicePayeeKind;
  /** Where "Complete profile" goes. Defaults to this payee kind's portal. */
  profileHref?: string;
  /**
   * Period to open on, from `?preset=` — how the job-level invoice shortcuts
   * hand off. They used to fire an invoice immediately from a screen with no
   * period, no preview and no exclusions; sending someone here with the range
   * already chosen keeps the one review step that catches mistakes.
   */
  initialPreset?: "thisMonth" | "lastMonth" | "last2Weeks";
} = {}) {
  const isInspector = payeeKind === "inspector";
  const resolvedProfileHref =
    profileHref ?? (isInspector ? "/v2/qa/profile" : "/v2/cleaner/profile");
  // Computed once from the preset so the panel opens on a real period instead
  // of an empty range the payee has to fill in before anything loads.
  const [startDate, setStartDate] = useState(() =>
    initialPreset ? presetRange(initialPreset).start : ""
  );
  const [endDate, setEndDate] = useState(() =>
    initialPreset ? presetRange(initialPreset).end : ""
  );
  const [showSpentHours, setShowSpentHours] = useState(true);
  // Controls whether ANY hours appear on the generated/emailed PDF. On by
  // default; turned off when the cleaner wants accounts to see amounts only.
  const [showHours, setShowHours] = useState(true);
  const [invoiceSending, setInvoiceSending] = useState(false);
  const [invoiceDownloading, setInvoiceDownloading] = useState(false);
  const [invoicePreview, setInvoicePreview] = useState<InvoicePreview | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [jobComments, setJobComments] = useState<Record<string, string>>({});
  const [excludedJobIds, setExcludedJobIds] = useState<string[]>([]);
  const [excludedRunIds, setExcludedRunIds] = useState<string[]>([]);
  const [excludedAdjustmentIds, setExcludedAdjustmentIds] = useState<string[]>([]);
  // Paused jobs are never added without the payee choosing them. `pausedAsked`
  // records that the popup was answered for this period, so it opens once
  // before a PDF is generated rather than on every button.
  const [includedPausedJobIds, setIncludedPausedJobIds] = useState<string[]>([]);
  const [pausedAsked, setPausedAsked] = useState(false);
  // The payee's own amount for a paused job they added, as typed. Empty or
  // absent means the office's figure; the server checks every amount.
  const [pausedAmountsInput, setPausedAmountsInput] = useState<Record<string, string>>({});
  const [pausedNextStep, setPausedNextStep] = useState<PausedNextStep | null>(null);
  const previewRequest = useRef(0);
  const [submissions, setSubmissions] = useState<Submission[]>([]);
  const [claimingId, setClaimingId] = useState<string | null>(null);
  const [claimTargetId, setClaimTargetId] = useState<string | null>(null);
  const [claimProofs, setClaimProofs] = useState<ProofAttachment[]>([]);
  const [uploadingProof, setUploadingProof] = useState(false);
  const [previewPdfUrl, setPreviewPdfUrl] = useState("");
  const [previewingPdf, setPreviewingPdf] = useState(false);
  const [emailReviewOpen, setEmailReviewOpen] = useState(false);
  const [jobHourOverridesInput, setJobHourOverridesInput] = useState<Record<string, string>>({});
  const [missingProfileFields, setMissingProfileFields] = useState<Array<{ key: string; label: string }>>([]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/me/profile-completeness");
        if (!res.ok) return;
        const body = await res.json();
        if (!cancelled && Array.isArray(body.missing)) setMissingProfileFields(body.missing);
      } catch {
        /* ignore */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const payableJobs = useMemo(() => invoicePreview?.rows ?? [], [invoicePreview]);
  const qaInspectionRows = useMemo(
    () => invoicePreview?.qaInspectionRows ?? [],
    [invoicePreview]
  );
  const qaInspectionCount = qaInspectionRows.length;
  // An invoice is issuable when it has ANY billable line — not only cleans. An
  // inspections-only payee (every QA inspector, and any cleaner whose period
  // held only inspections) has zero job rows yet a perfectly valid invoice, so
  // gating the preview/issue buttons on job count alone locked them out of
  // their own money.
  const hasBillableWork =
    payableJobs.length > 0 ||
    qaInspectionCount > 0 ||
    (invoicePreview?.extraLineRows?.length ?? 0) > 0 ||
    (invoicePreview?.expenseRows?.length ?? 0) > 0 ||
    (invoicePreview?.shoppingTimeRows?.length ?? 0) > 0;

  const breakdown = useMemo(() => {
    const rows = invoicePreview?.rows ?? [];
    let jobsSubtotal = 0;
    let extraPayments = 0;
    let transport = 0;
    for (const row of rows) {
      jobsSubtotal += Number(row.baseAmount ?? 0);
      extraPayments += Number(row.approvedExtraAmount ?? 0);
      transport += Number(row.transportAllowance ?? 0);
    }
    extraPayments += Number(invoicePreview?.extraLineTotal ?? 0);
    return {
      jobsSubtotal,
      extraPayments,
      transport,
      shoppingTime: Number(invoicePreview?.shoppingTimeTotal ?? 0),
    };
  }, [invoicePreview]);

  function buildInvoicePayload(pausedIds: string[] = includedPausedJobIds) {
    const cleanedComments = Object.fromEntries(
      Object.entries(jobComments)
        .map(([id, comment]) => [id, comment.trim()])
        .filter(([, comment]) => comment.length > 0)
    );
    const cleanedHourOverrides = Object.fromEntries(
      Object.entries(jobHourOverridesInput)
        .map(([id, value]) => [id, Number(value)] as const)
        .filter(([, value]) => Number.isFinite(value) && value >= 0)
    );
    // Sent for every paused job with a typed amount; the server uses only the
    // ones on this invoice and refuses an amount above the office's figure.
    const pausedJobAmounts = Object.fromEntries(
      Object.entries(pausedAmountsInput)
        .filter(([, value]) => value.trim() !== "")
        .map(([id, value]) => [id, Number(value)] as const)
        .filter(([, value]) => Number.isFinite(value))
    );

    return {
      startDate: startDate || undefined,
      endDate: endDate || undefined,
      showSpentHours,
      showHours,
      jobComments: cleanedComments,
      jobHourOverrides: cleanedHourOverrides,
      excludedJobIds,
      excludedRunIds,
      excludedAdjustmentIds,
      // This screen shows the "finish every job" notice, so it may offer
      // started jobs.
      includeStartedJobs: true,
      includedPausedJobIds: pausedIds,
      pausedJobAmounts,
    };
  }

  function removeJobFromInvoice(jobId: string) {
    setExcludedJobIds((prev) => (prev.includes(jobId) ? prev : [...prev, jobId]));
  }
  function removeRunFromInvoice(runId: string) {
    setExcludedRunIds((prev) => (prev.includes(runId) ? prev : [...prev, runId]));
  }

  async function loadInvoicePreview(pausedIds: string[] = includedPausedJobIds) {
    // Only the newest request may fill the screen: a slow answer for an
    // earlier period or choice must not replace the current one.
    const requestNumber = ++previewRequest.current;
    setLoadingPreview(true);
    const res = await fetch("/api/cleaner/invoice/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(buildInvoicePayload(pausedIds)),
    });
    const body = await res.json().catch(() => ({}));
    if (requestNumber !== previewRequest.current) return;
    setLoadingPreview(false);
    if (!res.ok) {
      toast({
        title: "Preview failed",
        description: body.error ?? "Could not load invoice preview.",
        variant: "destructive",
      });
      return;
    }

    setInvoicePreview(body);
    setJobComments((prev) => {
      const next = { ...prev };
      for (const row of body.rows ?? []) {
        if (typeof next[row.jobId] !== "string") {
          next[row.jobId] = row.comment ?? "";
        }
      }
      return next;
    });
    setJobHourOverridesInput((prev) => {
      const next = { ...prev };
      for (const row of body.rows ?? []) {
        // An unfinished job is paid on recorded time, never typed hours. Its
        // entry is dropped so a figure from while it was running is not sent
        // as a typed change once the job is finished.
        if (row.workState && row.workState !== "FINISHED") {
          delete next[row.jobId];
          continue;
        }
        if (typeof next[row.jobId] !== "string" || next[row.jobId].trim() === "") {
          next[row.jobId] = Number(row.hours ?? row.originalHours ?? 0).toFixed(2);
        }
      }
      return next;
    });
  }

  useEffect(() => {
    void loadInvoicePreview();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startDate, endDate, showSpentHours, excludedJobIds, excludedRunIds, excludedAdjustmentIds, includedPausedJobIds]);

  // A new period has its own paused jobs: the choice starts again.
  useEffect(() => {
    setIncludedPausedJobIds((prev) => (prev.length > 0 ? [] : prev));
    setPausedAmountsInput((prev) => (Object.keys(prev).length > 0 ? {} : prev));
    setPausedAsked(false);
    setPausedNextStep(null);
  }, [startDate, endDate]);

  async function loadSubmissions() {
    try {
      const res = await fetch("/api/cleaner/invoice/submissions");
      if (res.ok) setSubmissions(await res.json());
    } catch {
      /* ignore */
    }
  }
  useEffect(() => {
    void loadSubmissions();
  }, []);

  async function handleProofSelection(files: FileList | null) {
    if (!files?.length) return;
    setUploadingProof(true);
    try {
      const uploaded: ProofAttachment[] = [];
      for (const file of Array.from(files)) uploaded.push(await uploadPaymentProofFile(file));
      // The endpoint caps a claim at 5 keys; trimming here means the extras are
      // refused before the claim is sent rather than the whole claim 400ing.
      setClaimProofs((prev) => [...prev, ...uploaded].slice(0, 5));
    } catch (error: any) {
      toast({
        title: "Upload failed",
        description: error?.message ?? "Could not upload that file.",
        variant: "destructive",
      });
    } finally {
      setUploadingProof(false);
    }
  }

  /**
   * Tell the office the money arrived. This does NOT mark the invoice paid —
   * it raises a claim an admin confirms, because the record of money leaving
   * the business belongs to the business, not to the person receiving it.
   */
  async function claimPaid(id: string) {
    setClaimingId(id);
    try {
      const res = await fetch(`/api/cleaner/invoice/submissions/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: "PAID_CLAIMED",
          proofKeys: claimProofs.length ? claimProofs.map((item) => item.key) : undefined,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast({
          title: "Could not send that",
          description: body.error ?? "Please retry.",
          variant: "destructive",
        });
        return;
      }
      toast({
        title: "Thanks — the office has been told",
        description: "They'll confirm the payment against their records.",
      });
      setClaimTargetId(null);
      setClaimProofs([]);
      await loadSubmissions();
    } finally {
      setClaimingId(null);
    }
  }

  useEffect(
    () => () => {
      if (previewPdfUrl) window.URL.revokeObjectURL(previewPdfUrl);
    },
    [previewPdfUrl]
  );

  const pendingApprovalCount = Number(invoicePreview?.pendingAdjustmentCount ?? 0);
  const pendingApprovalAmount = Number(invoicePreview?.pendingAdjustmentAmount ?? 0);
  const hasPendingApprovals = pendingApprovalCount > 0;
  const hasPendingAwaitingApproval =
    Number(invoicePreview?.estimatedPay ?? 0) <= 0 && hasPendingApprovals;

  async function sendInvoice() {
    setInvoiceSending(true);
    const res = await fetch("/api/cleaner/invoice/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...buildInvoicePayload(), confirmEmail: true }),
    });
    const body = await res.json().catch(() => ({}));
    setInvoiceSending(false);
    if (!res.ok) {
      toast({ title: "Invoice failed", description: body.error ?? "Could not send invoice.", variant: "destructive" });
      return;
    }
    setEmailReviewOpen(false);
    toast({
      title: "Invoice sent",
      description: `Sent to ${body.sentTo}. Paid Hours: ${Number(body.hours ?? 0).toFixed(2)}, Est: ${money(body.estimatedPay)}`,
    });
    setExcludedJobIds([]);
    setExcludedRunIds([]);
    setIncludedPausedJobIds([]);
    setPausedAmountsInput({});
    setPausedAsked(false);
    void loadInvoicePreview([]);
    void loadSubmissions();
  }

  // Paused jobs in the period: the ones on the invoice and the ones left off.
  const pausedChoices: PausedJobChoice[] = [
    ...(invoicePreview?.rows ?? [])
      .filter((row) => row.workState === "PAUSED")
      .map((row) => ({
        jobId: row.jobId,
        date: row.date,
        property: row.property ?? row.jobName,
        jobType: row.jobType,
        recordedHours: row.recordedHours ?? 0,
        amount: row.amount,
        officePayRule: row.officePayRule,
      })),
    ...(invoicePreview?.pausedJobs ?? []),
  ];

  function runGenerate(step: PausedNextStep, pausedIds: string[]) {
    if (step === "preview") void previewInvoicePdf(pausedIds);
    if (step === "download") void downloadInvoice(pausedIds);
    if (step === "email") void openEmailPreviewFlow(pausedIds);
  }

  /** Every PDF goes through here, so the paused jobs are asked about first. */
  function startGenerate(step: Exclude<PausedNextStep, "none">) {
    if (pausedChoices.length > 0 && !pausedAsked) {
      setPausedNextStep(step);
      return;
    }
    runGenerate(step, includedPausedJobIds);
  }

  function confirmPausedJobs(jobIds: string[]) {
    const step = pausedNextStep;
    setIncludedPausedJobIds(jobIds);
    setPausedAsked(true);
    setPausedNextStep(null);
    if (step) runGenerate(step, jobIds);
  }

  function leaveOutJob(row: InvoiceRow) {
    if (row.workState === "PAUSED") {
      setIncludedPausedJobIds((prev) => prev.filter((id) => id !== row.jobId));
      setPausedAmountsInput((prev) => {
        if (!(row.jobId in prev)) return prev;
        const next = { ...prev };
        delete next[row.jobId];
        return next;
      });
      return;
    }
    removeJobFromInvoice(row.jobId);
  }

  async function previewInvoicePdf(pausedIds: string[] = includedPausedJobIds) {
    setPreviewingPdf(true);
    const res = await fetch("/api/cleaner/invoice/download", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // inline: serve the PDF with an inline disposition so it renders inside the
      // preview iframe (matches exactly what /send will email — same payload).
      body: JSON.stringify({ ...buildInvoicePayload(pausedIds), inline: true }),
    });
    setPreviewingPdf(false);
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      toast({
        title: "Preview failed",
        description: body.error ?? "Could not generate invoice PDF preview.",
        variant: "destructive",
      });
      return;
    }
    const blob = await res.blob();
    if (previewPdfUrl) window.URL.revokeObjectURL(previewPdfUrl);
    const url = window.URL.createObjectURL(blob);
    setPreviewPdfUrl(url);
    setEmailReviewOpen(true);
  }

  async function openEmailPreviewFlow(pausedIds: string[] = includedPausedJobIds) {
    if (hasPendingApprovals && !hasPendingAwaitingApproval) {
      const proceed = window.confirm(
        `You have ${pendingApprovalCount} extra payment${pendingApprovalCount === 1 ? "" : "s"} (${money(
          pendingApprovalAmount
        )}) still awaiting admin approval.\n\n` +
          `If you send this invoice now, those amounts will NOT be included. ` +
          `Cancel to review them under "Extra pay requests" first, or press OK to invoice without them.`
      );
      if (!proceed) return;
    }
    await loadInvoicePreview(pausedIds);
    await previewInvoicePdf(pausedIds);
  }

  async function downloadInvoice(pausedIds: string[] = includedPausedJobIds) {
    setInvoiceDownloading(true);
    const res = await fetch("/api/cleaner/invoice/download", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(buildInvoicePayload(pausedIds)),
    });
    setInvoiceDownloading(false);
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      toast({ title: "Download failed", description: body.error ?? "Could not download invoice PDF.", variant: "destructive" });
      return;
    }
    const blob = await res.blob();
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `cleaner-invoice-${startDate || "month-start"}-to-${endDate || "today"}.pdf`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.URL.revokeObjectURL(url);
  }

  function applyPreset(kind: "thisMonth" | "lastMonth" | "last2Weeks") {
    const range = presetRange(kind);
    setStartDate(range.start);
    setEndDate(range.end);
  }

  const workSummary = invoicePreview?.workSummary;
  // Any started or paused job in the period brings the compulsory notice.
  const hasUnfinishedWork =
    (workSummary?.started.count ?? 0) + (workSummary?.pausedAdded.count ?? 0) + (workSummary?.pausedNotAdded ?? 0) > 0;
  const expenseRows = invoicePreview?.expenseRows ?? [];
  const shoppingTimeRows = invoicePreview?.shoppingTimeRows ?? [];
  const removedCount = excludedJobIds.length + excludedRunIds.length;

  // Invoices the office handed back. Surfaced at the TOP of the page, not just
  // in the list at the bottom: this is work the payee has to redo before they
  // are paid, and the list is below several screens of period-builder they have
  // no reason to scroll past.
  const returnedInvoices = useMemo(
    () => submissions.filter((s) => s.status === "CHANGES_REQUESTED"),
    [submissions]
  );

  /** Reload the builder onto a returned invoice's period. Its jobs, adjustments
   *  and expenses were released when it was sent back, so they reappear here. */
  function loadPeriodFor(s: Submission) {
    setStartDate(sydneyDateInput(s.periodStart));
    setEndDate(sydneyDateInput(s.periodEnd));
    if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "smooth" });
  }

  return (
    <div className="space-y-6">
      {returnedInvoices.length > 0 ? (
        <EAlert
          tone="danger"
          title={
            returnedInvoices.length === 1
              ? "Your invoice was sent back — it needs a change before you're paid"
              : `${returnedInvoices.length} of your invoices were sent back and need changes`
          }
        >
          <div className="space-y-3">
            {returnedInvoices.map((s) => (
              <div
                key={`returned-${s.id}`}
                className="rounded-[var(--e-radius)] border border-[hsl(var(--e-danger)/0.35)] bg-[hsl(var(--e-surface))] p-3"
              >
                <p className="text-[0.8125rem] font-[600] text-[hsl(var(--e-foreground))]">
                  {s.invoiceNumber ? <span className="e-numeral">{s.invoiceNumber}</span> : "Your invoice"}
                  <span className="mx-1.5 text-[hsl(var(--e-text-faint))]">·</span>
                  {sydneyDay(s.periodStart)} – {sydneyDay(s.periodEnd)}
                  <span className="mx-1.5 text-[hsl(var(--e-text-faint))]">·</span>
                  {money(s.totalAmount)}
                </p>
                {/* The note is the whole reason this invoice came back. Shown in
                    full and pre-wrapped — truncating it would send the payee to
                    ring the office to read out the rest. */}
                <p className="mt-1.5 whitespace-pre-wrap text-[0.875rem] text-[hsl(var(--e-foreground))]">
                  {s.changesRequestedNote || "No reason was recorded — ask the office what to change."}
                </p>
                <p className="mt-1.5 text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
                  Sent back {s.changesRequestedAt ? sydneyStamp(s.changesRequestedAt) : "recently"}. Everything on
                  it — jobs, adjustments, inspections and shopping — is available to invoice again, so fix it
                  and email a new invoice for the same period.
                </p>
                <div className="mt-2.5">
                  <EButton size="sm" variant="outline" onClick={() => loadPeriodFor(s)}>
                    <RotateCcw className="h-3.5 w-3.5" />
                    Rebuild this period
                  </EButton>
                </div>
              </div>
            ))}
          </div>
        </EAlert>
      ) : null}

      {missingProfileFields.length > 0 ? (
        <EAlert tone="warning" title="Complete your profile before emailing an invoice">
          <p>
            Your invoice must include these details:{" "}
            {missingProfileFields.map((f) => f.label).join(", ")}.
          </p>
          <div className="mt-3">
            <EButton asChild variant="outline" size="sm">
              <a href={resolvedProfileHref}>Complete profile</a>
            </EButton>
          </div>
        </EAlert>
      ) : null}

      {/* Period selector */}
      <ECard>
        <ECardHeader>
          <ECardTitle>Choose a period</ECardTitle>
          <p className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">
            Pick a range, review {isInspector ? "your inspections" : "your paid hours"}, then
            download or email your invoice.
          </p>
        </ECardHeader>
        <ECardBody className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <EButton type="button" size="sm" variant="outline" onClick={() => applyPreset("thisMonth")}>
              This month
            </EButton>
            <EButton type="button" size="sm" variant="outline" onClick={() => applyPreset("lastMonth")}>
              Last month
            </EButton>
            <EButton type="button" size="sm" variant="outline" onClick={() => applyPreset("last2Weeks")}>
              Last 2 weeks
            </EButton>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <EField label="Start date (optional)">
              <EInput type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
            </EField>
            <EField label="End date (optional)">
              <EInput type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
            </EField>
          </div>

          <div className="space-y-3 rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] bg-[hsl(var(--e-surface-raised))] px-3 py-3">
            <p className="text-[0.6875rem] font-[600] uppercase tracking-[0.06em] text-[hsl(var(--e-muted-foreground))]">
              PDF options
            </p>
            <label className="flex items-start justify-between gap-3 text-[0.8125rem] text-[hsl(var(--e-text-secondary))]">
              <span>
                Show hours worked on the PDF
                <span className="mt-0.5 block text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
                  Off = accounts see amounts only, no hours anywhere on the invoice.
                </span>
              </span>
              <ESwitch checked={showHours} onCheckedChange={setShowHours} aria-label="Show hours worked on the PDF" />
            </label>
            <label className="flex items-start justify-between gap-3 text-[0.8125rem] text-[hsl(var(--e-text-secondary))]">
              <span>
                Show hours spent (timer)
                <span className="mt-0.5 block text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
                  Adds a separate clocked-time column{showHours ? "" : " — hidden while hours are off"}.
                </span>
              </span>
              <ESwitch
                checked={showSpentHours}
                onCheckedChange={setShowSpentHours}
                disabled={!showHours}
                aria-label="Show hours spent"
              />
            </label>
            <div className="flex justify-end border-t border-[hsl(var(--e-border))] pt-2">
              <EButton type="button" size="sm" variant="ghost" onClick={() => void loadInvoicePreview()} disabled={loadingPreview}>
                <RefreshCw className={`h-4 w-4 ${loadingPreview ? "animate-spin" : ""}`} />
                {loadingPreview ? "Refreshing…" : "Refresh preview"}
              </EButton>
            </div>
          </div>
        </ECardBody>
      </ECard>

      {/* Summary tiles */}
      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <EStatCard
          label="Total to invoice"
          value={loadingPreview && !invoicePreview ? "—" : money(invoicePreview?.estimatedPay)}
          delta={
            isInspector
              ? `${qaInspectionCount} inspection${qaInspectionCount === 1 ? "" : "s"}${
                  payableJobs.length > 0 ? ` · ${payableJobs.length} job${payableJobs.length === 1 ? "" : "s"}` : ""
                }`
              : `${payableJobs.length} job${payableJobs.length === 1 ? "" : "s"} · ${Number(invoicePreview?.hours ?? 0).toFixed(2)}h`
          }
          deltaTone="neutral"
          icon={<ReceiptText className="h-4 w-4" />}
        />
        <EStatCard label="Jobs subtotal" value={money(breakdown.jobsSubtotal)} delta="base pay" deltaTone="neutral" />
        <EStatCard label="Extra payments" value={money(breakdown.extraPayments)} delta="approved extras" deltaTone="neutral" />
        <EStatCard label="Shopping time" value={money(breakdown.shoppingTime)} delta="approved" deltaTone="neutral" />
      </section>

      {breakdown.transport > 0 ||
      Number(invoicePreview?.expenseTotal ?? 0) > 0 ||
      Number(invoicePreview?.qaInspectionTotal ?? 0) > 0 ? (
        <div className="flex flex-wrap gap-2 text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
          {/* QA inspection pay is inside "Total to invoice" but has no job line,
              so without this badge the total wouldn't reconcile on screen. */}
          {Number(invoicePreview?.qaInspectionTotal ?? 0) > 0 ? (
            <EBadge tone="info" soft>
              QA inspections: {money(invoicePreview?.qaInspectionTotal)} (
              {invoicePreview?.qaInspectionRows?.length ?? 0} listed on the invoice)
            </EBadge>
          ) : null}
          {breakdown.transport > 0 ? <EBadge tone="neutral" soft>Transport: {money(breakdown.transport)}</EBadge> : null}
          {Number(invoicePreview?.expenseTotal ?? 0) > 0 ? (
            <EBadge tone="info" soft>Shopping reimbursements: {money(invoicePreview?.expenseTotal)} (listed below)</EBadge>
          ) : null}
        </div>
      ) : null}

      {hasPendingApprovals ? (
        <EAlert
          tone={hasPendingAwaitingApproval ? "danger" : "warning"}
          title={`${pendingApprovalCount} extra payment${pendingApprovalCount === 1 ? "" : "s"} (${money(pendingApprovalAmount)}) awaiting admin approval`}
        >
          <p>
            {hasPendingAwaitingApproval
              ? "Emailing is blocked while the total is $0.00 and these are unapproved."
              : "These are NOT on this invoice yet — sending now leaves that money off."}
          </p>
        </EAlert>
      ) : null}

      {/* Per-job list */}
      <ECard>
        <ECardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <ECardTitle>{isInspector ? "Cleaning jobs in this period" : "Jobs in this period"}</ECardTitle>
            {removedCount > 0 ? (
              <button
                type="button"
                onClick={() => {
                  setExcludedJobIds([]);
                  setExcludedRunIds([]);
                }}
                className="inline-flex items-center gap-1.5 text-[0.75rem] font-[550] text-[hsl(var(--e-accent-portal))] hover:underline"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Restore {removedCount} removed item{removedCount === 1 ? "" : "s"}
              </button>
            ) : null}
          </div>
          <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
            Removed items stay available for a future invoice. Once you email this invoice, its jobs are marked invoiced and won&apos;t appear again.
          </p>
        </ECardHeader>
        <ECardBody className="space-y-3 pt-0">
          {(invoicePreview?.gapJobs?.length ?? 0) > 0 ? (
            // The window-gap fail-safe: these jobs earned pay but the period
            // rule missed them. Detection only — nothing here changes amounts;
            // it stops a job silently vanishing from someone's pay.
            <div className="rounded-[var(--e-radius)] border border-[hsl(var(--e-warning))] bg-[hsl(var(--e-warning)/0.08)] p-3 text-[0.8125rem]">
              <p className="font-semibold text-[hsl(var(--e-warning))]">
                {invoicePreview!.gapJobs!.length} completed job{invoicePreview!.gapJobs!.length === 1 ? "" : "s"} fell outside this period window
              </p>
              <p className="mt-1 text-[hsl(var(--e-muted-foreground))]">
                Scheduled inside your dates but completed after the period ended (or before it
                began), so the invoice does not include them. Adjust the date range to cover the
                completion date, or contact admin — do not assume they were paid elsewhere.
              </p>
              <ul className="mt-1.5 space-y-0.5 text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
                {invoicePreview!.gapJobs!.map((gap) => (
                  <li key={gap.jobId} className="truncate">
                    #{gap.jobNumber ?? gap.jobId.slice(0, 8)} · {gap.property} · scheduled{" "}
                    {new Date(gap.scheduledDate).toLocaleDateString("en-AU")} · completed{" "}
                    {new Date(gap.completedAt).toLocaleDateString("en-AU")}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {hasUnfinishedWork ? <FinishJobsNotice /> : null}
          {loadingPreview && !invoicePreview ? (
            <p className="text-[0.875rem] text-[hsl(var(--e-muted-foreground))]">Loading invoice preview…</p>
          ) : !invoicePreview ? (
            <p className="text-[0.875rem] text-[hsl(var(--e-muted-foreground))]">No preview available.</p>
          ) : payableJobs.length === 0 ? (
            <EEmptyState
              eyebrow={isInspector ? "None — that's normal" : "Nothing yet"}
              title={isInspector ? "No cleaning jobs" : "No payable jobs"}
              description={
                isInspector
                  ? "You have no cleaning jobs in this range — inspectors normally don't. Your inspections and adjustments are billed above and still make a complete invoice."
                  : "No payable jobs in the selected range. Try a different period."
              }
            />
          ) : (
            JOB_GROUPS.map((group) => {
              const groupRows = payableJobs.filter((row) => (row.workState ?? "FINISHED") === group);
              if (groupRows.length === 0) return null;
              const groupTotals =
                group === "FINISHED" ? workSummary?.finished : group === "STARTED" ? workSummary?.started : workSummary?.pausedAdded;
              return (
                <section key={group} className="space-y-3" aria-label={group === "FINISHED" ? "Finished jobs" : group === "STARTED" ? "Started, not finished" : "Paused jobs you added"}>
                  {hasUnfinishedWork && groupTotals ? (
                    <JobGroupHeading group={group} count={groupTotals.count} amount={groupTotals.amount} />
                  ) : null}
                  {groupRows.map((row) => {
              const unfinished = (row.workState ?? "FINISHED") !== "FINISHED";
              const overrideRaw = jobHourOverridesInput[row.jobId];
              const effectiveHours = Number(overrideRaw ?? row.hours);
              const isChanged = effectiveHours !== Number(row.originalHours);
              return (
                <div key={row.jobId} className="rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] bg-[hsl(var(--e-surface))] p-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-[0.875rem] font-[550]">{row.jobName}</p>
                      <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
                        {row.date} · {row.jobType} · Split {row.split}
                        {row.rate != null ? ` · Rate ${money(row.rate)}` : " · Rate not set"}
                      </p>
                      {unfinished ? (
                        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
                          <WorkStatePill state={row.workState ?? "FINISHED"} />
                          <span>{recordedTimeText(row.recordedHours ?? 0)} so far</span>
                        </div>
                      ) : null}
                      {Number(row.alreadyPaidBase ?? 0) > 0 ? (
                        <p className="mt-1 text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
                          {unfinished ? "Less" : "Balance of this job, less"} {money(row.alreadyPaidBase)} already on an earlier invoice.
                        </p>
                      ) : null}
                    </div>
                    <div className="flex items-start gap-2">
                      <div className="text-right">
                        <p className="e-numeral text-[0.9375rem]">{money(row.amount)}</p>
                        <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">line total</p>
                      </div>
                      {unfinished ? null : (
                      <button
                        type="button"
                        onClick={() => removeJobFromInvoice(row.jobId)}
                        title="Remove this job from the invoice"
                        aria-label="Remove this job from the invoice"
                        className="rounded-[var(--e-radius-xs)] border border-[hsl(var(--e-border))] p-1 text-[hsl(var(--e-muted-foreground))] transition-colors hover:border-[hsl(var(--e-danger)/0.4)] hover:text-[hsl(var(--e-danger))] max-sm:flex max-sm:h-11 max-sm:w-11 max-sm:items-center max-sm:justify-center"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                      )}
                    </div>
                  </div>
                  {unfinished ? (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {isInspector ? null : (
                        <EButton asChild size="sm" variant="outline">
                          <a href={`/v2/cleaner/jobs/${row.jobId}`}>Open job</a>
                        </EButton>
                      )}
                      <EButton type="button" size="sm" variant="ghost" onClick={() => leaveOutJob(row)}>
                        Leave out
                      </EButton>
                    </div>
                  ) : null}

                  <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
                    <span>Paid: {row.hours.toFixed(2)}h</span>
                    {showSpentHours ? <span>Spent: {(row.spentHours ?? 0).toFixed(2)}h</span> : null}
                    <span>Extra: {money(row.approvedExtraAmount)}</span>
                    {row.transportAllowance > 0 ? <span>Transport: {money(row.transportAllowance)}</span> : null}
                    {row.isHoursOverridden && row.hoursChangeNote ? <span>Changed: {row.hoursChangeNote}</span> : null}
                  </div>
                  {row.extraDetails && row.extraDetails.length > 0 ? (
                    <ul className="mt-1.5 space-y-0.5 text-[0.75rem]" aria-label="What this line includes">
                      <li className="text-[hsl(var(--e-muted-foreground))]">Base pay {money(row.baseAmount)}</li>
                      {row.extraDetails.map((detail) => (
                        <li key={detail.id} className="break-words">{cleanerExtraText(detail)}</li>
                      ))}
                    </ul>
                  ) : null}

                  {row.workState === "PAUSED" ? (
                    <div className="mt-3">
                      <PausedJobAmountField
                        row={row}
                        value={pausedAmountsInput[row.jobId] ?? ""}
                        disabled={loadingPreview}
                        onChange={(value) => setPausedAmountsInput((prev) => ({ ...prev, [row.jobId]: value }))}
                        onApply={() => void loadInvoicePreview()}
                      />
                    </div>
                  ) : null}

                  <div className={unfinished ? "mt-3" : "mt-3 grid gap-3 sm:grid-cols-2"}>
                    {unfinished ? null : (
                    <EField label="Paid hours override">
                      <EInput
                        type="number"
                        min="0"
                        step="0.25"
                        value={jobHourOverridesInput[row.jobId] ?? ""}
                        onChange={(e) =>
                          setJobHourOverridesInput((prev) => ({ ...prev, [row.jobId]: e.target.value }))
                        }
                      />
                      {isChanged ? (
                        <p className="text-[0.75rem] text-[hsl(var(--e-warning))]">
                          {Number(row.originalHours).toFixed(2)}h {"->"} {effectiveHours.toFixed(2)}h — tap “Refresh preview” to recalculate.
                        </p>
                      ) : null}
                    </EField>
                    )}
                    <EField label="Comment (optional)">
                      <ETextarea
                        className="min-h-[40px]"
                        placeholder="Note shown on this job line in the invoice"
                        value={jobComments[row.jobId] ?? ""}
                        onChange={(e) => setJobComments((prev) => ({ ...prev, [row.jobId]: e.target.value }))}
                      />
                    </EField>
                  </div>
                </div>
              );
                  })}
                </section>
              );
            })
          )}
          <PausedJobsCard
            count={invoicePreview?.pausedJobs?.length ?? 0}
            onChoose={() => setPausedNextStep("none")}
            disabled={loadingPreview}
          />
        </ECardBody>
      </ECard>

      {/* QA inspections — for an inspector this IS the invoice, so the lines are
          listed in full, not just summarised in the badge above. */}
      {qaInspectionCount > 0 ? (
        <ECard>
          <ECardHeader>
            <ECardTitle>QA inspections · {money(invoicePreview?.qaInspectionTotal)}</ECardTitle>
            <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
              Each completed inspection is billed once — on this invoice or a pay run, never both.
            </p>
          </ECardHeader>
          <ECardBody className="space-y-2 pt-0">
            {qaInspectionRows.map((row) => (
              <div
                key={row.assignmentId}
                className="flex items-start justify-between gap-2 rounded-[var(--e-radius)] border border-[hsl(var(--e-info)/0.3)] bg-[hsl(var(--e-info)/0.08)] p-3"
              >
                <div className="min-w-0">
                  <p className="truncate text-[0.875rem] font-[550]">{row.property}</p>
                  <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">{row.date}</p>
                </div>
                <span className="e-numeral shrink-0 text-[0.9375rem]">{money(row.amount)}</span>
              </div>
            ))}
          </ECardBody>
        </ECard>
      ) : null}

      {/* Shopping reimbursements */}
      {expenseRows.length > 0 ? (
        <ECard>
          <ECardHeader>
            <ECardTitle>Shopping reimbursements · {money(invoicePreview?.expenseTotal)}</ECardTitle>
          </ECardHeader>
          <ECardBody className="space-y-2 pt-0">
            {expenseRows.map((row) => (
              <div key={row.runId} className="rounded-[var(--e-radius)] border border-[hsl(var(--e-success)/0.4)] bg-[hsl(var(--e-success)/0.08)] p-3">
                <div className="flex items-start justify-between gap-2">
                  <p className="text-[0.875rem] font-[550]">{row.runName}</p>
                  <div className="flex items-center gap-2">
                    <span className="e-numeral text-[0.9375rem]">{money(row.amount)}</span>
                    <button
                      type="button"
                      onClick={() => removeRunFromInvoice(row.runId)}
                      title="Remove from invoice"
                      aria-label="Remove from invoice"
                      className="rounded-[var(--e-radius-xs)] border border-[hsl(var(--e-border))] p-1 text-[hsl(var(--e-muted-foreground))] transition-colors hover:border-[hsl(var(--e-danger)/0.4)] hover:text-[hsl(var(--e-danger))] max-sm:flex max-sm:h-11 max-sm:w-11 max-sm:items-center max-sm:justify-center"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
                  {row.date} · {row.properties} · {row.paymentMethod}
                </p>
                {row.note ? <p className="mt-1 text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">{row.note}</p> : null}
              </div>
            ))}
          </ECardBody>
        </ECard>
      ) : null}

      {/* Shopping time */}
      {shoppingTimeRows.length > 0 ? (
        <ECard>
          <ECardHeader>
            <ECardTitle>Shopping time · {money(invoicePreview?.shoppingTimeTotal)}</ECardTitle>
          </ECardHeader>
          <ECardBody className="space-y-2 pt-0">
            {shoppingTimeRows.map((row) => (
              <div key={`time-${row.runId}`} className="rounded-[var(--e-radius)] border border-[hsl(var(--e-info)/0.3)] bg-[hsl(var(--e-info)/0.08)] p-3">
                <div className="flex items-start justify-between gap-2">
                  <p className="text-[0.875rem] font-[550]">{row.runName}</p>
                  <div className="flex items-center gap-2">
                    <span className="e-numeral text-[0.9375rem]">{money(row.amount)}</span>
                    <button
                      type="button"
                      onClick={() => removeRunFromInvoice(row.runId)}
                      title="Remove from invoice"
                      aria-label="Remove from invoice"
                      className="rounded-[var(--e-radius-xs)] border border-[hsl(var(--e-border))] p-1 text-[hsl(var(--e-muted-foreground))] transition-colors hover:border-[hsl(var(--e-danger)/0.4)] hover:text-[hsl(var(--e-danger))] max-sm:flex max-sm:h-11 max-sm:w-11 max-sm:items-center max-sm:justify-center"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
                  {row.date} · {row.properties} · {row.minutes} min · Rate {money(row.hourlyRate)}
                </p>
                {row.note ? <p className="mt-1 text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">{row.note}</p> : null}
              </div>
            ))}
          </ECardBody>
        </ECard>
      ) : null}

      {/* Adjustments carried onto this invoice as their own lines (approved
          extras/deductions with no job line here). Shown via the SHARED
          pay-adjustment display so origin + reason read identically to the
          admin job pay card; read-only for the payee, with a link to the pay
          page where each one is explained in full. */}
      {(invoicePreview?.extraLineRows?.length ?? 0) > 0 ? (
        <ECard>
          <ECardHeader>
            <ECardTitle>Adjustments on this invoice · {money(invoicePreview?.extraLineTotal)}</ECardTitle>
            <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
              Approved pay adjustments billed as their own lines — automatic (rework, rectification,
              bonuses) or manual. Each is settled exactly once.
            </p>
          </ECardHeader>
          <ECardBody className="pt-0">
            <PayAdjustmentList
              variant="self"
              detailsHref={isInspector ? "/v2/qa/pay" : "/v2/cleaner/pay-requests"}
              items={(invoicePreview?.extraLineRows ?? []).map(
                (row): PayAdjustmentListItem => ({
                  id: row.id,
                  amount: Number(row.amount ?? 0),
                  kind: row.origin === "AUTOMATIC" ? "AUTOMATIC" : "MANUAL",
                  title: row.description,
                  // A money-back line names the job it relates to (2026-11-18).
                  reason: [row.relatedJob, row.reason].filter(Boolean).join(" · ") || null,
                  origin: row.origin ?? "MANUAL",
                  originLabel: row.originLabel ?? "Manual",
                  status: "APPROVED",
                  createdAt: null,
                  decidedAt: null,
                  decidedBy: null,
                  settled: null,
                  editable: false,
                })
              )}
            />
            {/*
              Removing an adjustment takes it off THIS invoice only. It is never
              stamped as settled, so it stays owed and lands on the next one —
              which is why this is a removal and not a write-off.
            */}
            <div className="mt-3 flex flex-wrap gap-2 border-t border-[hsl(var(--e-border))] pt-3">
              {(invoicePreview?.extraLineRows ?? []).map((row) => (
                <EButton
                  key={`drop-${row.id}`}
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    setExcludedAdjustmentIds((prev) =>
                      prev.includes(row.id) ? prev : [...prev, row.id]
                    )
                  }
                >
                  Remove · {row.description}
                </EButton>
              ))}
            </div>
          </ECardBody>
        </ECard>
      ) : null}

      {excludedAdjustmentIds.length > 0 ? (
        <ECard>
          <ECardBody className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">
              {excludedAdjustmentIds.length} adjustment
              {excludedAdjustmentIds.length === 1 ? "" : "s"} removed from this invoice — still owed,
              and will appear on your next one.
            </p>
            <EButton size="sm" variant="outline" onClick={() => setExcludedAdjustmentIds([])}>
              Put them back
            </EButton>
          </ECardBody>
        </ECard>
      ) : null}

      {/* Actions — step 3: preview, then download or issue */}
      <ECard>
        <ECardHeader>
          <ECardTitle>Preview &amp; issue</ECardTitle>
          <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
            Preview the exact PDF{showHours ? "" : " (hours hidden)"}, then download it or email it to accounts.
          </p>
        </ECardHeader>
        <ECardBody className="space-y-2 pt-0">
          {hasUnfinishedWork && workSummary ? (
            <WorkSummaryLines summary={workSummary} total={Number(invoicePreview?.estimatedPay ?? 0)} />
          ) : null}
          <EButton
            onClick={() => startGenerate("preview")}
            disabled={previewingPdf || loadingPreview || !hasBillableWork}
            variant="outline"
            className="w-full"
          >
            <ReceiptText className="h-4 w-4" />
            {previewingPdf ? "Opening preview…" : "Preview PDF"}
          </EButton>
          <div className="grid gap-2 sm:grid-cols-2">
            <EButton onClick={() => startGenerate("download")} disabled={invoiceDownloading} variant="outline" className="w-full">
              <Download className="h-4 w-4" />
              {invoiceDownloading ? "Generating…" : "Download invoice PDF"}
            </EButton>
            <EButton
              onClick={() => startGenerate("email")}
              disabled={invoiceSending || previewingPdf || hasPendingAwaitingApproval || missingProfileFields.length > 0}
              variant="gold"
              className="w-full"
            >
              <Mail className="h-4 w-4" />
              {previewingPdf ? "Opening preview…" : invoiceSending ? "Sending…" : "Email invoice to accounts"}
            </EButton>
          </div>
          <EButton onClick={() => void loadInvoicePreview()} variant="ghost" className="w-full text-[0.75rem]">
            Refresh totals
          </EButton>
        </ECardBody>
      </ECard>

      {/* My submitted invoices */}
      {submissions.length > 0 ? (
        <ECard>
          <ECardHeader>
            <ECardTitle>My submitted invoices</ECardTitle>
          </ECardHeader>
          <ECardBody className="space-y-2 pt-0">
            {submissions.map((s) => {
              const needsChanges = s.status === "CHANGES_REQUESTED";
              const label =
                s.status === "PAID"
                  ? "Paid"
                  : needsChanges
                    ? "Needs changes"
                    : s.status === "PAID_CLAIMED"
                      ? "Awaiting confirmation"
                      : s.status === "APPROVED"
                        ? "Approved — awaiting payment"
                        : s.status === "XERO_PUSHED" || s.status === "XERO_EXPORTING"
                          ? "Processing"
                          : s.status === "VOID"
                            ? "Reversed"
                            : "Submitted";
              // Danger, not warning: every other state here is the office working
              // through it. This one is the only one that is waiting on the payee.
              const tone: "success" | "info" | "warning" | "danger" = needsChanges
                ? "danger"
                : s.status === "PAID"
                  ? "success"
                  : s.status === "XERO_PUSHED" || s.status === "APPROVED"
                    ? "info"
                    : "warning";
              // Only the payee's own unconfirmed invoices can be claimed. PAID
              // is already settled by the office, and a second claim on an
              // existing one would just be noise in the approval queue.
              const canClaimPaid = s.status === "SUBMITTED" || s.status === "APPROVED" || s.status === "XERO_PUSHED";
              return (
                <div
                  key={s.id}
                  className={
                    needsChanges
                      ? "rounded-[var(--e-radius)] border-2 border-[hsl(var(--e-danger)/0.55)] bg-[hsl(var(--e-danger)/0.06)] p-3"
                      : "rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] p-3"
                  }
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      {/* Older submissions genuinely have no number — numbering
                          started after they were sent, and inventing one would
                          put a reference on a document that never carried it.
                          Said out loud so it does not read as a broken field. */}
                      <p className="text-[0.875rem] font-[550]">
                        {s.invoiceNumber ? (
                          <span className="e-numeral">{s.invoiceNumber}</span>
                        ) : (
                          <span className="font-normal text-[hsl(var(--e-text-faint))]">Not numbered</span>
                        )}
                        <span className="mx-1.5 text-[hsl(var(--e-text-faint))]">·</span>
                        {sydneyDay(s.periodStart)} – {sydneyDay(s.periodEnd)}
                      </p>
                      <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
                        {s.jobCount} job{s.jobCount === 1 ? "" : "s"} · {Number(s.hours ?? 0).toFixed(1)}h · submitted{" "}
                        {sydneyDay(s.createdAt)}
                      </p>
                    </div>
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <span className="e-numeral text-[0.9375rem]">{money(s.totalAmount)}</span>
                      <EBadge tone={tone} soft>{label}</EBadge>
                      <EButton asChild size="sm" variant="ghost">
                        <a href={invoicePdfHref(s.id)} target="_blank" rel="noreferrer" aria-label={`View PDF of invoice ${s.invoiceNumber ?? "not numbered"}`}>
                          View PDF
                        </a>
                      </EButton>
                      {canClaimPaid ? (
                        <EButton
                          size="sm"
                          variant="ghost"
                          disabled={claimingId === s.id}
                          onClick={() => {
                            setClaimProofs([]);
                            setClaimTargetId(s.id);
                          }}
                        >
                          {claimingId === s.id ? "Sending…" : "I've been paid"}
                        </EButton>
                      ) : null}
                    </div>
                  </div>
                  <InvoiceSteps invoice={s} />
                  <UnfinishedJobsLine jobs={needsChanges || s.status === "VOID" ? undefined : s.unfinishedJobs} heldJobCount={s.heldJobCount} canOpenJobs={!isInspector} />
                  {/* Repeated here, not only in the banner above: this list is
                      what a payee scrolls back to weeks later, and a row that
                      just says "Needs changes" tells them nothing about which. */}
                  {needsChanges ? (
                    <div className="mt-2.5 border-t border-[hsl(var(--e-danger)/0.3)] pt-2.5">
                      <p className="text-[0.75rem] font-[600] uppercase tracking-[0.06em] text-[hsl(var(--e-danger))]">
                        What the office asked you to change
                      </p>
                      <p className="mt-1 whitespace-pre-wrap text-[0.8125rem] text-[hsl(var(--e-foreground))]">
                        {s.changesRequestedNote || "No reason was recorded — ask the office what to change."}
                      </p>
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <EButton size="sm" variant="outline" onClick={() => loadPeriodFor(s)}>
                          <RotateCcw className="h-3.5 w-3.5" />
                          Fix and send again
                        </EButton>
                        <span className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
                          {s.changesRequestedAt ? `Sent back ${sydneyStamp(s.changesRequestedAt)} · ` : ""}
                          its work is billable again
                        </span>
                      </div>
                    </div>
                  ) : null}
                  {s.amendment ? <AmendedByOffice submissionId={s.id} amendment={s.amendment} /> : null}
                  {/* What the payee sent with their claim, shown back to them so
                      a claim waiting on the office still explains itself. */}
                  {s.paidClaimedNote || (s.paidClaimedProofUrls?.length ?? 0) > 0 ? (
                    <div className="mt-2.5 border-t border-[hsl(var(--e-border))] pt-2.5">
                      {s.paidClaimedNote ? (
                        <p className="mb-2 text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
                          Your note: “{s.paidClaimedNote}”
                        </p>
                      ) : null}
                      <EvidenceThumbs
                        items={s.paidClaimedProofUrls ?? []}
                        alt="Payment proof you attached"
                        docLabel="Open receipt"
                      />
                    </div>
                  ) : null}
                </div>
              );
            })}
          </ECardBody>
        </ECard>
      ) : null}

      {/* Payment claim modal — the claim is what the office reviews, so the
          receipt has to travel with it. Sending is never blocked on an
          attachment: a payee who was paid in cash has nothing to screenshot. */}
      <EModal
        open={claimTargetId !== null}
        onClose={() => setClaimTargetId(null)}
        title="Tell the office you've been paid"
        eyebrow="Payment claim"
      >
        <div className="space-y-4">
          <p className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">
            This raises a claim for an admin to confirm against their records — it does not mark the
            invoice paid.
          </p>

          <div className="space-y-2 rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] p-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className="text-[0.875rem] font-[550]">Payment proof (optional)</p>
                <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
                  Bank receipt or transfer screenshot — up to 5.
                </p>
              </div>
              <label className="inline-flex cursor-pointer items-center gap-2 rounded-[var(--e-radius-sm)] border border-[hsl(var(--e-border-strong))] px-3 py-2 text-[0.75rem] font-[550] hover:bg-[hsl(var(--e-muted))]">
                <Upload className="h-3.5 w-3.5" />
                {uploadingProof ? "Uploading…" : "Attach proof"}
                <input
                  type="file"
                  accept="image/*,application/pdf"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    void handleProofSelection(e.target.files);
                    e.currentTarget.value = "";
                  }}
                />
              </label>
            </div>
            {claimProofs.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {claimProofs.map((proof, i) => (
                  <div
                    key={proof.key}
                    className="relative h-16 w-16 overflow-hidden rounded-[var(--e-radius-sm)] border border-[hsl(var(--e-border-strong))]"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={proof.url} alt={proof.label} className="h-full w-full object-cover" />
                    <button
                      type="button"
                      aria-label="Remove attachment"
                      onClick={() => setClaimProofs((prev) => prev.filter((_, idx) => idx !== i))}
                      className="absolute right-0 top-0 flex h-5 w-5 items-center justify-center bg-[hsl(var(--e-danger))] text-[hsl(var(--e-danger-foreground))]"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">Nothing attached yet.</p>
            )}
          </div>

          <div className="grid gap-2 sm:grid-cols-2">
            <EButton variant="outline" onClick={() => setClaimTargetId(null)}>
              Cancel
            </EButton>
            <EButton
              variant="gold"
              disabled={uploadingProof || claimingId !== null}
              onClick={() => {
                if (claimTargetId) void claimPaid(claimTargetId);
              }}
            >
              {claimingId ? "Sending…" : "Send claim"}
            </EButton>
          </div>
        </div>
      </EModal>

      <PausedJobsDialog
        open={pausedNextStep !== null}
        jobs={pausedChoices}
        addedIds={includedPausedJobIds}
        currentTotal={Number(invoicePreview?.estimatedPay ?? 0)}
        payload={buildInvoicePayload([])}
        willGenerate={pausedNextStep !== null && pausedNextStep !== "none"}
        onConfirm={confirmPausedJobs}
        onClose={() => setPausedNextStep(null)}
      />

      {/* Email review modal */}
      <EModal open={emailReviewOpen} onClose={() => setEmailReviewOpen(false)} title="Review invoice PDF" eyebrow="Before you send" size="xl">
        <div className="space-y-4">
          {previewPdfUrl ? (
            <>
              <iframe
                src={previewPdfUrl}
                title="Invoice PDF preview"
                className="hidden h-[70vh] w-full rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] sm:block"
              />
              <div className="rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] bg-[hsl(var(--e-surface-raised))] p-4 text-center sm:hidden">
                <p className="mb-3 text-[0.875rem] text-[hsl(var(--e-muted-foreground))]">
                  Your invoice PDF is ready. Tap below to open it in your phone&apos;s PDF viewer.
                </p>
                <EButton asChild variant="outline" className="w-full">
                  <a href={previewPdfUrl} target="_blank" rel="noreferrer">Open PDF</a>
                </EButton>
              </div>
              <a
                href={previewPdfUrl}
                target="_blank"
                rel="noreferrer"
                className="block text-center text-[0.75rem] text-[hsl(var(--e-text-faint))] underline"
              >
                Open PDF in a new tab
              </a>
            </>
          ) : (
            <p className="text-[0.875rem] text-[hsl(var(--e-muted-foreground))]">No preview available.</p>
          )}
          <div className="grid gap-2 sm:grid-cols-2">
            <EButton variant="outline" onClick={() => setEmailReviewOpen(false)}>
              Back to edit
            </EButton>
            <EButton variant="gold" onClick={() => void sendInvoice()} disabled={invoiceSending || hasPendingAwaitingApproval}>
              {invoiceSending ? "Emailing…" : "Approve and email"}
            </EButton>
          </div>
        </div>
      </EModal>
    </div>
  );
}

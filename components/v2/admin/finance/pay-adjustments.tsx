"use client";

import { useRestorableState } from "@/hooks/use-restorable-state";
import { PayRequestDetails } from "@/components/v2/shared/pay-request-details";

/**
 * ESTATE pay adjustments — v2-native rebuild of the v1 PayRequestsWorkspace core.
 * Same API surface:
 *   list     → GET    /api/admin/pay-adjustments
 *   review   → PATCH  /api/admin/pay-adjustments/[id]   { status: APPROVED|REJECTED|PENDING, approvedAmount?, adminNote? }
 *   edit     → PATCH  /api/admin/pay-adjustments/[id]   { type, title?, adminNote?, requestedAmount? | requestedHours/requestedRate }
 *   link     → PATCH  /api/admin/pay-adjustments/[id]   { title?, propertyId: id|null }
 *   add      → POST   /api/admin/pay-adjustments        { cleanerId, amount, title, note?, jobNumber?, autoApprove? }
 *   delete   → DELETE /api/admin/pay-adjustments/[id]
 *   escalate → POST   /api/admin/pay-adjustments/[id]/send-to-client { amount, title, description?, currency }
 *   recall   → DELETE /api/admin/pay-adjustments/[id]/send-to-client
 */
import Link from "next/link";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { format } from "date-fns";
import { cleanerPayFieldDefault, cleanerRequestedAmount, clientChargeView } from "@/lib/payroll/cleaner-pay-amount";
import { BadgeDollarSign, Eye, FileText, Link2, Pencil, Plus, RefreshCw, Send, Undo2 } from "lucide-react";
import { toast } from "@/hooks/use-toast";
import { EBadge, EButton, ECard, EEmptyState } from "@/components/v2/ui/primitives";
import { ERowMenu, type ERowMenuItem } from "@/components/v2/ui/row-menu";
import { useIsPhone } from "@/components/v2/ui/use-phone";
import {
  clientBillingOutcomeText,
  matchesBillingFilter,
  type ClientBillingOutcomeLike,
  type ExtraBillingFilter,
  type ExtraBillingKey,
  type ExtraBillingSummary,
} from "@/lib/pay-adjustments/billing-summary";
import {
  adjustmentSettlement,
  deriveAdjustmentOrigin,
} from "@/lib/finance/job-pay-summary";
import {
  EConfirmModal,
  EField,
  EInput,
  EModal,
  ESelect,
  ESwitch,
  ETextarea,
} from "@/components/v2/admin/estate-kit";

type PayStatus = "PENDING" | "APPROVED" | "REJECTED";

type PayAdjustmentRow = {
  id: string;
  scope: "JOB" | "PROPERTY" | "STANDALONE";
  title: string | null;
  status: PayStatus;
  type: "HOURLY" | "FIXED";
  requestedHours: number | null;
  requestedRate: number | null;
  requestedAmount: number;
  cleanerRequestedAmount?: number;
  clientRequestedAmount?: number | null;
  primaryDisplayAmount?: number;
  approvedAmount: number | null;
  cleanerNote: string | null;
  adminNote: string | null;
  requestedAt: string;
  cleaner: { id: string; name: string | null; email: string };
  job: {
    id: string;
    jobNumber: string | null;
    jobType: string;
    scheduledDate: string;
    property: { id: string; name: string; suburb: string; clientId?: string | null };
  } | null;
  reviewedAt?: string | null;
  reviewedBy?: { id: string; name: string | null; email: string } | null;
  billToClient?: boolean;
  clientAmount?: number | null;
  /** Where the client billing stands (lib/pay-adjustments/billing-summary.ts). */
  clientBilling?: ExtraBillingSummary;
  /** The bill-to-client choice an approval starts from. */
  clientBillingDefault?: boolean;
  property?: { id: string; name: string; suburb: string | null } | null;
  // Which amount `primaryDisplayAmount` reflects — set server-side by
  // normalizePayAdjustmentAmounts so the label always matches the number.
  primaryDisplayAmountSource?: "CLEANER_REQUESTED" | "CLIENT_REQUESTED";
  // Receipt/evidence photos the cleaner uploaded with the request. The list
  // API resolves S3 keys to public URLs (publicUrl in lib/s3) — same
  // mechanism v1's workspace renders, so no extra fetch is needed here.
  attachmentUrls?: Array<{ key: string; url: string }>;
  // Latest linked client-approval record (source: pay_adjustment), when the
  // request has been escalated to the client portal.
  clientApproval?: {
    id: string;
    status: "PENDING" | "APPROVED" | "DECLINED" | "CANCELLED" | "EXPIRED" | string;
    amount?: number;
    counterAmount?: number | null;
    currency?: string;
    title?: string;
    requestedAt?: string;
    respondedAt?: string | null;
  } | null;
};

type Cleaner = { id: string; name: string | null; email: string };
type PropertyOption = {
  id: string;
  name: string;
  suburb?: string | null;
  client?: { id: string; name: string } | null;
};

const STATUS_TONE: Record<PayStatus, "warning" | "success" | "danger"> = {
  PENDING: "warning",
  APPROVED: "success",
  REJECTED: "danger",
};

const money = (v: number | null | undefined) => `$${Number(v ?? 0).toFixed(2)}`;

const BILLING_TONE: Record<ExtraBillingKey, "success" | "info" | "warning" | "neutral"> = {
  ON_INVOICE: "success",
  ON_DRAFT: "info",
  WAITING: "info",
  NOT_CHARGED: "warning",
  NOT_APPROVED: "neutral",
};

const BILLING_FILTERS: Array<{ value: ExtraBillingFilter; label: string }> = [
  { value: "ALL", label: "Any client billing" },
  { value: "BILLED", label: "On a client invoice" },
  { value: "WAITING", label: "Waiting for an invoice" },
  { value: "NOT_CHARGED", label: "Not charged to client" },
];

/** Case-insensitive search over what the office knows a request by. */
function matchesSearch(row: PayAdjustmentRow, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const haystack = [
    row.title,
    row.cleaner?.name,
    row.cleaner?.email,
    row.job?.jobNumber,
    row.job?.property?.name,
    row.property?.name,
    row.cleanerNote,
    row.adminNote,
  ];
  return haystack.some((value) => typeof value === "string" && value.toLowerCase().includes(needle));
}

/** Whether the property behind this request has a client to bill. */
function hasClient(row: PayAdjustmentRow): boolean {
  return Boolean(row.job?.property?.clientId ?? (row.property as { clientId?: string | null } | null | undefined)?.clientId);
}

/**
 * The cleaner's requested amount — the default for the cleaner pay field
 * (owner rule 2026-11-13). The client charge is shown beside it, read only,
 * and never used for the cleaner's pay.
 */
function primaryAmount(row: PayAdjustmentRow): number {
  return Number(cleanerRequestedAmount(row) ?? 0);
}

function dateSafe(value: string | null | undefined): string {
  if (!value) return "—";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "—" : format(parsed, "dd MMM yyyy");
}

function dateTimeSafe(value: string | null | undefined): string {
  if (!value) return "—";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "—" : format(parsed, "dd MMM yyyy HH:mm");
}

// Documents (receipt PDFs etc.) link out; everything else is shown as an
// image thumbnail. Unknown extensions default to image — same heuristic as
// the shared MediaGallery v1 uses, so behaviour matches across versions.
const ATTACHMENT_DOC_EXT = ["pdf", "doc", "docx", "xls", "xlsx", "csv", "zip"];

function isDocumentAttachment(url: string): boolean {
  const clean = url.split("?")[0].split("#")[0];
  const match = /\.([a-z0-9]+)$/i.exec(clean);
  return match ? ATTACHMENT_DOC_EXT.includes(match[1].toLowerCase()) : false;
}

// Labelled tile used throughout the detail modal — one shared shape so the
// v1 dialog's "label over value" boxes translate consistently to Estate.
function DetailTile({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] p-3">
      <p className="mb-1 text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">{label}</p>
      {children}
    </div>
  );
}

type PhoneRowHandlers = {
  details: () => void;
  reopen: () => void;
  edit: () => void;
  link: () => void;
  recall: () => void;
  send: () => void;
  charge: () => void;
  remove: () => void;
};

/** Phones: the row's secondary actions, the same buttons the desktop row shows. */
function phoneRowMenu(row: PayAdjustmentRow, settled: boolean, on: PhoneRowHandlers): ERowMenuItem[] {
  const items: ERowMenuItem[] = [{ key: "details", label: `Details${(row.attachmentUrls?.length ?? 0) > 0 ? ` · ${row.attachmentUrls?.length} receipts` : ""}`, onSelect: on.details }];
  if (!settled && row.status !== "PENDING") items.push({ key: "reopen", label: "Reopen", onSelect: on.reopen });
  if (row.clientBilling?.canCharge) items.push({ key: "charge", label: "Charge client…", onSelect: on.charge });
  items.push({ key: "edit", label: "Edit", onSelect: on.edit });
  items.push({ key: "link", label: "Link to a property", onSelect: on.link });
  items.push(row.clientApproval?.status === "PENDING"
    ? { key: "recall", label: "Recall client", onSelect: on.recall }
    : { key: "send", label: "Send to client", onSelect: on.send });
  if (row.status !== "APPROVED") items.push({ key: "delete", label: "Delete", danger: true, separated: true, onSelect: on.remove });
  return items;
}

/** `initialSearch` comes from `?q=` (the job page's "All extras" link) and opens every status. */
export function EstatePayAdjustments({ initialSearch }: { initialSearch?: string } = {}) {
  // Phones (below 640px): each row keeps Approve… / Reject… on the card and
  // moves Details, Edit, Link, client approval, Reopen and Delete into ⋯.
  const phone = useIsPhone();
  const [rows, setRows] = useState<PayAdjustmentRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [search, setSearch] = useState(initialSearch?.trim() ?? "");
  const [billingFilter, setBillingFilter] = useRestorableState<ExtraBillingFilter>("pay-adjustments:billing", "ALL");
  const [tab, setTab] = useRestorableState<"PENDING" | "APPROVED" | "REJECTED" | "ALL">("pay-adjustments:tab", "PENDING");
  // A deep link to one job's extras shows them at every status.
  useEffect(() => {
    if (!initialSearch?.trim()) return;
    setTab("ALL");
    setBillingFilter("ALL");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialSearch]);
  const [cleaners, setCleaners] = useState<Cleaner[]>([]);

  // Detail modal — the full v1 detail set (amount trail, notes, property,
  // client-approval history, receipt attachments) so admins never approve blind.
  const [detailFor, setDetailFor] = useState<PayAdjustmentRow | null>(null);

  // Review modal
  const [reviewing, setReviewing] = useState<PayAdjustmentRow | null>(null);
  const [reviewAction, setReviewAction] = useState<"APPROVED" | "REJECTED">("APPROVED");
  const [approvedAmount, setApprovedAmount] = useState("");
  const [adminNote, setAdminNote] = useState("");
  const [reviewBillClient, setReviewBillClient] = useState(false);
  const [reviewClientAmount, setReviewClientAmount] = useState("");
  const [reviewSaving, setReviewSaving] = useState(false);

  // Charge an approved extra to the client (PATCH { billToClient, clientAmount }).
  const [chargeFor, setChargeFor] = useState<PayAdjustmentRow | null>(null);
  const [chargeAmount, setChargeAmount] = useState("");
  const [charging, setCharging] = useState(false);

  // Add payment modal
  const [addOpen, setAddOpen] = useState(false);
  const [addCleanerId, setAddCleanerId] = useState("");
  const [addTitle, setAddTitle] = useState("");
  const [addAmount, setAddAmount] = useState("");
  const [addNote, setAddNote] = useState("");
  const [addJobNumber, setAddJobNumber] = useState("");
  const [addAutoApprove, setAddAutoApprove] = useState(true);
  const [addBillClient, setAddBillClient] = useState(true);
  const [addSaving, setAddSaving] = useState(false);

  // Reverse / delete
  const [reverseFor, setReverseFor] = useState<PayAdjustmentRow | null>(null);
  const [reversing, setReversing] = useState(false);
  const [deleteFor, setDeleteFor] = useState<PayAdjustmentRow | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Edit request (title / amount / hours+rate / note) — same PATCH as v1.
  const [editFor, setEditFor] = useState<PayAdjustmentRow | null>(null);
  const [editType, setEditType] = useState<"FIXED" | "HOURLY">("FIXED");
  const [editTitle, setEditTitle] = useState("");
  const [editHours, setEditHours] = useState("");
  const [editRate, setEditRate] = useState("");
  const [editAmount, setEditAmount] = useState("");
  const [editNote, setEditNote] = useState("");
  const [editSaving, setEditSaving] = useState(false);

  // Link to property — same PATCH { title?, propertyId } as v1.
  const [properties, setProperties] = useState<PropertyOption[]>([]);
  const [linkFor, setLinkFor] = useState<PayAdjustmentRow | null>(null);
  const [linkPropertyId, setLinkPropertyId] = useState("__none__");
  const [linkTitle, setLinkTitle] = useState("");
  const [linkSaving, setLinkSaving] = useState(false);

  // Send-to-client escalation + recall.
  const [sendFor, setSendFor] = useState<PayAdjustmentRow | null>(null);
  const [sendAmount, setSendAmount] = useState("");
  const [sendTitle, setSendTitle] = useState("");
  const [sendDescription, setSendDescription] = useState("");
  const [sending, setSending] = useState(false);
  const [recallFor, setRecallFor] = useState<PayAdjustmentRow | null>(null);
  const [recalling, setRecalling] = useState(false);

  async function load() {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch("/api/admin/pay-adjustments", { cache: "no-store" });
      const body = await res.json().catch(() => null);
      if (!res.ok || !Array.isArray(body)) {
        throw new Error((body && typeof body.error === "string" && body.error) || "Pay adjustments could not be loaded.");
      }
      setRows(body);
    } catch (err: any) {
      // Keep the last good list; say it could not be refreshed.
      setLoadError(err?.message ?? "Pay adjustments could not be loaded.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    fetch("/api/admin/users?role=CLEANER", { cache: "no-store" })
      .then((res) => res.json().catch(() => []))
      .then((body) => setCleaners(Array.isArray(body) ? body : []))
      .catch(() => setCleaners([]));
  }, []);

  const filtered = useMemo(
    () =>
      rows.filter((row) => {
        if (tab !== "ALL" && row.status !== tab) return false;
        if (billingFilter !== "ALL" && (!row.clientBilling || !matchesBillingFilter(row.clientBilling.key, billingFilter))) return false;
        return matchesSearch(row, search);
      }),
    [rows, tab, billingFilter, search]
  );
  const notChargedCount = useMemo(
    () => rows.filter((row) => row.clientBilling?.key === "NOT_CHARGED" && row.clientBilling.canCharge).length,
    [rows]
  );
  const pendingCount = useMemo(() => rows.filter((row) => row.status === "PENDING").length, [rows]);

  function openReview(row: PayAdjustmentRow, action: "APPROVED" | "REJECTED") {
    setReviewing(row);
    setReviewAction(action);
    setApprovedAmount(cleanerPayFieldDefault(row));
    setAdminNote("");
    setReviewBillClient(hasClient(row) && Boolean(row.clientBillingDefault));
    setReviewClientAmount(row.clientAmount != null ? String(row.clientAmount) : "");
  }

  function openCharge(row: PayAdjustmentRow) {
    setChargeFor(row);
    const fallback = row.clientAmount ?? row.approvedAmount ?? primaryAmount(row);
    setChargeAmount(fallback != null && Number(fallback) > 0 ? String(fallback) : "");
  }

  async function submitCharge() {
    if (!chargeFor) return;
    const amount = Number(chargeAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      toast({ title: "Enter the amount to charge the client.", variant: "destructive" });
      return;
    }
    setCharging(true);
    try {
      const res = await fetch(`/api/admin/pay-adjustments/${chargeFor.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ billToClient: true, clientAmount: amount }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? "Could not charge the client.");
      toast({
        title: "Charged to the client",
        description: clientBillingOutcomeText(body.clientBilling as ClientBillingOutcomeLike | undefined) ?? undefined,
      });
      setChargeFor(null);
      await load();
    } catch (err: any) {
      // The modal stays open with the amount, so the office can retry.
      toast({ title: "Could not charge the client", description: err?.message, variant: "destructive" });
    } finally {
      setCharging(false);
    }
  }

  async function submitReview() {
    if (!reviewing) return;
    if (reviewAction === "APPROVED") {
      const amount = Number(approvedAmount || 0);
      if (!Number.isFinite(amount) || amount <= 0) {
        toast({ title: "A valid amount greater than zero is required.", variant: "destructive" });
        return;
      }
      if (reviewBillClient && reviewClientAmount.trim()) {
        const clientAmount = Number(reviewClientAmount);
        if (!Number.isFinite(clientAmount) || clientAmount <= 0) {
          toast({ title: "Enter a valid client amount, or leave it empty to charge the approved amount.", variant: "destructive" });
          return;
        }
      }
    }
    setReviewSaving(true);
    try {
      const payload: Record<string, unknown> = {
        status: reviewAction,
        adminNote: adminNote.trim() || undefined,
      };
      if (reviewAction === "APPROVED") {
        payload.approvedAmount = Number(approvedAmount);
        if (hasClient(reviewing)) {
          payload.billToClient = reviewBillClient;
          if (reviewBillClient && reviewClientAmount.trim()) payload.clientAmount = Number(reviewClientAmount);
        }
      }
      const res = await fetch(`/api/admin/pay-adjustments/${reviewing.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? "Could not review request.");
      toast({
        title: reviewAction === "APPROVED" ? "Request approved" : "Request rejected",
        description:
          reviewAction === "APPROVED"
            ? clientBillingOutcomeText(body.clientBilling as ClientBillingOutcomeLike | undefined) ?? undefined
            : undefined,
      });
      setReviewing(null);
      await load();
    } catch (err: any) {
      toast({ title: "Update failed", description: err?.message ?? "Could not review request.", variant: "destructive" });
    } finally {
      setReviewSaving(false);
    }
  }

  async function submitAddPayment() {
    const amount = Number(addAmount);
    if (!addCleanerId) return toast({ title: "Select a cleaner.", variant: "destructive" });
    if (!Number.isFinite(amount) || amount <= 0) return toast({ title: "Enter a valid amount.", variant: "destructive" });
    if (!addTitle.trim()) return toast({ title: "Title is required.", variant: "destructive" });
    setAddSaving(true);
    try {
      const res = await fetch("/api/admin/pay-adjustments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cleanerId: addCleanerId,
          amount,
          title: addTitle.trim(),
          note: addNote.trim() || undefined,
          jobNumber: addJobNumber.trim() || undefined,
          autoApprove: addAutoApprove,
          ...(addAutoApprove && addJobNumber.trim() ? { billToClient: addBillClient } : {}),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? "Request failed.");
      toast({
        title: addAutoApprove ? "Extra payment added & approved" : "Extra payment added (pending review)",
        description: clientBillingOutcomeText(body.clientBilling as ClientBillingOutcomeLike | undefined) ?? undefined,
      });
      setAddOpen(false);
      setAddCleanerId("");
      setAddTitle("");
      setAddAmount("");
      setAddNote("");
      setAddJobNumber("");
      await load();
    } catch (err: any) {
      toast({ title: "Could not add payment", description: err?.message, variant: "destructive" });
    } finally {
      setAddSaving(false);
    }
  }

  async function submitReverse() {
    if (!reverseFor) return;
    setReversing(true);
    try {
      const res = await fetch(`/api/admin/pay-adjustments/${reverseFor.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "PENDING" }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? "Could not change status.");
      toast({ title: "Request set back to pending" });
      setReverseFor(null);
      await load();
    } catch (err: any) {
      toast({ title: "Update failed", description: err?.message, variant: "destructive" });
    } finally {
      setReversing(false);
    }
  }

  async function submitDelete() {
    if (!deleteFor) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/admin/pay-adjustments/${deleteFor.id}`, { method: "DELETE" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? "Could not delete request.");
      toast({ title: "Pay adjustment deleted" });
      setDeleteFor(null);
      await load();
    } catch (err: any) {
      toast({ title: "Delete failed", description: err?.message, variant: "destructive" });
    } finally {
      setDeleting(false);
    }
  }

  /* ── Edit request (title / amount / hours+rate / note) ─────────────────── */
  function openEditRequest(row: PayAdjustmentRow) {
    setEditFor(row);
    setEditType(row.type);
    setEditTitle(row.title ?? "");
    setEditHours(row.requestedHours != null ? String(row.requestedHours) : "");
    setEditRate(row.requestedRate != null ? String(row.requestedRate) : "");
    setEditAmount(Number(row.cleanerRequestedAmount ?? row.requestedAmount ?? 0).toFixed(2));
    setEditNote("");
  }

  async function submitEditRequest() {
    if (!editFor) return;
    const payload: Record<string, unknown> = { type: editType };
    if (editTitle.trim()) payload.title = editTitle.trim();
    if (editNote.trim()) payload.adminNote = editNote.trim();
    if (editType === "HOURLY") {
      const hours = Number(editHours || 0);
      const rate = Number(editRate || 0);
      if (!Number.isFinite(hours) || hours <= 0) return toast({ title: "Enter valid hours.", variant: "destructive" });
      if (!Number.isFinite(rate) || rate <= 0) return toast({ title: "Enter a valid rate.", variant: "destructive" });
      payload.requestedHours = hours;
      payload.requestedRate = rate;
    } else {
      const amount = Number(editAmount || 0);
      if (!Number.isFinite(amount) || amount <= 0) return toast({ title: "Enter a valid amount.", variant: "destructive" });
      payload.requestedAmount = amount;
      payload.requestedHours = null;
      payload.requestedRate = null;
    }
    setEditSaving(true);
    try {
      const res = await fetch(`/api/admin/pay-adjustments/${editFor.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? "Could not update request.");
      toast({ title: "Request updated", description: "The cleaner and client now see the new values." });
      setEditFor(null);
      await load();
    } catch (err: any) {
      toast({ title: "Update failed", description: err?.message, variant: "destructive" });
    } finally {
      setEditSaving(false);
    }
  }

  /* ── Link to property ──────────────────────────────────────────────────── */
  async function loadProperties() {
    if (properties.length > 0) return;
    try {
      const res = await fetch("/api/admin/properties", { cache: "no-store" });
      const body = await res.json().catch(() => []);
      setProperties(Array.isArray(body) ? body : []);
    } catch {
      setProperties([]);
    }
  }

  function openLinkProperty(row: PayAdjustmentRow) {
    setLinkFor(row);
    setLinkPropertyId(row.property?.id ?? "__none__");
    setLinkTitle(row.title ?? "");
    void loadProperties();
  }

  async function submitLink() {
    if (!linkFor) return;
    setLinkSaving(true);
    try {
      const res = await fetch(`/api/admin/pay-adjustments/${linkFor.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: linkTitle.trim() || undefined,
          propertyId: linkPropertyId === "__none__" ? null : linkPropertyId,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? "Could not update request.");
      toast({ title: "Request updated" });
      setLinkFor(null);
      await load();
    } catch (err: any) {
      toast({ title: "Update failed", description: err?.message, variant: "destructive" });
    } finally {
      setLinkSaving(false);
    }
  }

  /* ── Send-to-client escalation (client approval) ───────────────────────── */
  function openSendToClient(row: PayAdjustmentRow) {
    setSendFor(row);
    setSendAmount(Number(row.clientRequestedAmount ?? row.requestedAmount ?? 0).toFixed(2));
    setSendTitle(`Additional charge approval - ${row.job?.property?.name ?? row.property?.name ?? "Request"}`);
    setSendDescription(
      row.cleanerNote?.trim()
        ? `Cleaner requested additional payment. Note: ${row.cleanerNote}`
        : "Cleaner requested additional payment."
    );
  }

  async function submitSendToClient() {
    if (!sendFor) return;
    const amount = Number(sendAmount || 0);
    if (!Number.isFinite(amount) || amount < 0) {
      return toast({ title: "A valid client amount is required.", variant: "destructive" });
    }
    if (!sendTitle.trim()) return toast({ title: "Title is required.", variant: "destructive" });
    setSending(true);
    try {
      const res = await fetch(`/api/admin/pay-adjustments/${sendFor.id}/send-to-client`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount,
          title: sendTitle.trim(),
          description: sendDescription.trim(),
          currency: "AUD",
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? "Request failed.");
      toast({ title: "Sent to client for approval", description: "It now appears in the client portal." });
      setSendFor(null);
      await load();
    } catch (err: any) {
      toast({ title: "Could not send to client", description: err?.message, variant: "destructive" });
    } finally {
      setSending(false);
    }
  }

  async function submitRecall() {
    if (!recallFor) return;
    setRecalling(true);
    try {
      const res = await fetch(`/api/admin/pay-adjustments/${recallFor.id}/send-to-client`, {
        method: "DELETE",
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? "Request failed.");
      toast({ title: "Client approval recalled", description: "The request was removed from the client portal." });
      setRecallFor(null);
      await load();
    } catch (err: any) {
      toast({ title: "Could not recall client approval", description: err?.message, variant: "destructive" });
    } finally {
      setRecalling(false);
    }
  }

  const TABS: Array<{ id: typeof tab; label: string }> = [
    { id: "PENDING", label: `Pending${pendingCount > 0 ? ` (${pendingCount})` : ""}` },
    { id: "APPROVED", label: "Approved" },
    { id: "REJECTED", label: "Rejected" },
    { id: "ALL", label: "All" },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex items-center gap-1 rounded-[var(--e-radius-lg)] border border-[hsl(var(--e-border))] bg-[hsl(var(--e-surface-raised))] p-1">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              aria-current={tab === t.id ? "page" : undefined}
              className={
                "rounded-[var(--e-radius)] px-3 py-1.5 text-[0.8125rem] font-[550] transition-colors duration-[160ms] " +
                (tab === t.id
                  ? "bg-[hsl(var(--e-surface))] text-[hsl(var(--e-foreground))] shadow-[var(--e-elevation-1)]"
                  : "text-[hsl(var(--e-muted-foreground))] hover:text-[hsl(var(--e-foreground))]")
              }
            >
              {t.label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <EButton variant="ghost" size="sm" onClick={() => void load()}>
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </EButton>
          <EButton variant="gold" size="sm" onClick={() => setAddOpen(true)}>
            <Plus className="h-3.5 w-3.5" />
            Add payment
          </EButton>
        </div>
      </div>

      <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,16rem)]">
        <EInput
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search cleaner, job number, property or title"
          aria-label="Search extra payments"
        />
        <ESelect
          value={billingFilter}
          onChange={(e) => setBillingFilter(e.target.value as ExtraBillingFilter)}
          aria-label="Client billing"
        >
          {BILLING_FILTERS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.value === "NOT_CHARGED" && notChargedCount > 0 ? `${option.label} (${notChargedCount})` : option.label}
            </option>
          ))}
        </ESelect>
      </div>

      {loadError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--e-radius)] border border-[hsl(var(--e-danger)/0.4)] bg-[hsl(var(--e-danger)/0.08)] px-3 py-2.5 text-[0.8125rem]"
        >
          <span>
            {loadError}
            {rows.length > 0 ? " The list below is from the last successful load." : ""}
          </span>
          <EButton size="sm" variant="outline" onClick={() => void load()}>
            Try again
          </EButton>
        </div>
      ) : null}

      {loading && rows.length === 0 ? (
        <ECard className="px-6 py-14 text-center text-[0.875rem] text-[hsl(var(--e-muted-foreground))]">
          Loading pay adjustments…
        </ECard>
      ) : loadError && rows.length === 0 ? null : filtered.length === 0 ? (
        <EEmptyState
          eyebrow="Payroll"
          title="Nothing here"
          description={
            search.trim() || billingFilter !== "ALL"
              ? "No pay adjustments match this search or client billing filter."
              : tab === "PENDING"
                ? "No pay requests are waiting for review."
                : "No pay adjustments match this filter."
          }
        />
      ) : (
        <ECard className="overflow-hidden">
          <div className="divide-y divide-[hsl(var(--e-border))]">
            {filtered.map((row) => {
              const cleanerName = row.cleaner?.name?.trim() || row.cleaner?.email || "Cleaner";
              const context =
                row.job?.property?.name ??
                row.property?.name ??
                (row.scope === "STANDALONE" ? "Standalone" : "—");
              // Canonical origin + settlement (pay-transparency wave): same
              // derivation as the job pay card / invoice, so labels match.
              const originInfo = deriveAdjustmentOrigin(
                (row as any).source ?? null,
                (row as any).sourceKey ?? null
              );
              const settled = adjustmentSettlement(row as any);
              return (
                <div key={row.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <BadgeDollarSign className="h-4 w-4 shrink-0 text-[hsl(var(--e-gold))]" />
                      <p className="font-[550]">{row.title || "Pay request"}</p>
                      <EBadge tone={STATUS_TONE[row.status]} soft>{row.status}</EBadge>
                      <EBadge tone="neutral" soft>{row.scope}</EBadge>
                      <EBadge tone={originInfo.origin === "AUTOMATIC" ? "info" : "neutral"} soft>
                        {originInfo.label}
                      </EBadge>
                      {settled ? (
                        <EBadge tone="success" soft>
                          {settled.rail === "PAYROLL"
                            ? `Paid · pay run ${settled.id.slice(0, 6)}`
                            : settled.rail === "PAID_OUTSIDE"
                              ? "Paid · outside the system"
                              : "Paid · invoice"}
                        </EBadge>
                      ) : null}
                      {row.clientApproval?.status === "PENDING" ? (
                        <EBadge tone="info" soft>Awaiting client approval</EBadge>
                      ) : row.clientApproval?.status === "APPROVED" ? (
                        <EBadge tone="success" soft>Client approved</EBadge>
                      ) : row.clientApproval?.status === "DECLINED" ? (
                        <EBadge tone="danger" soft>Client declined</EBadge>
                      ) : row.clientApproval?.status === "EXPIRED" ? (
                        <EBadge tone="neutral" soft>Client approval expired</EBadge>
                      ) : null}
                    </div>
                    <p className="mt-0.5 text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">
                      {cleanerName} ·{" "}
                      {row.job ? (
                        <>
                          <Link
                            href={`/v2/admin/jobs/${row.job.id}`}
                            className="font-[550] text-[hsl(var(--e-foreground))] underline-offset-2 hover:underline"
                          >
                            {row.job.jobNumber ?? "Job"}
                          </Link>{" "}
                          ·{" "}
                        </>
                      ) : null}
                      {context} · {dateSafe(row.requestedAt)}
                      {row.type === "HOURLY" ? ` · ${row.requestedHours ?? 0}h × ${money(row.requestedRate)}` : ""}
                    </p>
                    {row.clientBilling && row.clientBilling.key !== "NOT_APPROVED" ? (
                      <p className="mt-1 flex flex-wrap items-center gap-1.5 text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
                        <EBadge tone={BILLING_TONE[row.clientBilling.key]} soft>
                          {row.clientBilling.label}
                        </EBadge>
                        <span>{row.clientBilling.sentence}</span>
                      </p>
                    ) : null}
                    {row.cleanerNote ? (
                      <p className="mt-0.5 text-[0.75rem] text-[hsl(var(--e-text-faint))]">“{row.cleanerNote}”</p>
                    ) : null}
                    {row.adminNote ? (
                      <p className="mt-0.5 text-[0.75rem] text-[hsl(var(--e-text-faint))]">Admin: {row.adminNote}</p>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-3">
                    <div className="text-right">
                      <p className="e-numeral text-[1.0625rem] leading-none">
                        {money(row.status === "APPROVED" ? row.approvedAmount ?? primaryAmount(row) : primaryAmount(row))}
                      </p>
                      {row.status === "APPROVED" && row.approvedAmount != null && row.approvedAmount !== primaryAmount(row) ? (
                        <p className="text-[0.6875rem] text-[hsl(var(--e-text-faint))]">requested {money(primaryAmount(row))}</p>
                      ) : null}
                    </div>
                    {phone ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {settled ? (
                          <span className="text-[0.6875rem] text-[hsl(var(--e-muted-foreground))]">Settled — raise a correcting adjustment</span>
                        ) : row.status === "PENDING" ? (
                          <>
                            <EButton size="sm" variant="outline" onClick={() => openReview(row, "REJECTED")}>Reject…</EButton>
                            <EButton size="sm" variant="gold" onClick={() => openReview(row, "APPROVED")}>Approve…</EButton>
                          </>
                        ) : null}
                        <ERowMenu
                          label={`More actions for ${row.title || "pay request"}`}
                          items={phoneRowMenu(row, Boolean(settled), {
                            details: () => setDetailFor(row),
                            reopen: () => setReverseFor(row),
                            edit: () => openEditRequest(row),
                            link: () => openLinkProperty(row),
                            recall: () => setRecallFor(row),
                            send: () => openSendToClient(row),
                            charge: () => openCharge(row),
                            remove: () => setDeleteFor(row),
                          })}
                        />
                      </div>
                    ) : (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {/* Read-only, so available at every status — including settled. */}
                      <EButton
                        size="sm"
                        variant="ghost"
                        onClick={() => setDetailFor(row)}
                        title="View full request details and receipts"
                      >
                        <Eye className="h-3.5 w-3.5" />
                        Details
                        {(row.attachmentUrls?.length ?? 0) > 0 ? (
                          // Surface the receipt count on the button itself so a
                          // pending row with evidence is obvious at a glance.
                          <span className="inline-flex items-center gap-0.5 text-[0.6875rem] text-[hsl(var(--e-muted-foreground))]">
                            <FileText className="h-3 w-3" />
                            {row.attachmentUrls?.length}
                          </span>
                        ) : null}
                      </EButton>
                      {settled ? (
                        // Settled money is immutable — the PATCH route 409s. Say
                        // so instead of offering buttons the server will refuse.
                        <span
                          title="Settled money is immutable — it was paid by a payroll run, billed on an invoice or marked paid outside the system. Raise a correcting adjustment instead."
                          className="cursor-help text-[0.6875rem] text-[hsl(var(--e-muted-foreground))]"
                        >
                          Settled — raise a correcting adjustment
                        </span>
                      ) : row.status === "PENDING" ? (
                        <>
                          <EButton size="sm" variant="gold" onClick={() => openReview(row, "APPROVED")}>
                            Approve…
                          </EButton>
                          <EButton size="sm" variant="outline" onClick={() => openReview(row, "REJECTED")}>
                            Reject…
                          </EButton>
                        </>
                      ) : (
                        <EButton size="sm" variant="ghost" onClick={() => setReverseFor(row)}>
                          Reopen
                        </EButton>
                      )}
                      {row.clientBilling?.canCharge ? (
                        <EButton size="sm" variant="outline" onClick={() => openCharge(row)} title="Add this approved extra to the client's invoice">
                          <BadgeDollarSign className="h-3.5 w-3.5" />
                          Charge client…
                        </EButton>
                      ) : null}
                      <EButton size="sm" variant="ghost" onClick={() => openEditRequest(row)} title="Edit the underlying request">
                        <Pencil className="h-3.5 w-3.5" />
                        Edit
                      </EButton>
                      <EButton size="sm" variant="ghost" onClick={() => openLinkProperty(row)} title="Link to a property">
                        <Link2 className="h-3.5 w-3.5" />
                        Link
                      </EButton>
                      {row.clientApproval?.status === "PENDING" ? (
                        <EButton size="sm" variant="ghost" onClick={() => setRecallFor(row)} title="Remove from the client portal">
                          <Undo2 className="h-3.5 w-3.5" />
                          Recall client
                        </EButton>
                      ) : (
                        <EButton size="sm" variant="ghost" onClick={() => openSendToClient(row)} title="Send to the client for approval">
                          <Send className="h-3.5 w-3.5" />
                          Send to client
                        </EButton>
                      )}
                      {row.status !== "APPROVED" ? (
                        <EButton
                          size="sm"
                          variant="ghost"
                          className="text-[hsl(var(--e-danger))]"
                          onClick={() => setDeleteFor(row)}
                        >
                          Delete
                        </EButton>
                      ) : null}
                    </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </ECard>
      )}

      <p className="text-[0.75rem] text-[hsl(var(--e-text-faint))]">
        Approved adjustments flow into the next payroll run automatically.
      </p>

      {/* Details — ported from v1 PayRequestsWorkspace so approvals aren't blind:
          full amount trail (cleaner vs client vs approved), notes, linked
          property, client-approval history, and the cleaner's receipt uploads. */}
      <EModal
        open={Boolean(detailFor)}
        onClose={() => setDetailFor(null)}
        eyebrow="Payroll"
        title="Pay request details"
        size="xl"
      >
        {detailFor ? (
          <div className="space-y-4">
            {/* Stacks to one column below sm so tiles stay readable on phones. */}
            <div className="grid gap-3 sm:grid-cols-2">
              <DetailTile label="Request title">
                <p className="text-[0.875rem] font-[550]">{detailFor.title || "Pay request"}</p>
              </DetailTile>
              <DetailTile label="Status">
                <EBadge tone={STATUS_TONE[detailFor.status]} soft>{detailFor.status}</EBadge>
              </DetailTile>
              <DetailTile label="Scope and type">
                <p className="text-[0.875rem] font-[550]">{detailFor.scope} / {detailFor.type}</p>
              </DetailTile>
              <DetailTile label="Primary displayed amount">
                <p className="e-numeral text-[0.9375rem]">{money(primaryAmount(detailFor))}</p>
                <p className="mt-1 text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
                  Cleaner-requested amount
                </p>
                {detailFor.type === "HOURLY" ? (
                  <p className="mt-1 text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
                    {detailFor.requestedHours ?? 0}h × {money(detailFor.requestedRate)}
                  </p>
                ) : null}
              </DetailTile>
              <DetailTile label="Cleaner requested amount">
                <p className="e-numeral text-[0.9375rem]">
                  {money(detailFor.cleanerRequestedAmount ?? detailFor.requestedAmount)}
                </p>
              </DetailTile>
              <DetailTile label="Client requested amount">
                <p className="e-numeral text-[0.9375rem]">
                  {detailFor.clientRequestedAmount != null ? money(detailFor.clientRequestedAmount) : "—"}
                </p>
              </DetailTile>
              <DetailTile label="Requested on">
                <p className="text-[0.875rem] font-[550]">{dateTimeSafe(detailFor.requestedAt)}</p>
              </DetailTile>
              <DetailTile label="Approved amount">
                <p className="e-numeral text-[0.9375rem]">
                  {detailFor.approvedAmount != null ? money(detailFor.approvedAmount) : "—"}
                </p>
              </DetailTile>
            </div>

            <DetailTile label="Cleaner">
              <p className="text-[0.875rem] font-[550]">
                {detailFor.cleaner?.name?.trim() || detailFor.cleaner?.email}
              </p>
              <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">{detailFor.cleaner?.email}</p>
            </DetailTile>

            {detailFor.job || detailFor.property ? (
              <DetailTile label="Linked property">
                <p className="text-[0.875rem] font-[550]">
                  {detailFor.job?.property?.name ?? detailFor.property?.name ?? "No property linked"}
                </p>
                <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
                  {detailFor.job?.property?.suburb ?? detailFor.property?.suburb ?? ""}
                </p>
                {detailFor.job ? (
                  <p className="mt-1 text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
                    Job date: {dateSafe(detailFor.job.scheduledDate)} · {detailFor.job.jobType.replace(/_/g, " ")}
                  </p>
                ) : null}
              </DetailTile>
            ) : null}

            {detailFor.cleanerNote ? (
              <DetailTile label="Cleaner note">
                <p className="whitespace-pre-wrap text-[0.875rem]">{detailFor.cleanerNote}</p>
              </DetailTile>
            ) : null}

            {detailFor.adminNote ? (
              <DetailTile label="Admin note">
                <p className="whitespace-pre-wrap text-[0.875rem]">{detailFor.adminNote}</p>
              </DetailTile>
            ) : null}

            {detailFor.clientApproval ? (
              <DetailTile label="Client approval">
                <p className="text-[0.875rem] font-[550]">
                  {detailFor.clientApproval.status}
                  {detailFor.clientApproval.amount != null
                    ? ` — ${detailFor.clientApproval.currency ?? "AUD"} ${Number(detailFor.clientApproval.amount).toFixed(2)}`
                    : ""}
                </p>
                <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
                  Requested {dateTimeSafe(detailFor.clientApproval.requestedAt)}
                  {detailFor.clientApproval.respondedAt
                    ? ` · Responded ${dateTimeSafe(detailFor.clientApproval.respondedAt)}`
                    : ""}
                </p>
              </DetailTile>
            ) : null}

            <div>
              <p className="mb-2 text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
                Attachments{(detailFor.attachmentUrls?.length ?? 0) > 0 ? ` (${detailFor.attachmentUrls?.length})` : ""}
              </p>
              {(detailFor.attachmentUrls?.length ?? 0) === 0 ? (
                <p className="text-[0.8125rem] text-[hsl(var(--e-text-faint))]">No receipts or images attached.</p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {(detailFor.attachmentUrls ?? []).map((item) =>
                    isDocumentAttachment(item.url) ? (
                      // Docs (PDF receipts etc.) can't thumbnail — link out instead.
                      <a
                        key={item.key}
                        href={item.url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1.5 rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] px-3 py-2 text-[0.8125rem] transition-colors hover:bg-[hsl(var(--e-muted))]"
                      >
                        <FileText className="h-3.5 w-3.5" />
                        Open receipt
                      </a>
                    ) : (
                      <a
                        key={item.key}
                        href={item.url}
                        target="_blank"
                        rel="noreferrer"
                        title="Open full size in a new tab"
                        className="block overflow-hidden rounded-[var(--e-radius)] border border-[hsl(var(--e-border))]"
                      >
                        {/* Public S3 URL straight from the list API — no extra fetch. */}
                        <img
                          src={item.url}
                          alt="Pay request evidence"
                          loading="lazy"
                          className="h-20 w-20 object-cover"
                        />
                      </a>
                    )
                  )}
                </div>
              )}
            </div>

            {/* Settlement, client billing, edit / link / mark paid and the
                history of this request (2026-11-18). */}
            <PayRequestDetails key={detailFor.id} requestId={detailFor.id} defaultOpen onChanged={() => void load()} />

            {/* Jump straight into a decision from the evidence view. */}
            {detailFor.status === "PENDING" && !adjustmentSettlement(detailFor as any) ? (
              <div className="flex justify-end gap-2 border-t border-[hsl(var(--e-border))] pt-4">
                <EButton
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    const row = detailFor;
                    setDetailFor(null);
                    openReview(row, "REJECTED");
                  }}
                >
                  Reject…
                </EButton>
                <EButton
                  variant="gold"
                  size="sm"
                  onClick={() => {
                    const row = detailFor;
                    setDetailFor(null);
                    openReview(row, "APPROVED");
                  }}
                >
                  Approve…
                </EButton>
              </div>
            ) : null}
          </div>
        ) : null}
      </EModal>

      {/* Review */}
      <EModal
        open={Boolean(reviewing)}
        onClose={() => setReviewing(null)}
        eyebrow="Payroll"
        title={reviewAction === "APPROVED" ? "Approve pay request" : "Reject pay request"}
      >
        <div className="space-y-4">
          {reviewing ? (
            <div className="rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] bg-[hsl(var(--e-muted)/0.5)] px-3 py-2.5 text-[0.8125rem]">
              <p className="font-[550]">{reviewing.title || "Pay request"}</p>
              <p className="text-[hsl(var(--e-muted-foreground))]">
                {reviewing.cleaner?.name ?? reviewing.cleaner?.email} · requested {money(primaryAmount(reviewing))}
              </p>
            </div>
          ) : null}
          {reviewAction === "APPROVED" ? (
            <EField
              label="Pay the cleaner (AUD)"
              hint={`Starts at what the cleaner requested; lower it if needed. Only an administrator override can pay more.${
                reviewing && clientChargeView(reviewing.clientApproval) ? ` ${clientChargeView(reviewing.clientApproval)!.label} — what the client is charged, not the cleaner's pay.` : ""
              }`}
            >
              <EInput
                type="number"
                min="0"
                step="0.01"
                value={approvedAmount}
                disabled={reviewSaving}
                onChange={(e) => setApprovedAmount(e.target.value)}
              />
            </EField>
          ) : null}
          {reviewAction === "APPROVED" && reviewing && hasClient(reviewing) ? (
            <div className="space-y-3 rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] px-3 py-2.5">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-[0.875rem] font-[550]">Charge the client</p>
                  <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
                    {reviewing.job
                      ? "Adds it to the job's line on a draft client invoice, or the client's next invoice."
                      : "Adds it as its own line on the client's next invoice."}
                  </p>
                </div>
                <ESwitch
                  checked={reviewBillClient}
                  onCheckedChange={setReviewBillClient}
                  disabled={reviewSaving}
                  label={<span className="sr-only">Charge the client</span>}
                />
              </div>
              {reviewBillClient ? (
                <EField label="Client amount (AUD)" hint="Leave empty to charge the approved amount.">
                  <EInput
                    type="number"
                    min="0"
                    step="0.01"
                    value={reviewClientAmount}
                    disabled={reviewSaving}
                    onChange={(e) => setReviewClientAmount(e.target.value)}
                  />
                </EField>
              ) : null}
            </div>
          ) : null}
          <EField label="Admin note" hint="Visible to the cleaner alongside the decision.">
            <ETextarea value={adminNote} onChange={(e) => setAdminNote(e.target.value)} placeholder="Optional" />
          </EField>
          <div className="flex justify-end gap-2 border-t border-[hsl(var(--e-border))] pt-4">
            <EButton variant="outline" size="sm" onClick={() => setReviewing(null)} disabled={reviewSaving}>
              Cancel
            </EButton>
            <EButton
              variant={reviewAction === "APPROVED" ? "gold" : "danger"}
              size="sm"
              onClick={submitReview}
              disabled={reviewSaving}
            >
              {reviewSaving ? "Saving…" : reviewAction === "APPROVED" ? "Approve" : "Reject"}
            </EButton>
          </div>
        </div>
      </EModal>

      {/* Charge an approved extra to the client */}
      <EModal open={Boolean(chargeFor)} onClose={() => (charging ? undefined : setChargeFor(null))} eyebrow="Client billing" title="Charge the client">
        <div className="space-y-4">
          {chargeFor ? (
            <div className="rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] bg-[hsl(var(--e-muted)/0.5)] px-3 py-2.5 text-[0.8125rem]">
              <p className="font-[550]">{chargeFor.title || "Pay request"}</p>
              <p className="text-[hsl(var(--e-muted-foreground))]">
                {chargeFor.job?.jobNumber ? `${chargeFor.job.jobNumber} · ` : ""}
                {chargeFor.job?.property?.name ?? chargeFor.property?.name ?? "No property"} · cleaner paid{" "}
                {money(chargeFor.approvedAmount ?? primaryAmount(chargeFor))}
              </p>
            </div>
          ) : null}
          <EField
            label="Charge the client (AUD)"
            hint={
              chargeFor?.job
                ? "Goes on the job's line if a draft client invoice holds the job, otherwise on the client's next invoice. Issued invoices are not changed."
                : "Goes as its own line on the client's next invoice. Issued invoices are not changed."
            }
          >
            <EInput
              type="number"
              min="0"
              step="0.01"
              value={chargeAmount}
              disabled={charging}
              onChange={(e) => setChargeAmount(e.target.value)}
            />
          </EField>
          <div className="flex justify-end gap-2 border-t border-[hsl(var(--e-border))] pt-4">
            <EButton variant="outline" size="sm" onClick={() => setChargeFor(null)} disabled={charging}>
              Cancel
            </EButton>
            <EButton variant="gold" size="sm" onClick={submitCharge} disabled={charging}>
              {charging ? "Charging…" : "Charge client"}
            </EButton>
          </div>
        </div>
      </EModal>

      {/* Add payment */}
      <EModal open={addOpen} onClose={() => setAddOpen(false)} eyebrow="Payroll" title="Add extra payment">
        <div className="space-y-4">
          <EField label="Cleaner">
            <ESelect value={addCleanerId} onChange={(e) => setAddCleanerId(e.target.value)}>
              <option value="">Select cleaner…</option>
              {cleaners.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name?.trim() || c.email}
                </option>
              ))}
            </ESelect>
          </EField>
          <div className="grid gap-4 sm:grid-cols-2">
            <EField label="Title">
              <EInput value={addTitle} onChange={(e) => setAddTitle(e.target.value)} placeholder="e.g. Bond clean bonus" />
            </EField>
            <EField label="Amount (AUD)">
              <EInput type="number" min="0" step="0.01" value={addAmount} onChange={(e) => setAddAmount(e.target.value)} />
            </EField>
          </div>
          <EField label="Job number" hint="Optional — links this payment to a job.">
            <EInput value={addJobNumber} onChange={(e) => setAddJobNumber(e.target.value)} placeholder="JOB-000123" />
          </EField>
          <EField label="Note">
            <ETextarea value={addNote} onChange={(e) => setAddNote(e.target.value)} placeholder="Optional" />
          </EField>
          <div className="flex items-center justify-between rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] px-3 py-2.5">
            <div>
              <p className="text-[0.875rem] font-[550]">Auto-approve</p>
              <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
                Approve immediately so it lands in the next payroll run.
              </p>
            </div>
            <ESwitch checked={addAutoApprove} onCheckedChange={setAddAutoApprove} />
          </div>
          {addAutoApprove && addJobNumber.trim() ? (
            <div className="flex items-center justify-between rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] px-3 py-2.5">
              <div>
                <p className="text-[0.875rem] font-[550]">Charge the client</p>
                <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
                  Adds the same amount to this job on the client&apos;s invoice. Ignored when the property has no client.
                </p>
              </div>
              <ESwitch
                checked={addBillClient}
                onCheckedChange={setAddBillClient}
                label={<span className="sr-only">Charge the client</span>}
              />
            </div>
          ) : null}
          <div className="flex justify-end gap-2 border-t border-[hsl(var(--e-border))] pt-4">
            <EButton variant="outline" size="sm" onClick={() => setAddOpen(false)} disabled={addSaving}>
              Cancel
            </EButton>
            <EButton variant="gold" size="sm" onClick={submitAddPayment} disabled={addSaving}>
              {addSaving ? "Adding…" : "Add payment"}
            </EButton>
          </div>
        </div>
      </EModal>

      {/* Edit request (title / amount / hours+rate / note) */}
      <EModal open={Boolean(editFor)} onClose={() => setEditFor(null)} eyebrow="Payroll" title="Edit pay request">
        <div className="space-y-4">
          {editFor ? (
            <div className="rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] bg-[hsl(var(--e-muted)/0.5)] px-3 py-2.5 text-[0.8125rem]">
              <p className="font-[550]">{editFor.title || "Pay request"}</p>
              <p className="text-[hsl(var(--e-muted-foreground))]">
                {editFor.cleaner?.name ?? editFor.cleaner?.email} · currently {money(primaryAmount(editFor))}
              </p>
            </div>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-2">
            <EField label="Type">
              <ESelect value={editType} onChange={(e) => setEditType(e.target.value as "FIXED" | "HOURLY")}>
                <option value="FIXED">Fixed amount</option>
                <option value="HOURLY">Hourly (hours × rate)</option>
              </ESelect>
            </EField>
            <EField label="Title">
              <EInput value={editTitle} onChange={(e) => setEditTitle(e.target.value)} placeholder="e.g. Extra deep clean" />
            </EField>
          </div>
          {editType === "HOURLY" ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <EField label="Hours">
                <EInput type="number" min="0" step="0.25" value={editHours} onChange={(e) => setEditHours(e.target.value)} />
              </EField>
              <EField label="Rate (AUD/hr)">
                <EInput type="number" min="0" step="0.01" value={editRate} onChange={(e) => setEditRate(e.target.value)} />
              </EField>
            </div>
          ) : (
            <EField label="Requested amount (AUD)">
              <EInput type="number" min="0" step="0.01" value={editAmount} onChange={(e) => setEditAmount(e.target.value)} />
            </EField>
          )}
          <EField label="Admin note" hint="Optional — visible to the cleaner alongside the request.">
            <ETextarea value={editNote} onChange={(e) => setEditNote(e.target.value)} placeholder="Reason for the change" />
          </EField>
          <div className="flex justify-end gap-2 border-t border-[hsl(var(--e-border))] pt-4">
            <EButton variant="outline" size="sm" onClick={() => setEditFor(null)} disabled={editSaving}>
              Cancel
            </EButton>
            <EButton variant="gold" size="sm" onClick={submitEditRequest} disabled={editSaving}>
              {editSaving ? "Saving…" : "Save changes"}
            </EButton>
          </div>
        </div>
      </EModal>

      {/* Link to property */}
      <EModal open={Boolean(linkFor)} onClose={() => setLinkFor(null)} eyebrow="Payroll" title="Link to a property">
        <div className="space-y-4">
          <EField
            label="Property"
            hint="A client-linked property is required before this request can be sent to a client."
          >
            <ESelect value={linkPropertyId} onChange={(e) => setLinkPropertyId(e.target.value)}>
              <option value="__none__">No property (standalone)</option>
              {properties.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.suburb ? ` · ${p.suburb}` : ""}
                  {p.client?.name ? ` — ${p.client.name}` : ""}
                </option>
              ))}
            </ESelect>
          </EField>
          <EField label="Title" hint="Optional — shown to the cleaner and the client.">
            <EInput value={linkTitle} onChange={(e) => setLinkTitle(e.target.value)} placeholder="e.g. Extra deep clean" />
          </EField>
          <div className="flex justify-end gap-2 border-t border-[hsl(var(--e-border))] pt-4">
            <EButton variant="outline" size="sm" onClick={() => setLinkFor(null)} disabled={linkSaving}>
              Cancel
            </EButton>
            <EButton variant="gold" size="sm" onClick={submitLink} disabled={linkSaving}>
              {linkSaving ? "Saving…" : "Save link"}
            </EButton>
          </div>
        </div>
      </EModal>

      {/* Send to client (escalation) */}
      <EModal open={Boolean(sendFor)} onClose={() => setSendFor(null)} eyebrow="Payroll" title="Send to client for approval">
        <div className="space-y-4">
          {sendFor ? (
            <div className="rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] bg-[hsl(var(--e-muted)/0.5)] px-3 py-2.5 text-[0.8125rem]">
              <p className="font-[550]">{sendFor.title || "Pay request"}</p>
              <p className="text-[hsl(var(--e-muted-foreground))]">
                {sendFor.cleaner?.name ?? sendFor.cleaner?.email} ·{" "}
                {sendFor.job?.property?.name ?? sendFor.property?.name ?? "No property linked"} · cleaner requested{" "}
                {money(sendFor.cleanerRequestedAmount ?? sendFor.requestedAmount)}
              </p>
            </div>
          ) : null}
          <EField label="Client amount (AUD)" hint="The amount the client is asked to approve — it can differ from the cleaner's request.">
            <EInput type="number" min="0" step="0.01" value={sendAmount} onChange={(e) => setSendAmount(e.target.value)} />
          </EField>
          <EField label="Title">
            <EInput value={sendTitle} onChange={(e) => setSendTitle(e.target.value)} />
          </EField>
          <EField label="Description" hint="Shown to the client in their approvals list and email.">
            <ETextarea value={sendDescription} onChange={(e) => setSendDescription(e.target.value)} />
          </EField>
          <p className="text-[0.75rem] text-[hsl(var(--e-text-faint))]">
            This appears in the client portal and notifies the client. While the client approval is
            pending, the cleaner request cannot be approved.
          </p>
          <div className="flex justify-end gap-2 border-t border-[hsl(var(--e-border))] pt-4">
            <EButton variant="outline" size="sm" onClick={() => setSendFor(null)} disabled={sending}>
              Cancel
            </EButton>
            <EButton variant="gold" size="sm" onClick={submitSendToClient} disabled={sending}>
              {sending ? "Sending…" : "Send to client"}
            </EButton>
          </div>
        </div>
      </EModal>

      {/* Recall client approval */}
      <EConfirmModal
        open={Boolean(recallFor)}
        onClose={() => setRecallFor(null)}
        title="Recall this client approval?"
        description="It will be removed from the client portal. You can send it again later if needed."
        confirmLabel="Recall"
        danger={false}
        loading={recalling}
        onConfirm={submitRecall}
      />

      {/* Reopen (back to pending) */}
      <EConfirmModal
        open={Boolean(reverseFor)}
        onClose={() => setReverseFor(null)}
        title="Reopen this request?"
        description={
          reverseFor?.status === "APPROVED"
            ? "This sets the request back to pending and removes it from payroll until re-approved."
            : "This sets the request back to pending for another review."
        }
        confirmLabel="Set to pending"
        danger={false}
        loading={reversing}
        onConfirm={submitReverse}
      />

      {/* Delete */}
      <EConfirmModal
        open={Boolean(deleteFor)}
        onClose={() => setDeleteFor(null)}
        title="Delete this pay adjustment?"
        description="The request is removed. This cannot be undone."
        confirmLabel="Delete"
        loading={deleting}
        onConfirm={submitDelete}
      />
    </div>
  );
}

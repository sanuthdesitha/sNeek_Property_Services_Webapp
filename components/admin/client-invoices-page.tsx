"use client";

import React, { useEffect, useMemo, useState } from "react";
import { format, addDays } from "date-fns";
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  Building2,
  Check,
  ChevronRight,
  Download,
  FileText,
  GripVertical,
  Layers,
  Mail,
  Pencil,
  Plus,
  RefreshCw,
  Send,
  Trash2,
  Wallet,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/hooks/use-toast";
import { useFramedPreview } from "@/hooks/use-framed-preview";
import { FramedPreviewFrame } from "@/components/v2/ui/framed-preview";
import { downloadFromApi } from "@/lib/client/download";
import { cn } from "@/lib/utils";
import { useBasicConfirmDialog } from "@/components/shared/use-basic-confirm";
import { sendWithSafeguardOverride } from "@/components/v2/shared/safeguard-override";
import { TwoStepConfirmDialog } from "@/components/shared/two-step-confirm-dialog";
import { REASON_CHOICES } from "@/lib/confirmations/reasons";
import { sensitiveVerificationText, type SensitiveCredentialsInput } from "@/lib/security/pin-rules";

// ── types ──────────────────────────────────────────────────────────────────────

type InvoiceLine = {
  id: string;
  description: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  category: string;
  job: { id: string; jobNumber: string | null; scheduledDate: string; property: { name: string; suburb: string } } | null;
};

type Invoice = {
  id: string;
  invoiceNumber: string;
  status: "DRAFT" | "APPROVED" | "SENT" | "PAID" | "VOID";
  subtotal: number;
  gstAmount: number;
  totalAmount: number;
  gstEnabled: boolean;
  periodStart: string | null;
  periodEnd: string | null;
  sentAt: string | null;
  paidAt: string | null;
  createdAt: string;
  xeroInvoiceId?: string | null;
  xeroExportedAt?: string | null;
  metadata: Record<string, unknown> | null;
  client: { id: string; name: string; email: string };
  lines: InvoiceLine[];
};

type Client = { id: string; name: string; email: string };
type Property = { id: string; name: string; suburb: string; clientId: string };
type Rate = { id: string; jobType: string; baseCharge: number; property: { id: string; name: string; client: { name: string } | null } };

const JOB_TYPES = [
  "AIRBNB_TURNOVER", "DEEP_CLEAN", "END_OF_LEASE", "GENERAL_CLEAN",
  "POST_CONSTRUCTION", "PRESSURE_WASH", "WINDOW_CLEAN", "LAWN_MOWING",
  "SPECIAL_CLEAN", "COMMERCIAL_RECURRING",
];

const STATUS_CONFIG = {
  DRAFT:    { label: "Draft",    color: "bg-amber-100 text-amber-800 border-amber-200" },
  APPROVED: { label: "Approved", color: "bg-blue-100 text-blue-800 border-blue-200" },
  SENT:     { label: "Sent",     color: "bg-sky-100 text-sky-800 border-sky-200" },
  PAID:     { label: "Paid",     color: "bg-green-100 text-green-800 border-green-200" },
  VOID:     { label: "Void",     color: "bg-muted text-muted-foreground border-border" },
} as const;

function money(v: number | null | undefined) {
  return `$${Number(v ?? 0).toFixed(2)}`;
}
function fmtDate(v: string | null | undefined) {
  if (!v) return "—";
  try { return format(new Date(v), "dd MMM yyyy"); } catch { return v; }
}
function fmtDateFull(v: string | null | undefined) {
  if (!v) return "—";
  try { return format(new Date(v), "dd MMM yyyy HH:mm"); } catch { return v; }
}

// A single invoice line as a drag-sortable table row (draft invoices only).
function SortableLineRow({
  line,
  isDraft,
  isEditing,
  colSpanActions,
  lineEditDesc,
  lineEditQty,
  lineEditRate,
  setLineEditDesc,
  setLineEditQty,
  setLineEditRate,
  onStartEdit,
  onSave,
  onCancel,
  onRemove,
}: {
  line: InvoiceLine;
  isDraft: boolean;
  isEditing: boolean;
  colSpanActions: boolean;
  lineEditDesc: string;
  lineEditQty: string;
  lineEditRate: string;
  setLineEditDesc: (v: string) => void;
  setLineEditQty: (v: string) => void;
  setLineEditRate: (v: string) => void;
  onStartEdit: () => void;
  onSave: () => void;
  onCancel: () => void;
  onRemove: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: line.id,
    disabled: isEditing || !isDraft,
  });
  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  };

  if (isEditing) {
    return (
      <tr ref={setNodeRef} style={style} className="bg-muted/30">
        <td className="px-3 py-1.5">
          <Input className="h-7 text-xs" value={lineEditDesc} onChange={(e) => setLineEditDesc(e.target.value)} />
        </td>
        <td className="px-3 py-1.5">
          <Input className="h-7 text-xs w-16 text-right" type="number" min={0.01} step={0.5} value={lineEditQty} onChange={(e) => setLineEditQty(e.target.value)} />
        </td>
        <td className="px-3 py-1.5">
          <Input className="h-7 text-xs w-24 text-right" type="number" min={0} step={0.01} value={lineEditRate} onChange={(e) => setLineEditRate(e.target.value)} />
        </td>
        <td className="px-3 py-1.5 text-right text-xs font-medium">{money(Number(lineEditQty) * Number(lineEditRate))}</td>
        <td className="px-2 py-1.5">
          <div className="flex gap-1">
            <button onClick={onSave} className="rounded p-1 hover:bg-green-100 text-green-700"><Check className="h-3.5 w-3.5" /></button>
            <button onClick={onCancel} className="rounded p-1 hover:bg-muted text-muted-foreground"><X className="h-3.5 w-3.5" /></button>
          </div>
        </td>
      </tr>
    );
  }

  return (
    <tr ref={setNodeRef} style={style} className="hover:bg-muted/20">
      <td className="px-3 py-2">
        <div className="flex items-start gap-1.5">
          {isDraft && (
            <button
              {...attributes}
              {...listeners}
              className="mt-0.5 cursor-grab touch-none text-muted-foreground/40 hover:text-foreground"
              aria-label="Drag to reorder"
            >
              <GripVertical className="h-3.5 w-3.5" />
            </button>
          )}
          <div>
            <p className="font-medium">{line.description}</p>
            {line.job && (
              <p className="text-xs text-muted-foreground">
                {line.job.property.name} · #{line.job.jobNumber} · {fmtDate(line.job.scheduledDate)}
              </p>
            )}
          </div>
        </div>
      </td>
      <td className="px-3 py-2 text-right text-muted-foreground">{line.quantity.toFixed(2)}</td>
      <td className="px-3 py-2 text-right text-muted-foreground">{money(line.unitPrice)}</td>
      <td className="px-3 py-2 text-right font-semibold">{money(line.lineTotal)}</td>
      {colSpanActions && (
        <td className="px-2 py-2">
          <div className="flex gap-1">
            <button onClick={onStartEdit} className="rounded p-1 hover:bg-muted text-muted-foreground"><Pencil className="h-3.5 w-3.5" /></button>
            <button onClick={onRemove} className="rounded p-1 hover:bg-red-100 text-destructive"><X className="h-3.5 w-3.5" /></button>
          </div>
        </td>
      )}
    </tr>
  );
}

// ── main page ──────────────────────────────────────────────────────────────────

export function ClientInvoicesPage() {
  const { confirm, dialog } = useBasicConfirmDialog();
  // Void and delete are sensitive (own PIN, verified by the invoice route); a
  // void also keeps a quick-pick reason (2026-11-14, simpler confirmations).
  const [secureAction, setSecureAction] = useState<{ kind: "void" | "delete"; id: string; label: string; creditNote: boolean } | null>(null);
  const [secureBusy, setSecureBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [clients, setClients] = useState<Client[]>([]);
  const [properties, setProperties] = useState<Property[]>([]);
  const [rates, setRates] = useState<Rate[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [selected, setSelected] = useState<Invoice | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // Generate dialog
  const [showGenerate, setShowGenerate] = useState(false);
  const [genClientId, setGenClientId] = useState("");
  const [genPropertyId, setGenPropertyId] = useState("");
  const [genPeriodStart, setGenPeriodStart] = useState("");
  const [genPeriodEnd, setGenPeriodEnd] = useState("");
  const [genPeriodBasis, setGenPeriodBasis] = useState<"SCHEDULED" | "SERVICE">("SCHEDULED");
  const [genGstEnabled, setGenGstEnabled] = useState(true);

  // Rate dialog
  const [showRates, setShowRates] = useState(false);
  const [ratePropertyId, setRatePropertyId] = useState("");
  const [rateJobType, setRateJobType] = useState("AIRBNB_TURNOVER");
  const [rateAmount, setRateAmount] = useState("");
  const [rateDesc, setRateDesc] = useState("");

  // Line edit state
  const [editingLineId, setEditingLineId] = useState<string | null>(null);
  const [lineEditDesc, setLineEditDesc] = useState("");
  const [lineEditQty, setLineEditQty] = useState("1");
  const [lineEditRate, setLineEditRate] = useState("0");

  // Local ordered copy of the selected invoice's lines (for drag + group-by-property).
  const [orderedLines, setOrderedLines] = useState<InvoiceLine[]>([]);
  const dndSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  useEffect(() => {
    setOrderedLines(selected?.lines ?? []);
  }, [selected]);

  // Add line dialog
  const [showAddLine, setShowAddLine] = useState(false);
  const [addLineDesc, setAddLineDesc] = useState("");
  const [addLineQty, setAddLineQty] = useState("1");
  const [addLineRate, setAddLineRate] = useState("0");

  // Send dialog
  const [showSend, setShowSend] = useState(false);
  // The send preview is fetched, not framed directly: the app refuses to be framed (2026-12-19).
  const sendPreviewHref = showSend && selected ? `/api/admin/invoices/${selected.id}/pdf?inline=1` : null;
  const { preview: sendPreview, retry: retrySendPreview } = useFramedPreview(sendPreviewHref, "pdf");
  const [sendEmail, setSendEmail] = useState("");
  const [sendReviewed, setSendReviewed] = useState(false);

  // Status filter
  const [statusFilter, setStatusFilter] = useState<string>("active");
  const [searchQ, setSearchQ] = useState("");

  async function load() {
    setLoading(true);
    const res = await fetch("/api/admin/invoices");
    const body = await res.json().catch(() => ({}));
    setLoading(false);
    if (!res.ok) { toast({ title: "Load failed", variant: "destructive" }); return; }
    setClients(body.clients ?? []);
    setProperties(body.properties ?? []);
    setRates(body.rates ?? []);
    setInvoices(body.invoices ?? []);
    if (!genClientId && body.clients?.[0]) setGenClientId(body.clients[0].id);
    if (!ratePropertyId && body.properties?.[0]) setRatePropertyId(body.properties[0].id);
  }

  async function loadInvoice(id: string) {
    const res = await fetch(`/api/admin/invoices/${id}`);
    const body = await res.json().catch(() => null);
    if (res.ok && body) setSelected(body);
  }

  useEffect(() => { load(); }, []);

  const filteredInvoices = useMemo(() => {
    let list = invoices;
    if (statusFilter === "active") list = list.filter((i) => i.status !== "VOID");
    else if (statusFilter !== "all") list = list.filter((i) => i.status === statusFilter);
    if (searchQ.trim()) {
      const q = searchQ.toLowerCase();
      list = list.filter((i) =>
        i.invoiceNumber.toLowerCase().includes(q) ||
        i.client.name.toLowerCase().includes(q) ||
        i.client.email?.toLowerCase().includes(q)
      );
    }
    return list;
  }, [invoices, statusFilter, searchQ]);

  const visibleProperties = useMemo(
    () => properties.filter((p) => !genClientId || p.clientId === genClientId),
    [properties, genClientId]
  );

  async function patch(id: string, data: object, successMsg: string) {
    setBusy(id);
    const res = await fetch(`/api/admin/invoices/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    const body = await res.json().catch(() => ({}));
    setBusy(null);
    if (!res.ok) { toast({ title: "Failed", description: body.error ? sensitiveVerificationText(body.error) : undefined, variant: "destructive" }); return false; }
    toast({ title: successMsg });
    await load();
    if (selected?.id === id) await loadInvoice(id);
    return true;
  }

  // ── Line ordering (group by property + drag) ──
  async function persistLineOrder(next: InvoiceLine[]) {
    setOrderedLines(next);
    if (selected) await patch(selected.id, { reorderLineIds: next.map((l) => l.id) }, "Line order saved");
  }
  function onLineDragEnd(e: DragEndEvent) {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const oldIndex = orderedLines.findIndex((l) => l.id === active.id);
    const newIndex = orderedLines.findIndex((l) => l.id === over.id);
    if (oldIndex < 0 || newIndex < 0) return;
    void persistLineOrder(arrayMove(orderedLines, oldIndex, newIndex));
  }
  function groupLinesByProperty() {
    const key = (l: InvoiceLine) => l.job?.property?.name ?? "￿"; // lines without a property sink to the end
    const next = orderedLines
      .map((l, i) => ({ l, i }))
      .sort((a, b) => key(a.l).localeCompare(key(b.l)) || a.i - b.i)
      .map((x) => x.l);
    void persistLineOrder(next);
  }

  // Manual status change (any → any) with guards for consequential moves. This
  // NEVER emails the client — that only happens via "Send to client".
  async function changeStatus(next: Invoice["status"]) {
    if (!selected || next === selected.status) return;
    const cur = selected.status;
    const notes: string[] = [];
    if (next === "SENT") notes.push("This marks it Sent WITHOUT emailing the client — use “Send to client” to actually email it.");
    if (next === "PAID") notes.push("This marks the invoice PAID and stamps the payment date; make sure payment was actually received.");
    if (next === "VOID") {
      setSecureAction({ kind: "void", id: selected.id, label: selected.invoiceNumber, creditNote: (selected as { kind?: string }).kind === "CREDIT_NOTE" });
      return;
    }
    if ((cur === "PAID" || cur === "SENT") && (next === "DRAFT" || next === "APPROVED")) {
      notes.push(`Moving back from ${STATUS_CONFIG[cur].label} to ${STATUS_CONFIG[next].label} is a manual correction.`);
    }
    if (selected.xeroInvoiceId) {
      notes.push("This invoice is already in Xero — changing status here does NOT change it in Xero; update it there too if needed.");
    }
    if (notes.length) {
      const ok = await confirm({
        title: `Set status to ${STATUS_CONFIG[next].label}?`,
        description: notes.join(" "),
        confirmLabel: `Set ${STATUS_CONFIG[next].label}`,
      });
      if (!ok) return;
    }
    await patch(selected.id, { status: next }, `Status set to ${STATUS_CONFIG[next].label}`);
  }

  async function generateInvoice() {
    if (!genClientId) { toast({ title: "Select a client", variant: "destructive" }); return; }
    setBusy("generate");
    const res = await fetch("/api/admin/invoices/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: genClientId,
        propertyId: genPropertyId || undefined,
        periodStart: genPeriodStart ? `${genPeriodStart}T00:00:00.000Z` : undefined,
        periodEnd: genPeriodEnd ? `${genPeriodEnd}T23:59:59.999Z` : undefined,
        periodBasis: genPeriodBasis,
        gstEnabled: genGstEnabled,
      }),
    });
    const body = await res.json().catch(() => ({}));
    setBusy(null);
    if (!res.ok) { toast({ title: "Generate failed", description: body.error, variant: "destructive" }); return; }
    const summary = body.generationSummary;
    const hasSummary = Number.isSafeInteger(summary?.includedJobCount) && summary.includedJobCount >= 0 &&
      Number.isSafeInteger(summary?.alreadyInvoicedJobCount) && summary.alreadyInvoicedJobCount >= 0;
    toast({ title: "Invoice draft created", ...(hasSummary ? {
      description: `${summary.includedJobCount} job(s) included. ${summary.alreadyInvoicedJobCount} job(s) already on another non-void invoice, including drafts.`,
    } : {}) });
    setShowGenerate(false);
    await load();
    await loadInvoice(body.id);
    setSelected(body);
  }

  async function saveRate() {
    if (!ratePropertyId || !rateAmount) { toast({ title: "Property and amount required", variant: "destructive" }); return; }
    setBusy("rate");
    const res = await fetch("/api/admin/property-client-rates", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ propertyId: ratePropertyId, jobType: rateJobType, baseCharge: Number(rateAmount), defaultDescription: rateDesc || undefined }),
    });
    const body = await res.json().catch(() => ({}));
    setBusy(null);
    if (!res.ok) { toast({ title: "Rate save failed", description: body.error, variant: "destructive" }); return; }
    toast({ title: "Rate saved" });
    await load();
  }

  async function sendInvoice() {
    if (!selected) return;
    // Without a loaded preview the sender may still send, after confirming it (recorded).
    const previewSkipped = sendPreview.state !== "ready";
    if (previewSkipped) {
      const ok = await confirm({
        title: "Send anyway?",
        description: `The invoice preview has not loaded${sendPreview.state === "failed" ? ` (${sendPreview.message})` : ""}. Send ${selected.invoiceNumber} without seeing it? This is recorded in the invoice history.`,
        confirmLabel: "Send anyway",
      });
      if (!ok) return;
    }
    setBusy("send");
    // A manual send: when a sending safeguard stops it, an ADMIN or OPS_MANAGER is asked "Send anyway?".
    const res = await sendWithSafeguardOverride(`/api/admin/invoices/${selected.id}/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...(sendEmail ? { to: sendEmail } : {}), ...(previewSkipped ? { previewSkipped: true } : {}) }),
    });
    const body = await res.json().catch(() => ({}));
    setBusy(null);
    if (!res.ok) { toast({ title: "Send failed", description: body.error, variant: "destructive" }); return; }
    toast({ title: "Invoice sent" });
    setShowSend(false);
    setSendEmail("");
    await load();
    await loadInvoice(selected.id);
  }

  async function pushToXero() {
    if (!selected) return;
    setBusy("xero");
    const res = await fetch(`/api/admin/invoices/${selected.id}/xero-push`, { method: "POST" });
    const body = await res.json().catch(() => ({}));
    setBusy(null);
    if (!res.ok) {
      toast({ title: "Xero export failed", description: body.error, variant: "destructive" });
      return;
    }
    toast({ title: "Sent to Xero", description: "Created a draft invoice in Xero with all line items." });
    await load();
    await loadInvoice(selected.id);
  }

  async function deleteInvoice(id: string, security?: SensitiveCredentialsInput): Promise<boolean> {
    setBusy(`delete-${id}`);
    const res = await fetch(`/api/admin/invoices/${id}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ security: security ?? {} }),
    });
    const body = await res.json().catch(() => ({}));
    setBusy(null);
    if (!res.ok) { toast({ title: "Delete failed", description: body.error ? sensitiveVerificationText(body.error) : undefined, variant: "destructive" }); return false; }
    toast({ title: "Invoice deleted" });
    if (selected?.id === id) setSelected(null);
    await load();
    return true;
  }

  async function runSecureAction(security?: SensitiveCredentialsInput, reason?: string) {
    if (!secureAction) return;
    setSecureBusy(true);
    try {
      const done = secureAction.kind === "delete"
        ? await deleteInvoice(secureAction.id, security)
        : await patch(secureAction.id, { status: "VOID", voidReason: reason, security: security ?? {} }, "Invoice voided");
      if (done) setSecureAction(null);
    } finally {
      setSecureBusy(false);
    }
  }

  async function saveLine(invoiceId: string, lineId: string) {
    const unitPrice = Number(lineEditRate);
    const quantity = Number(lineEditQty);
    if (!Number.isFinite(unitPrice) || !Number.isFinite(quantity) || quantity <= 0) {
      toast({ title: "Invalid values", variant: "destructive" }); return;
    }
    const ok = await patch(invoiceId, {
      updateLines: [{ id: lineId, description: lineEditDesc, quantity, unitPrice }]
    }, "Line updated");
    if (ok) setEditingLineId(null);
  }

  async function addLine(invoiceId: string) {
    const unitPrice = Number(addLineRate);
    const quantity = Number(addLineQty);
    if (!addLineDesc.trim() || !Number.isFinite(unitPrice) || !Number.isFinite(quantity) || quantity <= 0) {
      toast({ title: "Fill in all fields", variant: "destructive" }); return;
    }
    const ok = await patch(invoiceId, {
      addLine: { description: addLineDesc.trim(), quantity, unitPrice, category: "SERVICE" }
    }, "Line added");
    if (ok) { setShowAddLine(false); setAddLineDesc(""); setAddLineQty("1"); setAddLineRate("0"); }
  }

  const statusCounts = useMemo(() => {
    const counts: Record<string, number> = { all: invoices.length, active: 0 };
    for (const inv of invoices) {
      counts[inv.status] = (counts[inv.status] ?? 0) + 1;
      if (inv.status !== "VOID") counts.active++;
    }
    return counts;
  }, [invoices]);

  return (
    <div className="space-y-6">
      {dialog}
      <TwoStepConfirmDialog
        open={Boolean(secureAction)}
        onOpenChange={(open) => { if (!open && !secureBusy) setSecureAction(null); }}
        title={secureAction ? `${secureAction.kind === "void" ? "Void" : "Delete"} ${secureAction.label}?` : "Confirm"}
        description={secureAction?.kind === "void"
          ? "It stops counting as owed and its work can go on a new invoice. The number is not reused."
          : "The draft and its lines are removed. This cannot be undone."}
        confirmLabel={secureAction?.kind === "void" ? "Void invoice" : "Delete invoice"}
        cancelLabel="Cancel"
        requireSecurityVerification
        reasonChoices={secureAction?.kind === "void" ? (secureAction.creditNote ? REASON_CHOICES.creditNoteVoid : REASON_CHOICES.invoiceVoid) : undefined}
        loading={secureBusy}
        onConfirm={(security, reason) => void runSecureAction(security, reason)}
      />
      <PageHeader
        icon={<Wallet />}
        title="Invoices"
        description="Generate, approve, and send client invoices with payment details."
        actions={
          <>
            <Button variant="outline" size="sm" onClick={() => setShowRates(true)}>
              Billing rates
            </Button>
            <Button onClick={() => setShowGenerate(true)}>
              <Plus className="mr-1.5 h-4 w-4" />
              Generate invoice
            </Button>
            <Button variant="ghost" size="sm" onClick={load} disabled={loading}>
              <RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} />
            </Button>
          </>
        }
      />

      {/* Two-column layout */}
      <div className="grid gap-4 lg:grid-cols-[360px_minmax(0,1fr)]">
        {/* Invoice list */}
        <div className="space-y-3">
          {/* Filter bar */}
          <div className="flex flex-wrap gap-1.5">
            {[
              { key: "active", label: "Active" },
              { key: "DRAFT", label: "Draft" },
              { key: "APPROVED", label: "Approved" },
              { key: "SENT", label: "Sent" },
              { key: "PAID", label: "Paid" },
              { key: "all", label: "All" },
            ].map(({ key, label }) => (
              <button
                key={key}
                onClick={() => setStatusFilter(key)}
                className={cn(
                  "rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors",
                  statusFilter === key
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border text-muted-foreground hover:border-foreground hover:text-foreground"
                )}
              >
                {label}
                {statusCounts[key] != null ? ` (${statusCounts[key]})` : ""}
              </button>
            ))}
          </div>
          <Input
            placeholder="Search by client or invoice #…"
            value={searchQ}
            onChange={(e) => setSearchQ(e.target.value)}
            className="h-9 text-sm"
          />
          <div className="space-y-1.5 overflow-y-auto" style={{ maxHeight: "calc(100vh - 300px)" }}>
            {loading ? (
              <p className="py-8 text-center text-sm text-muted-foreground">Loading…</p>
            ) : filteredInvoices.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">No invoices found.</p>
            ) : (
              filteredInvoices.map((inv) => {
                const cfg = STATUS_CONFIG[inv.status];
                return (
                  <button
                    key={inv.id}
                    onClick={() => loadInvoice(inv.id)}
                    className={cn(
                      "w-full rounded-xl border px-4 py-3 text-left transition-colors",
                      selected?.id === inv.id
                        ? "border-primary bg-primary/5"
                        : "border-border hover:bg-muted/40"
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold">{inv.invoiceNumber}</span>
                      <span className={cn("rounded-full border px-2 py-0.5 text-[10px] font-bold", cfg.color)}>{cfg.label}</span>
                    </div>
                    <p className="mt-0.5 text-xs text-muted-foreground">{inv.client.name}</p>
                    <div className="mt-1 flex items-center justify-between">
                      <span className="text-xs text-muted-foreground">{fmtDate(inv.createdAt)}</span>
                      <span className="text-sm font-semibold">{money(inv.totalAmount)}</span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Invoice detail */}
        <div>
          {!selected ? (
            <div className="flex h-64 items-center justify-center rounded-2xl border border-dashed text-sm text-muted-foreground">
              <div className="text-center">
                <FileText className="mx-auto mb-3 h-8 w-8 opacity-30" />
                Select an invoice to view details
              </div>
            </div>
          ) : (
            <Card>
              <CardHeader className="pb-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <CardTitle className="text-lg">{selected.invoiceNumber}</CardTitle>
                      <span className={cn("rounded-full border px-2.5 py-0.5 text-xs font-bold", STATUS_CONFIG[selected.status].color)}>
                        {STATUS_CONFIG[selected.status].label}
                      </span>
                    </div>
                    <p className="text-sm text-muted-foreground mt-0.5">{selected.client.name} · {selected.client.email}</p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {/* Status transitions */}
                    {selected.status === "DRAFT" && (
                      <Button size="sm" onClick={() => patch(selected.id, { status: "APPROVED" }, "Invoice approved")} disabled={busy === selected.id}>
                        <Check className="mr-1 h-3.5 w-3.5" /> Approve
                      </Button>
                    )}
                    {(selected.status === "DRAFT" || selected.status === "APPROVED") && (
                      <Button size="sm" variant="outline" onClick={() => { setShowSend(true); setSendEmail(selected.client.email ?? ""); setSendReviewed(false); }}>
                        <Send className="mr-1 h-3.5 w-3.5" /> Send to client
                      </Button>
                    )}
                    {selected.status === "SENT" && (
                      <Button size="sm" onClick={() => patch(selected.id, { status: "PAID" }, "Marked as paid")} disabled={busy === selected.id}>
                        <Check className="mr-1 h-3.5 w-3.5" /> Mark as paid
                      </Button>
                    )}
                    {selected.status !== "VOID" && selected.status !== "PAID" && (
                      <Button size="sm" variant="outline" className="text-destructive hover:text-destructive"
                        onClick={() => setSecureAction({ kind: "void", id: selected.id, label: selected.invoiceNumber, creditNote: (selected as { kind?: string }).kind === "CREDIT_NOTE" })} disabled={busy === selected.id}>
                        Void
                      </Button>
                    )}
                    {/* Manual status override (any → any, with guards) */}
                    <Select value={selected.status} onValueChange={(v) => changeStatus(v as Invoice["status"])}>
                      <SelectTrigger className="h-8 w-[140px] text-xs" title="Manually set the invoice status">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {(["DRAFT", "APPROVED", "SENT", "PAID", "VOID"] as const).map((s) => (
                          <SelectItem key={s} value={s} className="text-xs">{STATUS_CONFIG[s].label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Button size="sm" variant="outline" onClick={() => downloadFromApi(`/api/admin/invoices/${selected.id}/pdf`, `${selected.invoiceNumber.toLowerCase()}.pdf`)}>
                      <Download className="mr-1 h-3.5 w-3.5" /> PDF
                    </Button>
                    {selected.status !== "VOID" && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={pushToXero}
                        disabled={busy === "xero"}
                        title="Create this invoice as a draft in Xero with all line items and descriptions"
                      >
                        <Building2 className="mr-1 h-3.5 w-3.5" />
                        {busy === "xero" ? "Sending…" : selected.xeroExportedAt ? "Update in Xero" : "Send to Xero"}
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive"
                      onClick={() => setSecureAction({ kind: "delete", id: selected.id, label: selected.invoiceNumber, creditNote: false })}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              </CardHeader>

              <CardContent className="space-y-4">
                {/* Meta row */}
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 text-sm">
                  <div className="rounded-lg border p-2.5">
                    <p className="text-xs text-muted-foreground mb-0.5">Created</p>
                    <p className="font-medium">{fmtDate(selected.createdAt)}</p>
                  </div>
                  <div className="rounded-lg border p-2.5">
                    <p className="text-xs text-muted-foreground mb-0.5">Period</p>
                    <p className="font-medium text-xs">
                      {selected.periodStart && selected.periodEnd
                        ? `${fmtDate(selected.periodStart)} – ${fmtDate(selected.periodEnd)}`
                        : "—"}
                    </p>
                  </div>
                  <div className="rounded-lg border p-2.5">
                    <p className="text-xs text-muted-foreground mb-0.5">Sent</p>
                    <p className="font-medium text-xs">{selected.sentAt ? fmtDateFull(selected.sentAt) : "Not sent"}</p>
                  </div>
                  <div className="rounded-lg border p-2.5">
                    <p className="text-xs text-muted-foreground mb-0.5">Paid</p>
                    <p className="font-medium text-xs">{selected.paidAt ? fmtDate(selected.paidAt) : "Not paid"}</p>
                  </div>
                </div>

                {/* Line items */}
                <div>
                  <div className="mb-2 flex items-center justify-between">
                    <p className="text-sm font-semibold">Line items</p>
                    {selected.status === "DRAFT" && (
                      <div className="flex items-center gap-2">
                        <Button size="sm" variant="outline" onClick={groupLinesByProperty} disabled={orderedLines.length < 2}>
                          <Layers className="mr-1 h-3.5 w-3.5" /> Group by property
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => setShowAddLine(true)}>
                          <Plus className="mr-1 h-3.5 w-3.5" /> Add line
                        </Button>
                      </div>
                    )}
                  </div>
                  {selected.status === "DRAFT" && orderedLines.length > 1 && (
                    <p className="mb-1.5 text-xs text-muted-foreground">Drag the handle to reorder lines. Use “Group by property” to cluster them, then fine-tune.</p>
                  )}
                  <div className="rounded-xl border overflow-hidden">
                    <DndContext sensors={dndSensors} collisionDetection={closestCenter} onDragEnd={onLineDragEnd}>
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="border-b bg-muted/40 text-xs text-muted-foreground">
                            <th className="px-3 py-2 text-left font-medium">Description</th>
                            <th className="px-3 py-2 text-right font-medium w-16">Qty</th>
                            <th className="px-3 py-2 text-right font-medium w-24">Rate</th>
                            <th className="px-3 py-2 text-right font-medium w-24">Total</th>
                            {selected.status === "DRAFT" && <th className="px-3 py-2 w-16" />}
                          </tr>
                        </thead>
                        <SortableContext items={orderedLines.map((l) => l.id)} strategy={verticalListSortingStrategy}>
                          <tbody className="divide-y">
                            {orderedLines.map((line, idx) => {
                              const prop = line.job?.property?.name ?? "Other charges";
                              const prevProp = idx > 0 ? (orderedLines[idx - 1].job?.property?.name ?? "Other charges") : null;
                              const showHeader = prop !== prevProp;
                              return (
                                <React.Fragment key={line.id}>
                                  {showHeader && (
                                    <tr className="bg-muted/30">
                                      <td colSpan={selected.status === "DRAFT" ? 5 : 4} className="px-3 py-1.5">
                                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
                                          <Building2 className="h-3 w-3" /> {prop}
                                        </span>
                                      </td>
                                    </tr>
                                  )}
                                  <SortableLineRow
                                    line={line}
                                    isDraft={selected.status === "DRAFT"}
                                    isEditing={editingLineId === line.id}
                                    colSpanActions={selected.status === "DRAFT"}
                                    lineEditDesc={lineEditDesc}
                                    lineEditQty={lineEditQty}
                                    lineEditRate={lineEditRate}
                                    setLineEditDesc={setLineEditDesc}
                                    setLineEditQty={setLineEditQty}
                                    setLineEditRate={setLineEditRate}
                                    onStartEdit={() => { setEditingLineId(line.id); setLineEditDesc(line.description); setLineEditQty(String(line.quantity)); setLineEditRate(String(line.unitPrice)); }}
                                    onSave={() => saveLine(selected.id, line.id)}
                                    onCancel={() => setEditingLineId(null)}
                                    onRemove={() => patch(selected.id, { removeLineId: line.id }, "Line removed")}
                                  />
                                </React.Fragment>
                              );
                            })}
                          </tbody>
                        </SortableContext>
                      </table>
                    </DndContext>
                  </div>
                </div>

                {/* Totals */}
                <div className="flex justify-end">
                  <div className="w-64 space-y-1 text-sm">
                    <div className="flex justify-between text-muted-foreground">
                      <span>Subtotal</span><span>{money(selected.subtotal)}</span>
                    </div>
                    {selected.gstEnabled !== false && Number(selected.gstAmount) > 0 && (
                      <div className="flex justify-between text-muted-foreground">
                        <span>GST (10%)</span><span>{money(selected.gstAmount)}</span>
                      </div>
                    )}
                    {selected.gstEnabled === false && (
                      <div className="flex justify-between text-muted-foreground">
                        <span>GST</span><span>Not applicable</span>
                      </div>
                    )}
                    <div className="flex justify-between border-t pt-2 text-base font-bold">
                      <span>Total (AUD)</span><span>{money(selected.totalAmount)}</span>
                    </div>
                    {selected.status === "DRAFT" && (
                      <button
                        onClick={async () => {
                          const newGst = !selected.gstEnabled;
                          const res = await fetch(`/api/admin/invoices/${selected.id}`, {
                            method: "PATCH",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({ gstEnabled: newGst }),
                          });
                          if (res.ok) {
                            toast({ title: newGst ? "GST enabled" : "GST disabled" });
                            await loadInvoice(selected.id);
                          }
                        }}
                        className="w-full mt-1 text-xs text-muted-foreground hover:text-foreground underline"
                      >
                        {selected.gstEnabled ? "Disable GST" : "Enable GST (10%)"}
                      </button>
                    )}
                    {selected.status === "PAID" && selected.paidAt && (
                      <div className="rounded-lg bg-green-50 border border-green-200 px-3 py-2 text-xs text-green-800 font-medium text-center mt-1">
                        Paid {fmtDate(selected.paidAt)}
                      </div>
                    )}
                  </div>
                </div>
              </CardContent>
            </Card>
          )}
        </div>
      </div>

      {/* ── Generate dialog ── */}
      <Dialog open={showGenerate} onOpenChange={setShowGenerate}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Generate invoice</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label>Client</Label>
              <Select value={genClientId} onValueChange={(v) => { setGenClientId(v); setGenPropertyId(""); }}>
                <SelectTrigger><SelectValue placeholder="Select client…" /></SelectTrigger>
                <SelectContent>
                  {clients.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Property <span className="text-muted-foreground">(optional — defaults to all)</span></Label>
              <Select value={genPropertyId || "__all__"} onValueChange={(v) => setGenPropertyId(v === "__all__" ? "" : v)}>
                <SelectTrigger><SelectValue placeholder="All properties" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__all__">All properties</SelectItem>
                  {visibleProperties.map((p) => <SelectItem key={p.id} value={p.id}>{p.name} — {p.suburb}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Period from</Label>
                <Input type="date" value={genPeriodStart} onChange={(e) => setGenPeriodStart(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label>Period to</Label>
                <Input type="date" value={genPeriodEnd} onChange={(e) => setGenPeriodEnd(e.target.value)} />
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              Includes started or finished jobs in the selected period. Skipped cleans, unstarted work and
              jobs already on a non-void invoice (including drafts) are excluded. Missing rates must be resolved
              before generation. Approved shopping reimbursements are included automatically.
            </p>
            <div className="space-y-2">
              <Label htmlFor="invoice-period-basis">Bill jobs by</Label>
              <select id="invoice-period-basis" className="w-full rounded-md border bg-background px-3 py-2 text-sm"
                value={genPeriodBasis} onChange={event => setGenPeriodBasis(event.target.value as "SCHEDULED" | "SERVICE")}>
                <option value="SCHEDULED">Scheduled date - matches the date printed on each line</option>
                <option value="SERVICE">Completion date - scheduled date for unfinished work</option>
              </select>
              <p className="text-xs text-muted-foreground">Applies when a period is set. Completion date can differ from the scheduled date printed on the invoice.</p>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="checkbox"
                id="gen-gst"
                checked={genGstEnabled}
                onChange={(e) => setGenGstEnabled(e.target.checked)}
                className="h-4 w-4 rounded border-border-strong"
              />
              <label htmlFor="gen-gst" className="text-sm font-medium">Include GST (10%)</label>
            </div>
            <Button className="w-full" onClick={generateInvoice} disabled={busy === "generate" || !genClientId}>
              {busy === "generate" ? "Generating…" : "Generate draft invoice"}
              {busy !== "generate" && <ChevronRight className="ml-1 h-4 w-4" />}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Send dialog (with preview + verification) ── */}
      <Dialog open={showSend} onOpenChange={setShowSend}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>Review &amp; send invoice to client</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              Review the exact PDF the client will receive. Sending emails them immediately and marks the invoice as Sent — this can’t be undone.
            </p>
            {selected && (
              <div className="rounded-lg border overflow-hidden bg-muted/20">
                <FramedPreviewFrame preview={sendPreview} title="Invoice preview" href={sendPreviewHref} onRetry={retrySendPreview} className="h-[52vh] w-full" />
              </div>
            )}
            {selected && (
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label>Send to email</Label>
                  <Input type="email" value={sendEmail} onChange={(e) => setSendEmail(e.target.value)} placeholder={selected.client.email} />
                  <p className="text-xs text-muted-foreground">Leave blank to use the client’s delivery profile.</p>
                </div>
                <div className="rounded-lg border p-3 space-y-1 text-sm">
                  <div className="flex justify-between"><span className="text-muted-foreground">Invoice</span><span className="font-semibold">{selected.invoiceNumber}</span></div>
                  <div className="flex justify-between"><span className="text-muted-foreground">Client</span><span>{selected.client.name}</span></div>
                  <div className="flex justify-between"><span className="text-muted-foreground">Total</span><span className="font-bold">{money(selected.totalAmount)}</span></div>
                </div>
              </div>
            )}
            <label className="flex items-start gap-2 rounded-lg border border-border bg-muted/30 p-2.5 text-sm">
              <input type="checkbox" className="mt-0.5" checked={sendReviewed} onChange={(e) => setSendReviewed(e.target.checked)} />
              <span>I’ve reviewed the invoice above and confirm it’s correct to send to the client.</span>
            </label>
            <Button className="w-full" onClick={sendInvoice} disabled={busy === "send" || !sendReviewed}>
              <Mail className="mr-2 h-4 w-4" />
              {busy === "send" ? "Sending…" : "Send invoice to client"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Add line dialog ── */}
      <Dialog open={showAddLine} onOpenChange={setShowAddLine}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Add line item</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label>Description</Label>
              <Input value={addLineDesc} onChange={(e) => setAddLineDesc(e.target.value)} placeholder="e.g. Additional cleaning fee" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Quantity</Label>
                <Input type="number" min={0.01} step={0.5} value={addLineQty} onChange={(e) => setAddLineQty(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label>Unit price</Label>
                <Input type="number" min={0} step={0.01} value={addLineRate} onChange={(e) => setAddLineRate(e.target.value)} />
              </div>
            </div>
            <div className="flex justify-between rounded-lg border p-3 text-sm">
              <span className="text-muted-foreground">Line total</span>
              <span className="font-bold">{money(Number(addLineQty) * Number(addLineRate))}</span>
            </div>
            <Button className="w-full" onClick={() => selected && addLine(selected.id)} disabled={busy === selected?.id}>
              Add line
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Billing rates dialog ── */}
      <Dialog open={showRates} onOpenChange={setShowRates}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Billing rates</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>Property</Label>
                <Select value={ratePropertyId} onValueChange={setRatePropertyId}>
                  <SelectTrigger><SelectValue placeholder="Select property…" /></SelectTrigger>
                  <SelectContent>
                    {properties.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Job type</Label>
                <Select value={rateJobType} onValueChange={setRateJobType}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {JOB_TYPES.map((t) => <SelectItem key={t} value={t}>{t.replace(/_/g, " ")}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Base charge ($)</Label>
                <Input type="number" min={0} step={0.01} value={rateAmount} onChange={(e) => setRateAmount(e.target.value)} placeholder="0.00" />
              </div>
              <div className="space-y-1.5">
                <Label>Default description</Label>
                <Input value={rateDesc} onChange={(e) => setRateDesc(e.target.value)} placeholder="Optional" />
              </div>
            </div>
            <Button onClick={saveRate} disabled={busy === "rate"}>
              {busy === "rate" ? "Saving…" : "Save rate"}
            </Button>

            <div className="border-t pt-3 space-y-1.5">
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Saved rates</p>
              {rates.length === 0 ? (
                <p className="text-sm text-muted-foreground">No rates saved yet.</p>
              ) : (
                <div className="space-y-1 max-h-56 overflow-y-auto">
                  {rates.map((r) => (
                    <div key={r.id} className="flex items-center justify-between rounded-lg border px-3 py-2 text-sm">
                      <div>
                        <p className="font-medium">{r.property.name}</p>
                        <p className="text-xs text-muted-foreground">{r.property.client?.name} · {r.jobType.replace(/_/g, " ")}</p>
                      </div>
                      <span className="font-semibold">{money(r.baseCharge)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

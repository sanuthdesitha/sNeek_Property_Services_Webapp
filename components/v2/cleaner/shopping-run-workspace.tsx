"use client";

/**
 * Estate cleaner shopping-run executor. Same endpoints + payloads as the live
 * workspace (components/inventory/shopping-run-workspace.tsx), on the cleaner
 * API base (so ownerScope is CLEANER, never the admin on-hand ledger):
 *   GET   {apiBase}/{runId}            → RunDetail
 *   PATCH {apiBase}/{runId}            { name, status, planningScope, startedAt,
 *           completedAt, payment, shoppingTime, rows }
 *   GET   {apiBase}/{runId}/pdf        → PDF blob
 *   POST  /api/uploads/direct          (receipt files, folder=shopping-receipts)
 */
import { postUploadForm } from "@/lib/uploads/upload-form";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  Download,
  Play,
  Plus,
  Receipt,
  RefreshCw,
  Save,
  ShoppingBag,
  Trash2,
  Upload,
} from "lucide-react";
import {
  EAlert,
  EButton,
  ECard,
  ECardBody,
  ECardHeader,
  ECardTitle,
} from "@/components/v2/ui/primitives";
import { EChip, ECheckbox, EField, EInput, ESelect, ETextarea } from "@/components/v2/cleaner/fields";
import {
  DEFAULT_SHOPPING_GROUP_MODE,
  SHOPPING_GROUP_MODES,
  SHOPPING_GROUP_MODE_LABELS,
  groupShoppingRows,
  normalizeShoppingGroupMode,
  type ShoppingGroupMode,
} from "@/lib/inventory/shopping-grouping";
import { toast } from "@/hooks/use-toast";
import { EConfirmButton } from "@/components/v2/admin/estate-kit";

type RunStatus = "DRAFT" | "IN_PROGRESS" | "COMPLETED";
type PaymentMethod =
  | "COMPANY_CARD"
  | "CLIENT_CARD"
  | "CLEANER_PERSONAL_CARD"
  | "ADMIN_PERSONAL_CARD"
  | "CASH"
  | "BANK_TRANSFER"
  | "OTHER";
type PaidByScope = "COMPANY" | "CLIENT" | "CLEANER" | "ADMIN" | "OTHER";
type Attachment = { key: string; url: string; name: string; mimeType?: string; sizeBytes?: number };

type RunRow = {
  propertyId: string;
  propertyName: string;
  suburb: string;
  itemId: string;
  isCustom?: boolean;
  itemName: string;
  category: string;
  supplier: string | null;
  unit: string;
  onHand: number;
  parLevel: number;
  reorderThreshold: number;
  needed: number;
  plannedQty: number;
  include: boolean;
  purchased: boolean;
  actualPurchasedQty?: number;
  actualUnitCost?: number | null;
  actualLineCost?: number | null;
  note?: string;
  priority?: "Emergency" | "High" | "Medium";
  estimatedUnitCost?: number | null;
  estimatedLineCost?: number | null;
};

type ShoppingTime = {
  requestedMinutes: number;
  note?: string;
  status: "NOT_REQUESTED" | "PENDING" | "APPROVED" | "INVOICED" | "PAID";
  approvedMinutes: number;
  approvedRate?: number | null;
  approvedAmount: number;
  approvedAt?: string | null;
  invoicedAt?: string | null;
  paidAt?: string | null;
};

type RunDetail = {
  id: string;
  name: string;
  status: RunStatus;
  planningScope: string;
  ownerScope: "CLIENT" | "CLEANER";
  ownerName: string;
  updatedAt: string;
  startedAt?: string | null;
  completedAt?: string | null;
  payment?: {
    method: PaymentMethod;
    paidByScope: PaidByScope;
    paidByUserId?: string | null;
    paidByName?: string | null;
    note?: string;
    receipts: Attachment[];
  };
  rows: RunRow[];
  totals?: { estimatedTotalCost?: number; actualTotalCost?: number };
  clientChargeStatus?: string;
  cleanerReimbursementStatus?: string;
  shoppingTime?: ShoppingTime;
};

type CustomDraft = {
  propertyId: string;
  itemName: string;
  category: string;
  unit: string;
  qty: string;
  unitCost: string;
  note: string;
};
type CatalogItem = { id: string; name: string; category: string; unit: string; supplier: string | null };

function formatRunStatus(status: RunStatus) {
  if (status === "IN_PROGRESS") return "Shopping in progress";
  if (status === "COMPLETED") return "Submitted for admin review";
  return "Draft planning";
}
function derivePaidByScope(method: PaymentMethod, ownerScope: "CLIENT" | "CLEANER"): PaidByScope {
  switch (method) {
    case "CLIENT_CARD":
      return "CLIENT";
    case "CLEANER_PERSONAL_CARD":
      return "CLEANER";
    case "ADMIN_PERSONAL_CARD":
      return "ADMIN";
    case "COMPANY_CARD":
      return "COMPANY";
    case "CASH":
    case "BANK_TRANSFER":
    case "OTHER":
      return ownerScope === "CLIENT" ? "CLIENT" : "CLEANER";
    default:
      return ownerScope === "CLIENT" ? "CLIENT" : "COMPANY";
  }
}
function paymentGuidance(method: PaymentMethod, ownerScope: "CLIENT" | "CLEANER") {
  const scope = derivePaidByScope(method, ownerScope);
  if (scope === "CLIENT") return "Client-paid purchase. No reimbursement is needed.";
  if (scope === "CLEANER")
    return "Cleaner-paid purchase. Admin approval is required before reimbursement goes to the next cleaner invoice.";
  if (scope === "ADMIN") return "Admin-paid purchase. Cleaner reimbursement is not needed.";
  return "Company-paid purchase. Cleaner reimbursement is not needed.";
}
/** "NOT_REQUIRED" → "Not required"; missing stays missing (never a fake value). */
function enumLabel(value: string | null | undefined): string | null {
  if (!value) return null;
  const words = value.toLowerCase().replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function money(value: number | null | undefined) {
  return `$${Number(value ?? 0).toFixed(2)}`;
}
function timeLabel(value?: string | null) {
  if (!value) return "-";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "-" : date.toLocaleString("en-AU");
}

/** The cleaner's view of where their out-of-pocket claim stands. */
function reimbursementLabel(status: string | undefined): string {
  switch (status) {
    case "PENDING_APPROVAL":
      return "Waiting for office approval";
    case "READY":
      return "Approved — will be on your next pay or invoice";
    case "INVOICED":
      return "On your invoice";
    case "REIMBURSED":
      return "Reimbursed";
    default:
      return "Not applicable";
  }
}

export function ShoppingRunWorkspace({
  apiBase,
  runId,
  backHref,
  backLabel,
  title,
  defaultGroupMode = DEFAULT_SHOPPING_GROUP_MODE,
}: {
  apiBase: string;
  runId: string;
  backHref: string;
  backLabel: string;
  title: string;
  /** Admin-configured starting grouping (Inventory hub → Shopping runs). */
  defaultGroupMode?: ShoppingGroupMode;
}) {
  const [groupMode, setGroupMode] = useState<ShoppingGroupMode>(() =>
    normalizeShoppingGroupMode(defaultGroupMode)
  );
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [run, setRun] = useState<RunDetail | null>(null);
  const [catalogItems, setCatalogItems] = useState<CatalogItem[]>([]);
  const [purchaseItemId, setPurchaseItemId] = useState("");
  const [customDraft, setCustomDraft] = useState<CustomDraft>({
    propertyId: "",
    itemName: "",
    category: "Custom purchase",
    unit: "unit",
    qty: "1",
    unitCost: "",
    note: "",
  });

  async function loadRun() {
    setLoading(true);
    try {
      const res = await fetch(`${apiBase}/${runId}`, { cache: "no-store" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? "Could not load shopping run.");
      setRun(body as RunDetail);
      setCatalogItems(Array.isArray(body.catalogItems) ? body.catalogItems : []);
    } catch (error: any) {
      toast({ title: "Shopping run failed", description: error?.message, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadRun();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiBase, runId]);

  // Grouping is a pure lib function (lib/inventory/shopping-grouping.ts) so the
  // cleaner run, the client run and the unit tests all bundle lines identically.
  const grouped = useMemo(
    () => groupShoppingRows((run?.rows ?? []).filter((e) => !e.isCustom), groupMode),
    [run, groupMode]
  );

  const customRows = useMemo(() => (run?.rows ?? []).filter((e) => e.isCustom), [run]);

  const propertyOptions = useMemo(() => {
    if (!run) return [] as Array<{ propertyId: string; propertyName: string; suburb: string }>;
    const seen = new Map<string, { propertyId: string; propertyName: string; suburb: string }>();
    for (const row of run.rows) {
      if (!seen.has(row.propertyId)) {
        seen.set(row.propertyId, { propertyId: row.propertyId, propertyName: row.propertyName, suburb: row.suburb });
      }
    }
    return Array.from(seen.values());
  }, [run]);

  useEffect(() => {
    if (run?.ownerScope === "CLIENT" && !customDraft.propertyId && propertyOptions.length) setCustomDraft(previous => ({ ...previous, propertyId: propertyOptions[0].propertyId }));
  }, [run?.ownerScope, customDraft.propertyId, propertyOptions]);

  const summary = useMemo(() => {
    if (!run) return { lines: 0, planned: 0, purchased: 0, estimated: 0, actual: 0 };
    return {
      lines: run.rows.length,
      planned: run.rows.filter((r) => r.include).reduce((s, r) => s + Number(r.plannedQty || 0), 0),
      purchased: run.rows.filter((r) => r.purchased).reduce((s, r) => s + Number(r.actualPurchasedQty || 0), 0),
      estimated: run.rows.reduce((s, r) => s + Number(r.estimatedLineCost || 0), 0),
      actual: run.rows.reduce((s, r) => s + Number(r.actualLineCost || 0), 0),
    };
  }, [run]);

  function updateRow(itemId: string, propertyId: string, patch: Partial<RunRow>) {
    setRun((prev) => {
      if (!prev) return prev;
      const nextRows = prev.rows.map((row) => {
        if (row.itemId !== itemId || row.propertyId !== propertyId) return row;
        const next = { ...row, ...patch };
        const actualPurchasedQty = Number(next.actualPurchasedQty || 0);
        const actualUnitCost = next.actualUnitCost == null ? null : Number(next.actualUnitCost || 0);
        next.actualLineCost = actualUnitCost == null ? null : actualPurchasedQty * actualUnitCost;
        const estimatedUnitCost = next.estimatedUnitCost == null ? actualUnitCost : Number(next.estimatedUnitCost || 0);
        next.estimatedUnitCost = estimatedUnitCost;
        next.estimatedLineCost =
          estimatedUnitCost == null ? null : Math.max(0, Number(next.plannedQty || 0)) * estimatedUnitCost;
        return next;
      });
      return { ...prev, rows: nextRows };
    });
  }

  function updatePayment(patch: Partial<NonNullable<RunDetail["payment"]>>) {
    setRun((prev) => {
      if (!prev) return prev;
      const nextMethod = (patch.method ??
        prev.payment?.method ??
        (prev.ownerScope === "CLIENT" ? "CLIENT_CARD" : "COMPANY_CARD")) as PaymentMethod;
      const basePayment = prev.payment ?? {
        method: prev.ownerScope === "CLIENT" ? "CLIENT_CARD" : "COMPANY_CARD",
        paidByScope: prev.ownerScope === "CLIENT" ? "CLIENT" : "COMPANY",
        receipts: [],
      };
      return {
        ...prev,
        payment: {
          ...basePayment,
          ...patch,
          method: nextMethod,
          paidByScope: derivePaidByScope(nextMethod, prev.ownerScope),
        },
      };
    });
  }

  function setTime(patch: Partial<ShoppingTime>) {
    setRun((prev) =>
      prev
        ? {
            ...prev,
            shoppingTime: {
              requestedMinutes: prev.shoppingTime?.requestedMinutes ?? 0,
              note: prev.shoppingTime?.note,
              status: prev.shoppingTime?.status ?? "NOT_REQUESTED",
              approvedMinutes: prev.shoppingTime?.approvedMinutes ?? 0,
              approvedRate: prev.shoppingTime?.approvedRate ?? null,
              approvedAmount: prev.shoppingTime?.approvedAmount ?? 0,
              approvedAt: prev.shoppingTime?.approvedAt ?? null,
              invoicedAt: prev.shoppingTime?.invoicedAt ?? null,
              paidAt: prev.shoppingTime?.paidAt ?? null,
              ...patch,
            },
          }
        : prev
    );
  }

  function addCustomPurchase() {
    if (!run) return;
    const catalogItem = catalogItems.find(item => item.id === purchaseItemId);
    if (!catalogItem && !customDraft.itemName.trim()) {
      toast({ title: "Purchase incomplete", description: "Choose a catalogue item or enter the purchase name.", variant: "destructive" });
      return;
    }
    const qty = Math.max(0, Number(customDraft.qty || 0));
    const unitCost = Math.max(0, Number(customDraft.unitCost || 0));
    if (!Number.isFinite(qty) || !Number.isFinite(unitCost) || qty <= 0 || unitCost <= 0) {
      toast({ title: "Enter quantity and cost", description: "Custom purchases need both quantity and unit cost.", variant: "destructive" });
      return;
    }
    const property = customDraft.propertyId ? propertyOptions.find((e) => e.propertyId === customDraft.propertyId) : { propertyId: "", propertyName: "General stock", suburb: "" };
    if (!property) {
      toast({ title: "Property missing", variant: "destructive" });
      return;
    }
    if (catalogItem && run.rows.some(row => row.itemId === catalogItem.id && row.propertyId === property.propertyId)) {
      toast({ title: "Item already on this run", description: "Update its actual quantity and cost in the shopping list below.", variant: "destructive" }); return;
    }
    const itemId = catalogItem?.id ?? (
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? `custom:${crypto.randomUUID()}`
        : `custom:${Date.now()}`);
    const nextRow: RunRow = {
      propertyId: property.propertyId,
      propertyName: property.propertyName,
      suburb: property.suburb,
      itemId,
      isCustom: !catalogItem,
      itemName: catalogItem?.name ?? customDraft.itemName.trim(),
      category: catalogItem?.category ?? (customDraft.category.trim() || "Custom purchase"),
      supplier: catalogItem?.supplier ?? null,
      unit: catalogItem?.unit ?? (customDraft.unit.trim() || "unit"),
      onHand: 0,
      parLevel: 0,
      reorderThreshold: 0,
      needed: 0,
      plannedQty: 0,
      include: true,
      purchased: true,
      actualPurchasedQty: qty,
      actualUnitCost: unitCost,
      actualLineCost: qty * unitCost,
      note: customDraft.note.trim() || undefined,
      priority: "Medium",
      estimatedUnitCost: null,
      estimatedLineCost: null,
    };
    setRun((prev) => (prev ? { ...prev, rows: [...prev.rows, nextRow] } : prev));
    setCustomDraft((prev) => ({ ...prev, itemName: "", qty: "1", unitCost: "", note: "" }));
    setPurchaseItemId("");
    toast({ title: "Actual purchase added", description: "Save the run to keep this item." });
  }

  function removeCustomPurchase(itemId: string, propertyId: string) {
    setRun((prev) =>
      prev ? { ...prev, rows: prev.rows.filter((r) => !(r.itemId === itemId && r.propertyId === propertyId)) } : prev
    );
  }

  async function save(statusOverride?: RunStatus) {
    if (!run) return;
    if (statusOverride === "COMPLETED" && run.ownerScope === "CLEANER" && (!(run.shoppingTime?.requestedMinutes && run.shoppingTime.requestedMinutes > 0) || summary.actual <= 0 || !run.payment?.receipts.length)) {
      toast({ title: "Shopping details required", description: "Enter shopping time, actual purchase quantities and costs, and attach a receipt before submitting.", variant: "destructive" }); return;
    }
    setSaving(true);
    try {
      const status = statusOverride ?? run.status;
      const now = new Date().toISOString();
      const payload = {
        name: run.name,
        status,
        planningScope: run.planningScope,
        startedAt: status === "IN_PROGRESS" || status === "COMPLETED" ? run.startedAt ?? now : run.startedAt ?? null,
        completedAt: status === "COMPLETED" ? run.completedAt ?? now : null,
        payment: run.payment,
        shoppingTime: run.ownerScope === "CLEANER" ? run.shoppingTime : undefined,
        rows: run.rows,
      };
      const res = await fetch(`${apiBase}/${run.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? "Could not save shopping run.");
      setRun(body as RunDetail);
      toast({ title: status === "COMPLETED" ? "Shopping run submitted" : "Shopping run saved", ...(body.notificationWarning ? { description: body.notificationWarning } : {}) });
    } catch (error: any) {
      toast({ title: "Save failed", description: error?.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  }

  async function uploadReceipts(fileList: FileList | null) {
    if (!run || !fileList || fileList.length === 0) return;
    setUploading(true);
    try {
      const uploaded: Attachment[] = [];
      for (const file of Array.from(fileList)) {
        const form = new FormData();
        form.append("file", file);
        form.append("folder", "shopping-receipts");
        const res = await postUploadForm(form);
        const body = await res.json().catch(() => ({}));
        if (!res.ok || !body?.key) throw new Error(body.error ?? `Could not upload ${file.name}.`);
        uploaded.push({
          key: String(body.key),
          url: String(body.url ?? ""),
          name: file.name,
          mimeType: file.type || undefined,
          sizeBytes: file.size,
        });
      }
      updatePayment({ receipts: [...(run.payment?.receipts ?? []), ...uploaded] });
      toast({ title: "Receipts uploaded" });
    } catch (error: any) {
      toast({ title: "Upload failed", description: error?.message, variant: "destructive" });
    } finally {
      setUploading(false);
    }
  }

  async function downloadPdf() {
    if (!run) return;
    setDownloading(true);
    try {
      const res = await fetch(`${apiBase}/${run.id}/pdf`);
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error ?? "Could not generate shopping PDF.");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `shopping-run-${run.id}.pdf`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (error: any) {
      toast({ title: "PDF failed", description: error?.message, variant: "destructive" });
    } finally {
      setDownloading(false);
    }
  }

  if (loading) {
    return <div role="status" className="py-10 text-[0.875rem] text-[hsl(var(--e-muted-foreground))]">Loading shopping run…</div>;
  }
  if (!run) {
    return (
      <div className="space-y-4">
        <EButton asChild variant="outline">
          <Link href={backHref}>{backLabel}</Link>
        </EButton>
        <h1 className="e-display-sm">{title}</h1>
        <ECard>
          <ECardBody className="py-10 text-[0.875rem] text-[hsl(var(--e-muted-foreground))]">
            This shopping run could not be loaded.
          </ECardBody>
        </ECard>
      </div>
    );
  }

  const method = run.payment?.method ?? (run.ownerScope === "CLIENT" ? "CLIENT_CARD" : "COMPANY_CARD");

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="e-display-sm">{title}</h1>
          <p className="text-[0.875rem] text-[hsl(var(--e-muted-foreground))]">
            Run {run.name} · Owner {run.ownerName}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <EButton asChild variant="outline" size="sm">
            <Link href={backHref}>
              <ArrowLeft className="h-4 w-4" />
              {backLabel}
            </Link>
          </EButton>
          <EButton variant="ghost" size="sm" onClick={() => void loadRun()}>
            <RefreshCw className="h-4 w-4" /> Refresh
          </EButton>
        </div>
      </div>

      {/* Summary */}
      <section className="grid grid-cols-2 gap-3 xl:grid-cols-6">
        {[
          { label: "Status", value: formatRunStatus(run.status) },
          { label: "Lines", value: summary.lines },
          { label: "Planned units", value: summary.planned },
          { label: "Purchased units", value: summary.purchased },
          { label: "Estimated total", value: money(summary.estimated) },
          { label: "Actual total", value: money(summary.actual) },
        ].map((s) => (
          <ECard key={s.label}>
            <ECardBody className="p-4">
              <p className="e-eyebrow text-[0.625rem]">{s.label}</p>
              <p className="mt-1 text-[1.125rem] font-[550] leading-tight">{s.value}</p>
            </ECardBody>
          </ECard>
        ))}
      </section>

      {/* Controls */}
      {run.completedAt && <p role="status" className="text-sm">Submitted purchases are locked. Your stock is available in On-hand stock; ask the office for corrections.</p>}
      <fieldset disabled={saving || Boolean(run.completedAt)} className="space-y-6 min-w-0">
      <ECard>
        <ECardHeader>
          <ECardTitle>Run controls</ECardTitle>
        </ECardHeader>
        <ECardBody className="grid gap-3 xl:grid-cols-[1.2fr_200px_auto_auto_auto] xl:items-end">
          <EField label="Run name">
            <EInput className="min-h-11" value={run.name} onChange={(e) => setRun((prev) => (prev ? { ...prev, name: e.target.value } : prev))} />
          </EField>
          <EField label="Timeline">
            <EInput className="min-h-11" value={`Started ${timeLabel(run.startedAt)} · Submitted ${timeLabel(run.completedAt)}`} disabled />
          </EField>
          <EButton variant="outline" onClick={() => void save("IN_PROGRESS")} disabled={saving || run.status === "COMPLETED"}>
            <Play className="h-4 w-4" /> Mark active
          </EButton>
          <EButton variant="outline" onClick={() => void save()} disabled={saving || Boolean(run.completedAt)}>
            <Save className="h-4 w-4" /> {saving ? "Saving…" : "Save draft"}
          </EButton>
          <p className="text-sm">Before submitting: record shopping time, the actual items and amount paid, and attach your receipt.</p>
          <EButton variant="gold" onClick={() => void save("COMPLETED")} disabled={saving || uploading || Boolean(run.completedAt)}>
            <ShoppingBag className="h-4 w-4" /> {run.status === "COMPLETED" ? "Submitted" : "Submit run"}
          </EButton>
        </ECardBody>
      </ECard>

      {/* Payment & receipts */}
      <ECard>
        <ECardHeader>
          <ECardTitle className="flex items-center gap-2">
            <Receipt className="h-4 w-4" /> Payment and receipts
          </ECardTitle>
        </ECardHeader>
        <ECardBody className="space-y-4">
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
            <EField label="Payment method">
              <ESelect value={method} onChange={(e) => updatePayment({ method: e.target.value as PaymentMethod })}>
                <option value="COMPANY_CARD">Company card</option>
                <option value="CLIENT_CARD">Client card</option>
                <option value="CLEANER_PERSONAL_CARD">Cleaner personal card</option>
                <option value="ADMIN_PERSONAL_CARD">Admin personal card</option>
                <option value="CASH">Cash</option>
                <option value="BANK_TRANSFER">Bank transfer</option>
                <option value="OTHER">Other</option>
              </ESelect>
            </EField>
            <EField label="Paid by scope">
              <EInput className="min-h-11" value={run.payment?.paidByScope?.replace(/_/g, " ") ?? "-"} disabled />
            </EField>
            <EField label="Paid by name">
              <EInput className="min-h-11"
                placeholder="Paid by name"
                value={run.payment?.paidByName ?? ""}
                onChange={(e) => updatePayment({ paidByName: e.target.value })}
              />
            </EField>
            <EField label="Payment note">
              <EInput className="min-h-11"
                placeholder="Payment note"
                value={run.payment?.note ?? ""}
                onChange={(e) => updatePayment({ note: e.target.value })}
              />
            </EField>
          </div>

          <EAlert tone="success">{paymentGuidance(method, run.ownerScope)}</EAlert>

          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-[var(--e-radius-sm)] border border-[hsl(var(--e-border-strong))] px-3 py-2 text-[0.8125rem] font-[550] hover:bg-[hsl(var(--e-muted))]">
              <input
                type="file"
                className="hidden"
                multiple
                accept="image/*,.pdf"
                onChange={(e) => {
                  void uploadReceipts(e.target.files);
                  e.currentTarget.value = "";
                }}
              />
              <Upload className="h-4 w-4" /> {uploading ? "Uploading…" : "Upload receipts"}
            </label>
            <EButton variant="outline" size="sm" onClick={() => void downloadPdf()} disabled={downloading}>
              <Download className="h-4 w-4" /> {downloading ? "Preparing…" : "PDF"}
            </EButton>
            <span className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
              Client charge: {enumLabel(run.clientChargeStatus) ?? "-"}
            </span>
            <span className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
              Reimbursement: {reimbursementLabel(run.cleanerReimbursementStatus)}
            </span>
          </div>

          {(run.payment?.receipts?.length ?? 0) > 0 ? (
            <div className="grid gap-2 md:grid-cols-2">
              {(run.payment?.receipts ?? []).map((receipt) => (
                <div
                  key={receipt.key}
                  className="flex items-center justify-between gap-2 rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] p-3 text-[0.875rem]"
                >
                  <a
                    href={receipt.url}
                    target="_blank"
                    rel="noreferrer"
                    className="truncate font-[550] text-[hsl(var(--e-gold-ink))] hover:underline"
                  >
                    {receipt.name}
                  </a>
                  <EButton
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      updatePayment({
                        receipts: (run.payment?.receipts ?? []).filter((i) => i.key !== receipt.key),
                      })
                    }
                  >
                    Remove
                  </EButton>
                </div>
              ))}
            </div>
          ) : null}
        </ECardBody>
      </ECard>

      {/* Shopping time (cleaner only) */}
      {run.ownerScope === "CLEANER" ? (
        <ECard>
          <ECardHeader>
            <ECardTitle>Shopping time</ECardTitle>
          </ECardHeader>
          <ECardBody className="space-y-3">
            <div className="grid gap-3 md:grid-cols-[220px_1fr]">
              <EField label="Minutes spent shopping">
                <EInput className="min-h-11"
                  type="number"
                  min="0"
                  max="1440"
                  value={run.shoppingTime?.requestedMinutes ?? 0}
                  onChange={(e) => setTime({ requestedMinutes: Math.max(0, Number(e.target.value || 0)) })}
                />
              </EField>
              <EField label="Time note for admin">
                <ETextarea
                  placeholder="What took extra time while shopping?"
                  value={run.shoppingTime?.note ?? ""}
                  onChange={(e) => setTime({ note: e.target.value })}
                />
              </EField>
            </div>
            <div className="flex flex-wrap gap-3 text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
              <span>Status: {enumLabel(run.shoppingTime?.status) ?? "Not requested"}</span>
              {run.shoppingTime?.approvedMinutes ? (
                <span>
                  Approved: {run.shoppingTime.approvedMinutes} min at {money(run.shoppingTime.approvedRate ?? 0)}/hr
                </span>
              ) : null}
              {run.shoppingTime?.approvedAmount ? (
                <span>Approved amount: {money(run.shoppingTime.approvedAmount)}</span>
              ) : null}
            </div>
            <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
              Shopping time does not reach the cleaner invoice until admin approves it.
            </p>
          </ECardBody>
        </ECard>
      ) : null}

      {/* Custom purchases */}
      <ECard>
        <ECardHeader>
          <ECardTitle>Items actually bought</ECardTitle>
        </ECardHeader>
        <ECardBody className="space-y-4">
          <p className="text-sm">Add purchases that differ from the suggested list. Suggestions stay unchanged. Submit only after checking actual quantities and receipts; submitted purchases move into your on-hand stock and are locked for office review.</p>
          <fieldset disabled={saving || Boolean(run.completedAt)} className="space-y-4">
          <EField label="Catalogue item or custom purchase"><ESelect aria-label="Catalogue item or custom purchase" value={purchaseItemId} onChange={event => setPurchaseItemId(event.target.value)}>
            <option value="">Custom purchase</option>
            {catalogItems.map(item => <option key={item.id} value={item.id}>{item.name} · {item.unit}</option>)}
          </ESelect></EField>
          <div className="grid gap-3 lg:grid-cols-[1.2fr_1fr_110px_110px]">
            <label className="block min-w-0 space-y-1.5 text-sm font-medium text-[hsl(var(--e-text-secondary))]"><span>Purchase destination</span><ESelect className="min-h-11"
              aria-label="Purchase destination"
              value={customDraft.propertyId}
              onChange={(e) => setCustomDraft((prev) => ({ ...prev, propertyId: e.target.value }))}
            >
              {run.ownerScope === "CLEANER" ? <option value="">General stock — assign to properties later</option> : <option value="">Select property</option>}
              {propertyOptions.map((property) => (
                <option key={property.propertyId} value={property.propertyId}>
                  {property.propertyName} ({property.suburb})
                </option>
              ))}
            </ESelect></label>
            <label className="block min-w-0 space-y-1.5 text-sm font-medium text-[hsl(var(--e-text-secondary))]"><span>Purchase name</span><EInput className="min-h-11"
              placeholder="Purchase name"
              aria-label="Purchase name"
              disabled={Boolean(purchaseItemId)}
              value={customDraft.itemName}
              onChange={(e) => setCustomDraft((prev) => ({ ...prev, itemName: e.target.value }))}
            /></label>
            <label className="block min-w-0 space-y-1.5 text-sm font-medium text-[hsl(var(--e-text-secondary))]"><span>Quantity purchased</span><EInput className="min-h-11"
              placeholder="Qty"
              aria-label="Purchased quantity"
              type="number"
              min="0"
              step="0.01"
              value={customDraft.qty}
              onChange={(e) => setCustomDraft((prev) => ({ ...prev, qty: e.target.value }))}
            /></label>
            <label className="block min-w-0 space-y-1.5 text-sm font-medium text-[hsl(var(--e-text-secondary))]"><span>Unit cost ($)</span><EInput className="min-h-11"
              placeholder="Unit cost"
              aria-label="Purchase unit cost"
              type="number"
              min="0"
              step="0.01"
              value={customDraft.unitCost}
              onChange={(e) => setCustomDraft((prev) => ({ ...prev, unitCost: e.target.value }))}
            /></label>
          </div>
          <div className="grid gap-3 lg:grid-cols-[1fr_140px_1fr_auto] lg:items-end">
            <label className="block min-w-0 space-y-1.5 text-sm font-medium text-[hsl(var(--e-text-secondary))]"><span>Category</span><EInput className="min-h-11"
              placeholder="Category"
              value={customDraft.category}
              onChange={(e) => setCustomDraft((prev) => ({ ...prev, category: e.target.value }))}
            /></label>
            <label className="block min-w-0 space-y-1.5 text-sm font-medium text-[hsl(var(--e-text-secondary))]"><span>Unit (e.g. bottle)</span><EInput className="min-h-11"
              placeholder="Unit"
              value={customDraft.unit}
              onChange={(e) => setCustomDraft((prev) => ({ ...prev, unit: e.target.value }))}
            /></label>
            <label className="block min-w-0 space-y-1.5 text-sm font-medium text-[hsl(var(--e-text-secondary))]"><span>Purchase note (optional)</span><EInput className="min-h-11"
              placeholder="Optional note"
              value={customDraft.note}
              onChange={(e) => setCustomDraft((prev) => ({ ...prev, note: e.target.value }))}
            /></label>
            <EButton className="min-h-11" type="button" onClick={addCustomPurchase}>
              <Plus className="h-4 w-4" /> Add actual purchase
            </EButton>
          </div>
          </fieldset>
          {customRows.length > 0 ? (
            <div className="space-y-3">
              {customRows.map((row) => (
                <div
                  key={`${row.propertyId}-${row.itemId}`}
                  className="rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] p-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="text-[0.875rem] font-[550]">{row.itemName}</p>
                      <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
                        {row.propertyName} · {row.category} · {row.unit}
                      </p>
                    </div>
                    {/* Low tier: an unsaved extra-purchase line, re-added
                        from the same picker. */}
                    <EConfirmButton
                      ariaLabel={`Remove ${row.itemName}`}
                      confirmLabel="Remove it?"
                      onConfirm={() => removeCustomPurchase(row.itemId, row.propertyId)}
                    >
                      <Trash2 className="h-4 w-4" /> Remove
                    </EConfirmButton>
                  </div>
                  <div className="mt-3 grid gap-3 md:grid-cols-[120px_120px_1fr]">
                    <label className="block min-w-0 space-y-1.5 text-sm font-medium"><span>Quantity purchased</span><EInput className="min-h-11"
                      type="number"
                      min="0"
                      step="0.01"
                      value={row.actualPurchasedQty ?? 0}
                      onChange={(e) =>
                        updateRow(row.itemId, row.propertyId, {
                          actualPurchasedQty: Math.max(0, Number(e.target.value || 0)),
                          plannedQty: Math.max(0, Number(e.target.value || 0)),
                          purchased: true,
                          include: true,
                        })
                      }
                    /></label>
                    <label className="block min-w-0 space-y-1.5 text-sm font-medium"><span>Unit cost ($)</span><EInput className="min-h-11"
                      type="number"
                      min="0"
                      step="0.01"
                      value={row.actualUnitCost ?? 0}
                      onChange={(e) =>
                        updateRow(row.itemId, row.propertyId, {
                          actualUnitCost: Math.max(0, Number(e.target.value || 0)),
                          purchased: true,
                          include: true,
                        })
                      }
                    /></label>
                    <label className="block min-w-0 space-y-1.5 text-sm font-medium"><span>Receipt or purchase note</span><EInput className="min-h-11"
                      value={row.note ?? ""}
                      onChange={(e) => updateRow(row.itemId, row.propertyId, { note: e.target.value })}
                      placeholder="Receipt or purchase note"
                    /></label>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-[0.875rem] text-[hsl(var(--e-muted-foreground))]">
              Add manual purchases here when the item was not already on the planned shopping list.
            </p>
          )}
        </ECardBody>
      </ECard>

      {/* Planned rows — grouped by property / item / supplier */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[0.75rem] font-[550] text-[hsl(var(--e-muted-foreground))]">Group by</span>
        {SHOPPING_GROUP_MODES.map((mode) => (
          <EChip key={mode} active={groupMode === mode} onClick={() => setGroupMode(mode)}>
            {SHOPPING_GROUP_MODE_LABELS[mode].replace(/^By /, "")}
          </EChip>
        ))}
      </div>

      <div className="space-y-4">
        {grouped.map((group) => (
          <ECard key={group.key}>
            <ECardHeader>
              <ECardTitle className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <span>{group.title}</span>
                {group.subtitle ? (
                  <span className="text-[0.8125rem] font-normal text-[hsl(var(--e-muted-foreground))]">
                    {group.subtitle}
                  </span>
                ) : null}
                <span className="text-[0.75rem] font-normal text-[hsl(var(--e-text-faint))]">
                  {group.purchasedLineCount}/{group.lineCount} bought · {group.plannedUnits} planned
                </span>
              </ECardTitle>
            </ECardHeader>
            <ECardBody className="space-y-3">
              {group.rows.map((row) => (
                <div
                  key={`${row.propertyId}-${row.itemId}`}
                  className="rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] p-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      {/* Whatever the card header already says is dropped from the
                          row line, so the shopper always sees the OTHER half. */}
                      <p className="text-[0.875rem] font-[550]">
                        {groupMode === "item" ? row.propertyName : row.itemName}
                      </p>
                      <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
                        {[
                          groupMode === "item" ? row.suburb : row.category,
                          groupMode === "supplier" ? row.propertyName : row.supplier,
                          row.unit,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>
                      <p className="mt-1 text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
                        On hand {row.onHand} · Need {row.needed} · Planned {row.plannedQty}
                      </p>
                    </div>
                    <div className="grid gap-2 sm:grid-cols-3">
                      <EInput className="min-h-11"
                        type="number"
                        min="0"
                        value={row.actualPurchasedQty ?? 0}
                        onChange={(e) =>
                          updateRow(row.itemId, row.propertyId, {
                            actualPurchasedQty: Math.max(0, Number(e.target.value || 0)),
                            purchased: true,
                          })
                        }
                        aria-label="Purchased quantity"
                      />
                      <EInput className="min-h-11"
                        type="number"
                        min="0"
                        step="0.01"
                        value={row.actualUnitCost ?? ""}
                        onChange={(e) =>
                          updateRow(row.itemId, row.propertyId, {
                            actualUnitCost: e.target.value === "" ? null : Math.max(0, Number(e.target.value || 0)),
                            purchased: true,
                          })
                        }
                        aria-label="Actual unit cost"
                      />
                      <label className="flex items-center justify-center gap-2 rounded-[var(--e-radius-sm)] border border-[hsl(var(--e-border-strong))] px-3 text-[0.8125rem]">
                        <ECheckbox
                          checked={row.purchased}
                          onChange={(e) => updateRow(row.itemId, row.propertyId, { purchased: e.target.checked })}
                        />
                        Bought
                      </label>
                    </div>
                  </div>
                  <div className="mt-3 grid gap-3 md:grid-cols-[1fr_180px_180px]">
                    <ETextarea
                      rows={2}
                      placeholder="Item note / not found note"
                      value={row.note ?? ""}
                      onChange={(e) => updateRow(row.itemId, row.propertyId, { note: e.target.value })}
                    />
                    <EInput className="min-h-11" value={row.priority || "Medium"} disabled />
                    <EInput className="min-h-11" value={`Actual ${money(row.actualLineCost || 0)}`} disabled />
                  </div>
                </div>
              ))}
            </ECardBody>
          </ECard>
        ))}
      </div>
      </fieldset>
    </div>
  );
}

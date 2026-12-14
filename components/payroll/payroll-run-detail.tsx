"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { TwoStepConfirmDialog } from "@/components/shared/two-step-confirm-dialog";
import { REASON_CHOICES } from "@/lib/confirmations/reasons";
import { sensitiveVerificationText, type SensitiveCredentialsInput } from "@/lib/security/pin-rules";

type Payout = {
  id: string;
  cleanerId: string;
  cleanerName: string | null;
  cleanerEmail: string;
  amount: number;
  shoppingReimbursement: number;
  transportAllowance: number;
  adjustments: number;
  status: string;
  method: string;
  bankBsb: string | null;
  bankAccountNumber: string | null;
  bankAccountName: string | null;
  stripeAccountId: string | null;
  failureReason: string | null;
};

type PayrollRun = {
  id: string;
  periodStart: string;
  periodEnd: string;
  status: string;
  totalPayable: number;
  totalShoppingReimbursements: number;
  totalTransportAllowances: number;
  totalAdjustments: number;
  grandTotal: number;
  cleanerCount: number;
  createdAt: string;
  confirmedAt: string | null;
  completedAt: string | null;
  notes: string | null;
  payouts: Payout[];
};

const STATUS_COLORS: Record<string, string> = {
  DRAFT: "bg-surface-raised text-muted-foreground",
  CONFIRMED: "bg-blue-100 text-blue-800",
  PROCESSING: "bg-amber-100 text-amber-800",
  COMPLETED: "bg-green-100 text-green-800",
  FAILED: "bg-red-100 text-red-800",
};

const PAYOUT_STATUS_COLORS: Record<string, string> = {
  PENDING: "bg-surface-raised text-muted-foreground",
  PAID: "bg-green-100 text-green-800",
  FAILED: "bg-red-100 text-red-800",
  PROCESSING: "bg-amber-100 text-amber-800",
};

export function PayrollRunDetail({ runId }: { runId: string }) {
  const [run, setRun] = useState<PayrollRun | null>(null);
  const [loading, setLoading] = useState(true);
  const [processing, setProcessing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [generatingAba, setGeneratingAba] = useState(false);
  const router = useRouter();

  useEffect(() => {
    loadRun();
  }, [runId]);

  async function loadRun() {
    try {
      const res = await fetch(`/api/admin/payroll/runs/${runId}`);
      if (res.ok) setRun(await res.json());
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }

  // Since 2026-11-17 the run-wide status is ADMIN only, with a reason and the
  // person's own PIN verified by the PATCH route; processing also asks for the PIN.
  const [pendingStatus, setPendingStatus] = useState<string | null>(null);
  const [processOpen, setProcessOpen] = useState(false);
  const [statusSaving, setStatusSaving] = useState(false);

  async function changeRunStatus(status: string, credentials?: SensitiveCredentialsInput, reason?: string) {
    setStatusSaving(true);
    try {
      const res = await fetch(`/api/admin/payroll/runs/${runId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status, expectedStatus: run?.status, reason, security: credentials ?? {} }),
      });
      if (res.ok) {
        setRun(await res.json());
        setPendingStatus(null);
      } else {
        const error = (await res.json().catch(() => ({}))).error;
        alert(error ? sensitiveVerificationText(error) : "Failed to update status");
      }
    } finally {
      setStatusSaving(false);
    }
  }

  // Since 2026-12-14 (security review) a payout's status is confirmed with the
  // person's own PIN, verified by the PATCH route.
  const [pendingPayout, setPendingPayout] = useState<{ payoutId: string; payoutStatus: string } | null>(null);
  const [payoutSaving, setPayoutSaving] = useState(false);

  async function changePayoutStatus(payoutId: string, payoutStatus: string, credentials?: SensitiveCredentialsInput) {
    setPayoutSaving(true);
    try {
      const res = await fetch(`/api/admin/payroll/runs/${runId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          payoutId,
          payoutStatus,
          expectedPayoutStatus: run?.payouts.find((payout) => payout.id === payoutId)?.status,
          security: credentials ?? {},
        }),
      });
      if (res.ok) {
        setRun(await res.json());
        setPendingPayout(null);
      } else {
        const error = (await res.json().catch(() => ({}))).error;
        alert(error ? sensitiveVerificationText(error) : "Failed to update payout");
      }
    } finally {
      setPayoutSaving(false);
    }
  }

  const RUN_STATUSES = ["DRAFT", "CONFIRMED", "PROCESSING", "COMPLETED", "FAILED", "VOID"];
  const PAYOUT_STATUSES = ["PENDING", "PROCESSING", "PAID", "FAILED", "CANCELLED", "REFUNDED"];

  async function handleConfirm() {
    setConfirming(true);
    try {
      const res = await fetch(`/api/admin/payroll/runs/${runId}/confirm`, { method: "POST" });
      if (!res.ok) {
        const err = await res.json();
        alert(err.error || "Failed to confirm");
        return;
      }
      await loadRun();
    } catch {
      alert("Failed to confirm");
    } finally {
      setConfirming(false);
    }
  }

  async function handleProcess(credentials?: SensitiveCredentialsInput) {
    setProcessing(true);
    try {
      const res = await fetch(`/api/admin/payroll/runs/${runId}/process`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ security: credentials ?? {} }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        alert(err.error ? sensitiveVerificationText(err.error) : "Failed to process");
        return;
      }
      setProcessOpen(false);
      const result = await res.json();
      alert(`Processed: ${result.successCount} succeeded, ${result.failCount} failed`);
      await loadRun();
    } catch {
      alert("Failed to process");
    } finally {
      setProcessing(false);
    }
  }

  async function handleDownloadAba() {
    setGeneratingAba(true);
    try {
      const res = await fetch(`/api/admin/payroll/runs/${runId}/aba`, { method: "POST" });
      if (!res.ok) {
        const err = await res.json();
        alert(err.error || "Failed to generate ABA file");
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `payroll-${runId}.aba`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      alert("Failed to download ABA file");
    } finally {
      setGeneratingAba(false);
    }
  }

  if (loading) {
    return <div className="rounded-xl border px-4 py-10 text-sm text-muted-foreground">Loading payroll run...</div>;
  }

  if (!run) {
    return <div className="rounded-xl border px-4 py-10 text-sm text-muted-foreground">Payroll run not found.</div>;
  }

  const isDraft = run.status === "DRAFT";
  const isConfirmed = run.status === "CONFIRMED";
  const isCompleted = run.status === "COMPLETED";
  const isFailed = run.status === "FAILED";

  return (
    <div className="space-y-6">
      {/* Summary */}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="text-base">
                {new Date(run.periodStart).toLocaleDateString()} - {new Date(run.periodEnd).toLocaleDateString()}
              </CardTitle>
              <CardDescription>
                {run.cleanerCount} cleaner{run.cleanerCount !== 1 ? "s" : ""} &middot; Created {new Date(run.createdAt).toLocaleDateString()}
              </CardDescription>
            </div>
            <Badge className={STATUS_COLORS[run.status] || "bg-surface-raised text-muted-foreground"}>{run.status}</Badge>
          </div>
        </CardHeader>
        <CardContent>
          <div className="grid gap-3 md:grid-cols-5">
            <div className="rounded-lg border p-3">
              <p className="text-xs text-muted-foreground">Job Pay</p>
              <p className="text-lg font-semibold">${run.totalPayable.toFixed(2)}</p>
            </div>
            <div className="rounded-lg border p-3">
              <p className="text-xs text-muted-foreground">Shopping</p>
              <p className="text-lg font-semibold">${run.totalShoppingReimbursements.toFixed(2)}</p>
            </div>
            <div className="rounded-lg border p-3">
              <p className="text-xs text-muted-foreground">Transport</p>
              <p className="text-lg font-semibold">${run.totalTransportAllowances.toFixed(2)}</p>
            </div>
            <div className="rounded-lg border p-3">
              <p className="text-xs text-muted-foreground">Adjustments</p>
              <p className="text-lg font-semibold">${run.totalAdjustments.toFixed(2)}</p>
            </div>
            <div className="rounded-lg border p-3 bg-primary/5">
              <p className="text-xs text-muted-foreground">Grand Total</p>
              <p className="text-lg font-bold">${run.grandTotal.toFixed(2)}</p>
            </div>
          </div>

          {run.notes && (
            <p className="mt-3 text-sm text-muted-foreground">Notes: {run.notes}</p>
          )}

          {/* Actions */}
          <div className="mt-4 flex flex-wrap gap-2">
            {isDraft && (
              <Button onClick={handleConfirm} disabled={confirming}>
                {confirming ? "Confirming..." : "Confirm Run"}
              </Button>
            )}
            {isConfirmed && (
              <Button onClick={() => setProcessOpen(true)} disabled={processing} variant="default">
                {processing ? "Processing..." : "Process Payouts"}
              </Button>
            )}
            {isFailed && (
              <span className="text-xs text-muted-foreground">Processing is only for a Confirmed run. Set it back to Confirmed (Retry after failure) to process again.</span>
            )}
            {!isDraft && (
              <Button onClick={handleDownloadAba} disabled={generatingAba} variant="outline">
                {generatingAba ? "Generating..." : "Download ABA File"}
              </Button>
            )}
            {isCompleted && (
              <Badge className="bg-green-100 text-green-800">
                Completed {run.completedAt ? new Date(run.completedAt).toLocaleString() : ""}
              </Badge>
            )}
            <div className="ml-auto flex items-center gap-1.5">
              <span className="text-xs text-muted-foreground">Set status manually:</span>
              <select
                value={run.status}
                onChange={(e) => setPendingStatus(e.target.value)}
                disabled={statusSaving}
                className="h-8 rounded-md border border-input bg-background px-2 text-xs"
                title="Manually override the run status"
              >
                {RUN_STATUSES.map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </div>
          </div>
        </CardContent>
      </Card>

      <TwoStepConfirmDialog
        open={processOpen}
        onOpenChange={(open) => !processing && setProcessOpen(open)}
        title="Send payouts?"
        description={`$${run.grandTotal.toFixed(2)} to ${run.payouts.length} people. Stripe Connect payouts go now; bank transfers stay Pending until marked paid.`}
        confirmLabel="Send payouts"
        cancelLabel="Cancel"
        loading={processing}
        requireSecurityVerification
        onConfirm={(credentials) => handleProcess(credentials)}
      />
      <TwoStepConfirmDialog
        open={pendingStatus !== null}
        onOpenChange={(open) => !statusSaving && !open && setPendingStatus(null)}
        title={`Change this run to ${pendingStatus ?? ""}?`}
        description="Only for payments made outside this page. Payout statuses are not changed; the change is written to the run's history."
        confirmLabel="Change status"
        cancelLabel="Cancel"
        loading={statusSaving}
        requireSecurityVerification
        reasonChoices={REASON_CHOICES.payrollRunStatus}
        onConfirm={(credentials, reason) => (pendingStatus ? changeRunStatus(pendingStatus, credentials, reason) : undefined)}
      />
      <TwoStepConfirmDialog
        open={pendingPayout !== null}
        onOpenChange={(open) => !payoutSaving && !open && setPendingPayout(null)}
        title={`Set this payout to ${pendingPayout?.payoutStatus ?? ""}?`}
        description="For a payment made or corrected outside this page. The change is written to the run's history."
        confirmLabel="Change payout status"
        cancelLabel="Cancel"
        loading={payoutSaving}
        requireSecurityVerification
        onConfirm={(credentials) =>
          pendingPayout ? changePayoutStatus(pendingPayout.payoutId, pendingPayout.payoutStatus, credentials) : undefined
        }
      />

      {/* Payouts */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Payouts ({run.payouts.length})</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="space-y-2">
            {run.payouts.map((payout) => (
              <div key={payout.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{payout.cleanerName || payout.cleanerEmail}</span>
                    <Badge className={PAYOUT_STATUS_COLORS[payout.status] || "bg-surface-raised text-muted-foreground"}>
                      {payout.status}
                    </Badge>
                    <Badge variant="outline" className="text-xs">
                      {payout.method.replace(/_/g, " ")}
                    </Badge>
                    <select
                      value={payout.status}
                      onChange={(e) => {
                        if (e.target.value !== payout.status) setPendingPayout({ payoutId: payout.id, payoutStatus: e.target.value });
                      }}
                      className="h-6 rounded border border-input bg-background px-1 text-[11px]"
                      title="Mark this payout paid / pending / etc."
                    >
                      {PAYOUT_STATUSES.map((s) => (
                        <option key={s} value={s}>{s}</option>
                      ))}
                    </select>
                  </div>
                  <div className="mt-1 flex gap-4 text-xs text-muted-foreground">
                    {payout.shoppingReimbursement > 0 && (
                      <span>Shopping: ${payout.shoppingReimbursement.toFixed(2)}</span>
                    )}
                    {payout.transportAllowance > 0 && (
                      <span>Transport: ${payout.transportAllowance.toFixed(2)}</span>
                    )}
                    {payout.adjustments > 0 && (
                      <span>Adjustments: ${payout.adjustments.toFixed(2)}</span>
                    )}
                  </div>
                  {payout.failureReason && (
                    <p className="mt-1 text-xs text-red-600">Failed: {payout.failureReason}</p>
                  )}
                  {payout.bankBsb && (
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      BSB: {payout.bankBsb} | Account: ****{payout.bankAccountNumber?.slice(-3)}
                    </p>
                  )}
                </div>
                <p className="text-lg font-semibold">${payout.amount.toFixed(2)}</p>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

/**
 * The four steps a payee sees on a sent invoice (board "My invoices",
 * 2026-12-20): Sent, Checked, Approved, Paid. Read from the stored status
 * only; no step is invented. "Checked" has no record of its own: it reads done
 * once the office has acted on the invoice (amended it or approved it).
 * The highlighted step is the one the invoice is at now.
 * An invoice sent back or reversed has no steps: it is not moving forward.
 */
import type { EStage } from "@/components/v2/ui/stage-bar";

export type PayeeStepFacts = { status: string; amendmentCount?: number | null };

const APPROVED_OR_LATER = new Set(["APPROVED", "XERO_EXPORTING", "XERO_PUSHED", "PAID"]);

export function payeeInvoiceSteps(facts: PayeeStepFacts): EStage[] | null {
  const { status } = facts;
  if (status === "CHANGES_REQUESTED" || status === "VOID") return null;
  const sent = status !== "SENDING";
  const approved = APPROVED_OR_LATER.has(status);
  const checked = approved || Number(facts.amendmentCount ?? 0) > 0;
  const paid = status === "PAID";
  const claimed = status === "PAID_CLAIMED";
  // The highlighted step is where the invoice is now; a later step is never highlighted, so "Paid" lights up only when it is paid.
  const at = paid ? "paid" : approved ? "approved" : checked ? "checked" : "sent";
  const state = (key: string, reached: boolean): EStage["state"] => (paid || (reached && at !== key) ? "done" : at === key && !claimed ? "current" : reached ? "done" : "todo");
  return [
    { key: "sent", label: "Sent", state: sent ? state("sent", true) : "pending", note: !sent ? "Sending" : at === "sent" && !claimed ? "With the office" : null },
    { key: "checked", label: "Checked", state: state("checked", checked) },
    { key: "approved", label: "Approved", state: state("approved", approved), note: at === "approved" ? "Awaiting payment" : null },
    { key: "paid", label: "Paid", state: paid ? "done" : claimed ? "pending" : "todo", note: claimed ? "You said paid" : null },
  ];
}

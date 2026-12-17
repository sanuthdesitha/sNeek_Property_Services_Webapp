/**
 * Where an extra payment stands with the CLIENT, in one short label and a
 * sentence (2026-12-17), for the lists that show many requests at once: the
 * Finance › Extra payments list and the admin job page.
 *
 * The rules are the existing ones in `./lifecycle.ts` (`clientChargeRefusal`,
 * `isClientLineOnDraft`); this only names the outcome. The detailed view of one
 * request stays in `./details.ts`, which also looks up the job's invoice line.
 *
 * Nothing here turns an unknown into "billed": an approved extra that is not
 * charged says so, and why.
 */
import {
  clientChargeRefusal,
  isClientLineOnDraft,
  type ClientConsentState,
  type ClientLineFacts,
} from "./lifecycle";

export type ExtraBillingKey =
  /** On an issued (sent, paid or Xero) client invoice. */
  | "ON_INVOICE"
  /** On a draft client invoice that may still change. */
  | "ON_DRAFT"
  /** Approved and charged, waiting for the client's next invoice. */
  | "WAITING"
  /** Approved but not charged to the client (see the sentence). */
  | "NOT_CHARGED"
  /** Not approved yet, or declined: nothing is billed. */
  | "NOT_APPROVED";

export const EXTRA_BILLING_LABEL: Record<ExtraBillingKey, string> = {
  ON_INVOICE: "On client invoice",
  ON_DRAFT: "On draft invoice",
  WAITING: "Waiting for invoice",
  NOT_CHARGED: "Not charged to client",
  NOT_APPROVED: "Not approved",
};

export interface ExtraBillingLine extends ClientLineFacts {
  invoiceId: string;
  /** True when the extra was added to the job's own line. */
  folded: boolean;
}

export interface ExtraBillingInput {
  status: string;
  jobId: string | null;
  billToClient: boolean;
  clientAmount: number | null;
  consent: ClientConsentState;
  propertyHasClient: boolean;
  line: ExtraBillingLine | null;
}

export interface ExtraBillingSummary {
  key: ExtraBillingKey;
  label: string;
  sentence: string;
  invoiceId: string | null;
  invoiceNumber: string | null;
  /**
   * The office can charge this approved extra to the client now: it is not on
   * any invoice, the property has a client, and the client did not decline or
   * still has it open for their decision.
   */
  canCharge: boolean;
}

function summary(key: ExtraBillingKey, sentence: string, extra: Partial<ExtraBillingSummary> = {}): ExtraBillingSummary {
  return { key, label: EXTRA_BILLING_LABEL[key], sentence, invoiceId: null, invoiceNumber: null, canCharge: false, ...extra };
}

export function summarizeExtraBilling(input: ExtraBillingInput): ExtraBillingSummary {
  if (input.line) {
    const onDraft = isClientLineOnDraft(input.line);
    const where = input.line.folded ? "added to the job's line" : "as its own line";
    return summary(
      onDraft ? "ON_DRAFT" : "ON_INVOICE",
      onDraft
        ? `On draft client invoice ${input.line.invoiceNumber}, ${where}.`
        : `Billed on client invoice ${input.line.invoiceNumber} (${input.line.invoiceStatus.toLowerCase().replace(/_/g, " ")}).`,
      { invoiceId: input.line.invoiceId, invoiceNumber: input.line.invoiceNumber },
    );
  }
  if (input.status !== "APPROVED") {
    return summary(
      "NOT_APPROVED",
      input.status === "PENDING"
        ? "Waiting for a decision. The client is billed only once it is approved and charged."
        : "Declined: nothing is billed.",
    );
  }
  const refusal = clientChargeRefusal({
    status: input.status,
    billToClient: input.billToClient,
    clientAmount: input.clientAmount,
    consent: input.consent,
    propertyHasClient: input.propertyHasClient,
  });
  if (refusal) {
    const clientSaidNo = input.consent === "DECLINED" || input.consent === "AWAITING";
    return summary(
      "NOT_CHARGED",
      input.billToClient ? refusal : input.propertyHasClient ? "Approved for the cleaner only; the client is not charged." : refusal,
      { canCharge: input.propertyHasClient && !clientSaidNo },
    );
  }
  return summary(
    "WAITING",
    input.jobId
      ? "Charged to the client: it joins the job's line on a draft, or the client's next invoice."
      : "Charged to the client: it will be its own line on the client's next invoice.",
  );
}

/** Filter keys for the extra payments list. */
export type ExtraBillingFilter = "ALL" | "BILLED" | "WAITING" | "NOT_CHARGED";

export function matchesBillingFilter(key: ExtraBillingKey, filter: ExtraBillingFilter): boolean {
  if (filter === "ALL") return true;
  if (filter === "BILLED") return key === "ON_INVOICE" || key === "ON_DRAFT";
  if (filter === "WAITING") return key === "WAITING";
  return key === "NOT_CHARGED";
}

/** What a save did on the client side (`ClientBillingOutcome` from the routes), in words. */
export type ClientBillingOutcomeLike =
  | { state: "NOT_BILLED"; reason: string }
  | { state: "ON_DRAFT"; invoiceNumber: string; mode: "FOLDED" | "OWN_LINE" }
  | { state: "ON_ISSUED_INVOICE"; invoiceNumber: string }
  | { state: "WAITING_FOR_INVOICE"; reason: string };

export function clientBillingOutcomeText(outcome: ClientBillingOutcomeLike | null | undefined): string | null {
  if (!outcome) return null;
  if (outcome.state === "ON_DRAFT") {
    return `Added to draft client invoice ${outcome.invoiceNumber}${outcome.mode === "FOLDED" ? ", on the job's line" : ", as its own line"}.`;
  }
  if (outcome.state === "ON_ISSUED_INVOICE") return `Already on client invoice ${outcome.invoiceNumber}; that invoice is not changed.`;
  return outcome.reason;
}

/**
 * Where an extra payment's client billing stands, in words (2026-12-17): the
 * Finance list, the admin job page and the approve dialog all read this.
 */
import { describe, expect, it } from "vitest";
import {
  clientBillingOutcomeText,
  matchesBillingFilter,
  summarizeExtraBilling,
  type ExtraBillingInput,
} from "@/lib/pay-adjustments/billing-summary";

const base: ExtraBillingInput = {
  status: "APPROVED",
  jobId: "job-1",
  billToClient: true,
  clientAmount: 40,
  consent: "NOT_ASKED",
  propertyHasClient: true,
  line: null,
};

describe("summarizeExtraBilling", () => {
  it("says an extra on a draft invoice is on the draft, with the invoice number", () => {
    const result = summarizeExtraBilling({
      ...base,
      line: { invoiceId: "inv-1", invoiceNumber: "INV-0042", invoiceStatus: "DRAFT", contentEditable: true, folded: true },
    });
    expect(result.key).toBe("ON_DRAFT");
    expect(result.sentence).toContain("INV-0042");
    expect(result.sentence).toContain("job's line");
    expect(result.invoiceId).toBe("inv-1");
    expect(result.canCharge).toBe(false);
  });

  it("treats a draft that is no longer editable as billed, not as a draft", () => {
    const result = summarizeExtraBilling({
      ...base,
      line: { invoiceId: "inv-1", invoiceNumber: "INV-0042", invoiceStatus: "DRAFT", contentEditable: false, folded: false },
    });
    expect(result.key).toBe("ON_INVOICE");
  });

  it("says an issued invoice holds it, whatever the row's billing flag now says", () => {
    const result = summarizeExtraBilling({
      ...base,
      billToClient: false,
      line: { invoiceId: "inv-2", invoiceNumber: "INV-0050", invoiceStatus: "SENT", contentEditable: false, folded: false },
    });
    expect(result.key).toBe("ON_INVOICE");
    expect(result.sentence).toContain("INV-0050");
    expect(result.sentence).toContain("sent");
  });

  it("is waiting for an invoice when charged and not yet on one", () => {
    expect(summarizeExtraBilling(base).key).toBe("WAITING");
    expect(summarizeExtraBilling({ ...base, jobId: null }).sentence).toContain("its own line");
  });

  it("offers to charge an older approval that was never billed to the client", () => {
    const result = summarizeExtraBilling({ ...base, billToClient: false, clientAmount: null });
    expect(result.key).toBe("NOT_CHARGED");
    expect(result.sentence).toBe("Approved for the cleaner only; the client is not charged.");
    expect(result.canCharge).toBe(true);
  });

  it("does not offer to charge when the property has no client", () => {
    const result = summarizeExtraBilling({ ...base, billToClient: false, propertyHasClient: false });
    expect(result.key).toBe("NOT_CHARGED");
    expect(result.canCharge).toBe(false);
  });

  it("does not offer to charge what the client declined or still has open", () => {
    expect(summarizeExtraBilling({ ...base, consent: "DECLINED" }).canCharge).toBe(false);
    expect(summarizeExtraBilling({ ...base, consent: "AWAITING" }).canCharge).toBe(false);
  });

  it("never reads a missing client amount as charged", () => {
    const result = summarizeExtraBilling({ ...base, clientAmount: null });
    expect(result.key).toBe("NOT_CHARGED");
    expect(result.sentence).toBe("No client amount is set.");
    expect(result.canCharge).toBe(true);
  });

  it("bills nothing before approval", () => {
    expect(summarizeExtraBilling({ ...base, status: "PENDING" }).key).toBe("NOT_APPROVED");
    expect(summarizeExtraBilling({ ...base, status: "REJECTED" }).sentence).toContain("Declined");
  });
});

describe("matchesBillingFilter", () => {
  it("groups draft and issued as billed, and keeps the other groups apart", () => {
    expect(matchesBillingFilter("ON_DRAFT", "BILLED")).toBe(true);
    expect(matchesBillingFilter("ON_INVOICE", "BILLED")).toBe(true);
    expect(matchesBillingFilter("WAITING", "BILLED")).toBe(false);
    expect(matchesBillingFilter("WAITING", "WAITING")).toBe(true);
    expect(matchesBillingFilter("NOT_CHARGED", "NOT_CHARGED")).toBe(true);
    expect(matchesBillingFilter("NOT_APPROVED", "NOT_CHARGED")).toBe(false);
    expect(matchesBillingFilter("NOT_APPROVED", "ALL")).toBe(true);
  });
});

describe("clientBillingOutcomeText", () => {
  it("puts what a save did on the client side in words", () => {
    expect(clientBillingOutcomeText({ state: "ON_DRAFT", invoiceNumber: "INV-7", mode: "FOLDED" })).toBe(
      "Added to draft client invoice INV-7, on the job's line.",
    );
    expect(clientBillingOutcomeText({ state: "ON_DRAFT", invoiceNumber: "INV-7", mode: "OWN_LINE" })).toContain("as its own line");
    expect(clientBillingOutcomeText({ state: "ON_ISSUED_INVOICE", invoiceNumber: "INV-8" })).toContain("not changed");
    expect(clientBillingOutcomeText({ state: "NOT_BILLED", reason: "Not billed to the client." })).toBe("Not billed to the client.");
    expect(clientBillingOutcomeText(undefined)).toBeNull();
  });
});

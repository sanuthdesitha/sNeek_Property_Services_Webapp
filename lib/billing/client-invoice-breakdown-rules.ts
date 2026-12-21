/**
 * What an issued invoice is made of, for the client's own view. Pure.
 *
 * Every amount is a stored figure: the lines' `lineTotal`, and the invoice's
 * `subtotal`, `gstAmount` and `totalAmount`. Lines are grouped by property (a
 * job line through its job, a manual line through its own `propertyId`) and
 * summed in whole cents. Nothing is priced or recalculated here.
 *
 * If the lines do not add up to the stored subtotal the groups are withheld
 * (`groups` is null) so the page never shows parts that disagree with the
 * total the client is asked to pay; the stored totals are still returned.
 */

export interface BreakdownLineFacts {
  jobId: string | null;
  lineTotal: number | null;
  category: string;
  /** The property the line belongs to, when known. */
  propertyId: string | null;
  propertyName: string | null;
}

export interface BreakdownTotals {
  subtotal: number | null;
  gstAmount: number | null;
  totalAmount: number | null;
  gstEnabled: boolean | null;
}

export interface BreakdownGroup {
  key: string;
  label: string;
  /** Distinct jobs billed in this group. */
  cleans: number;
  /** Lines that bill no job (extras, charges, discounts). */
  otherItems: number;
  amount: number;
}

export interface InvoiceBreakdown {
  /** Null when the lines do not add up to the stored subtotal. */
  groups: BreakdownGroup[] | null;
  subtotal: number;
  /** Null when the invoice carries no GST. */
  gst: number | null;
  total: number;
  /** Distinct jobs billed on the whole invoice. */
  cleans: number;
}

const OTHER_KEY = "other";

function cents(value: number | null | undefined): number {
  const amount = Number(value ?? 0);
  return Number.isFinite(amount) ? Math.round(amount * 100) : 0;
}

export function buildInvoiceBreakdown(lines: readonly BreakdownLineFacts[], totals: BreakdownTotals): InvoiceBreakdown {
  type Working = { key: string; label: string; jobs: Set<string>; otherItems: number; cents: number };
  const groups = new Map<string, Working>();
  const allJobs = new Set<string>();
  let lineCents = 0;
  for (const line of lines) {
    const key = line.propertyId ?? OTHER_KEY;
    const entry = groups.get(key) ?? {
      key,
      label: line.propertyId ? line.propertyName?.trim() || "Property" : "Other charges",
      jobs: new Set<string>(),
      otherItems: 0,
      cents: 0,
    };
    if (line.jobId) {
      entry.jobs.add(line.jobId);
      allJobs.add(line.jobId);
    } else {
      entry.otherItems += 1;
    }
    entry.cents += cents(line.lineTotal);
    lineCents += cents(line.lineTotal);
    groups.set(key, entry);
  }
  const ordered = Array.from(groups.values()).sort((a, b) => {
    if ((a.key === OTHER_KEY) !== (b.key === OTHER_KEY)) return a.key === OTHER_KEY ? 1 : -1;
    return a.label.localeCompare(b.label) || a.key.localeCompare(b.key);
  });
  const gstCents = cents(totals.gstAmount);
  const consistent = lines.length > 0 && lineCents === cents(totals.subtotal);
  return {
    groups: consistent
      ? ordered.map((group) => ({ key: group.key, label: group.label, cleans: group.jobs.size, otherItems: group.otherItems, amount: group.cents / 100 }))
      : null,
    subtotal: cents(totals.subtotal) / 100,
    gst: totals.gstEnabled === false || gstCents === 0 ? null : gstCents / 100,
    total: cents(totals.totalAmount) / 100,
    cleans: allJobs.size,
  };
}

/** "4 cleans", "4 cleans, 1 other item", "2 other items"; null when the group has neither. */
export function groupCountLabel(group: Pick<BreakdownGroup, "cleans" | "otherItems">): string | null {
  const parts = [
    group.cleans > 0 ? `${group.cleans} clean${group.cleans === 1 ? "" : "s"}` : null,
    group.otherItems > 0 ? `${group.otherItems} other item${group.otherItems === 1 ? "" : "s"}` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : null;
}

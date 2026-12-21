import { describe, expect, it } from "vitest";
import { buildInvoiceBreakdown, groupCountLabel, type BreakdownLineFacts } from "@/lib/billing/client-invoice-breakdown-rules";
import { summarizeToPay, type ClientMoneyRow } from "@/lib/billing/client-portal-money";
import { summariseReadyToBill } from "@/lib/billing/ready-to-bill";
import { invoiceJobCount } from "@/lib/billing/client-invoice-list";

function line(overrides: Partial<BreakdownLineFacts>): BreakdownLineFacts {
  return { jobId: null, lineTotal: 0, category: "SERVICE", propertyId: null, propertyName: null, ...overrides };
}

const KIRRA = { propertyId: "p1", propertyName: "Kirra Beach House" };
const BONDI = { propertyId: "p2", propertyName: "Bondi Studio" };

describe("buildInvoiceBreakdown", () => {
  it("groups stored line totals by property, with other charges last", () => {
    const breakdown = buildInvoiceBreakdown(
      [
        line({ jobId: "j1", lineTotal: 130, ...KIRRA }),
        line({ jobId: "j2", lineTotal: 130.1, ...KIRRA }),
        line({ jobId: "j2", lineTotal: 20.2, ...KIRRA }),
        line({ jobId: "j3", lineTotal: 90, ...BONDI }),
        line({ lineTotal: 15, ...BONDI }),
        line({ lineTotal: -10, category: "DISCOUNT" }),
      ],
      { subtotal: 375.3, gstAmount: 37.53, totalAmount: 412.83, gstEnabled: true },
    );
    expect(breakdown.groups).toEqual([
      { key: "p2", label: "Bondi Studio", cleans: 1, otherItems: 1, amount: 105 },
      { key: "p1", label: "Kirra Beach House", cleans: 2, otherItems: 0, amount: 280.3 },
      { key: "other", label: "Other charges", cleans: 0, otherItems: 1, amount: -10 },
    ]);
    expect(breakdown).toMatchObject({ subtotal: 375.3, gst: 37.53, total: 412.83, cleans: 3 });
  });

  it("withholds the groups when the lines do not add up to the stored subtotal", () => {
    const breakdown = buildInvoiceBreakdown([line({ jobId: "j1", lineTotal: 100, ...KIRRA })], { subtotal: 120, gstAmount: 12, totalAmount: 132, gstEnabled: true });
    expect(breakdown.groups).toBeNull();
    expect(breakdown.total).toBe(132);
    expect(breakdown.cleans).toBe(1);
  });

  it("withholds the groups when no line was read, never an empty list that looks complete", () => {
    expect(buildInvoiceBreakdown([], { subtotal: 0, gstAmount: 0, totalAmount: 0, gstEnabled: true }).groups).toBeNull();
  });

  it("shows no GST row when the invoice carries none", () => {
    const totals = { subtotal: 100, gstAmount: 0, totalAmount: 100, gstEnabled: false };
    expect(buildInvoiceBreakdown([line({ jobId: "j1", lineTotal: 100, ...KIRRA })], totals).gst).toBeNull();
  });

  it("words the counts", () => {
    expect(groupCountLabel({ cleans: 4, otherItems: 0 })).toBe("4 cleans");
    expect(groupCountLabel({ cleans: 1, otherItems: 2 })).toBe("1 clean, 2 other items");
    expect(groupCountLabel({ cleans: 0, otherItems: 0 })).toBeNull();
  });
});

function moneyRow(overrides: Partial<ClientMoneyRow>): ClientMoneyRow {
  return {
    id: "i", invoiceNumber: "INV-1", state: "DUE", totalAmount: 100, owing: 100, payable: true, dueDay: "2026-12-20", dueProvisional: false,
    paidOn: null, periodStart: null, periodEnd: null, createdAt: new Date("2026-12-01T00:00:00Z"), cleanLineCount: null, otherLineCount: null,
    ...overrides,
  } as ClientMoneyRow;
}

describe("summarizeToPay overdue figures", () => {
  it("counts and sums only the overdue invoices", () => {
    const toPay = summarizeToPay([
      moneyRow({ id: "a", state: "OVERDUE", owing: 880, dueDay: "2026-12-11" }),
      moneyRow({ id: "b", state: "DUE", owing: 2490 }),
      moneyRow({ id: "c", state: "PAID", owing: 0 }),
    ]);
    expect(toPay).toMatchObject({ total: 3370, outstandingCount: 2, overdueCount: 1, overdueTotal: 880 });
    expect(toPay.primary?.id).toBe("a");
  });
});

describe("ready to bill days and invoice job count", () => {
  it("keeps the first and last scheduled day per client", () => {
    const job = (id: string, day: string) => ({ id, jobType: "AIRBNB_TURNOVER" as never, propertyId: "p1", fixedPrice: 100, clientId: "c1", clientName: "Acme", scheduledDate: new Date(`${day}T00:00:00Z`) });
    const summary = summariseReadyToBill([job("a", "2026-12-14"), job("b", "2026-12-01"), job("c", "2026-12-07")], { propertyRates: [], priceBook: [] });
    expect(summary.byClient[0]).toMatchObject({ jobs: 3, firstDay: "2026-12-01", lastDay: "2026-12-14" });
  });

  it("counts distinct jobs, and says null when the lines were not read", () => {
    expect(invoiceJobCount([{ jobId: "a" }, { jobId: "a" }, { jobId: "b" }, { jobId: null }])).toBe(2);
    expect(invoiceJobCount(undefined)).toBeNull();
  });
});

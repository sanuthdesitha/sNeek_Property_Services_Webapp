import { describe, expect, it } from "vitest";
import { FINANCE_TAB_LABEL, FINANCE_TAB_ORDER, resolveFinanceTab } from "@/components/v2/admin/finance-tab-labels";

describe("Invoices and payments tabs", () => {
  it("puts Today first and calls the old overview Reports", () => {
    expect(FINANCE_TAB_ORDER.map((key) => FINANCE_TAB_LABEL[key])).toEqual([
      "Today",
      "Client invoices",
      "Cleaner invoices",
      "Laundry invoices",
      "Pay runs",
      "Adjustments and time",
      "Reports",
    ]);
  });

  it("opens every old tab key on its content", () => {
    for (const key of ["invoices", "cleaner-invoices", "payroll", "adjustments", "overview", "today"] as const) {
      expect(resolveFinanceTab({ tab: key })).toEqual({ tab: key, adjustments: "pay" });
    }
    expect(resolveFinanceTab({ tab: "time" })).toEqual({ tab: "adjustments", adjustments: "time" });
  });

  it("names no tab for a bare or unknown link, so the page opens on the viewer's first tab", () => {
    expect(resolveFinanceTab(undefined).tab).toBeNull();
    expect(resolveFinanceTab({}).tab).toBeNull();
    expect(resolveFinanceTab({ tab: "nonsense" }).tab).toBeNull();
    expect(resolveFinanceTab({ tab: ["invoices", "payroll"] }).tab).toBeNull();
  });

  it("still opens the client list for an old link that carries only its filters", () => {
    expect(resolveFinanceTab({ status: "SENT" }).tab).toBe("invoices");
    expect(resolveFinanceTab({ client: "c1", page: "2" }).tab).toBe("invoices");
    // `q` alone is also the job page's "All extras" link to Adjustments, so it names no tab.
    expect(resolveFinanceTab({ q: "JOB-12" }).tab).toBeNull();
  });
});

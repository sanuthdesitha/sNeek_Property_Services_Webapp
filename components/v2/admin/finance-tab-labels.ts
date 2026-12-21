/**
 * Plain module (no "use client"): the server page reads these labels, and a
 * value exported from a client module cannot be read on the server.
 */
export type FinanceTabKey = "today" | "invoices" | "cleaner-invoices" | "laundry-invoices" | "payroll" | "adjustments" | "overview";

/** `overview` keeps its key so old links work; the tab is called Reports. */
export const FINANCE_TAB_LABEL: Record<FinanceTabKey, string> = {
  today: "Today",
  invoices: "Client invoices",
  "cleaner-invoices": "Cleaner invoices",
  "laundry-invoices": "Laundry invoices",
  payroll: "Pay runs",
  adjustments: "Adjustments and time",
  overview: "Reports",
};

export const FINANCE_TAB_ORDER: FinanceTabKey[] = ["today", "invoices", "cleaner-invoices", "laundry-invoices", "payroll", "adjustments", "overview"];

export type AdjustmentsView = "pay" | "time";
export type FinanceSearchParams = Record<string, string | string[] | undefined>;

/** The client list's own query keys (invoices/invoice-links.ts LIST_KEYS). */
const CLIENT_LIST_KEYS = ["status", "client", "from", "to", "xero", "sort", "dir", "page"];

/**
 * Which tab a URL asks for. Null means none was named: the page then opens on
 * the first tab the viewer may use. Old keys keep working: `time` is the time
 * view of Adjustments, and a link from before Today existed that carries only
 * the client list's filters still opens the client list.
 */
export function resolveFinanceTab(searchParams: FinanceSearchParams | undefined): { tab: FinanceTabKey | null; adjustments: AdjustmentsView } {
  const raw = typeof searchParams?.tab === "string" ? searchParams.tab : undefined;
  if (raw === "time") return { tab: "adjustments", adjustments: "time" };
  if (raw && (FINANCE_TAB_ORDER as string[]).includes(raw)) return { tab: raw as FinanceTabKey, adjustments: "pay" };
  if (!raw && CLIENT_LIST_KEYS.some((key) => searchParams?.[key] !== undefined)) return { tab: "invoices", adjustments: "pay" };
  return { tab: null, adjustments: "pay" };
}

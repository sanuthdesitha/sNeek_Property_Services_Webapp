import { format } from "date-fns";
import Link from "next/link";
import { Role } from "@prisma/client";
import { requireRole } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { getFinanceDashboardData } from "@/lib/finance/dashboard";
import { getFinanceHubSummary } from "@/lib/finance/hub";
import { listPayrollRuns } from "@/lib/payroll/engine";
import { getMoneyAttentionCounts } from "@/lib/admin/attention-counts";
import { getOpsAccess } from "@/lib/rbac/ops-access";
import { canUseOpsPath } from "@/lib/rbac/ops-catalog";
import { getXeroStatus } from "@/lib/xero/client";
import { readXeroSyncStatus } from "@/lib/billing/client-invoice-xero-sync";
import { EPageHeader } from "@/components/v2/ui/primitives";
import { EKpiLink } from "@/components/v2/admin/estate-kit";
import { cn } from "@/lib/utils";
import { FinanceTabNavV2 } from "@/components/v2/admin/finance-tab-nav";
import {
  FINANCE_TAB_LABEL,
  FINANCE_TAB_ORDER,
  resolveFinanceTab,
  type AdjustmentsView,
  type FinanceSearchParams,
  type FinanceTabKey,
} from "@/components/v2/admin/finance-tab-labels";
import { MoneyHeaderActions, type XeroConnectionSummary } from "@/components/v2/admin/finance/money-header-actions";
import { FinanceOverview } from "@/components/v2/admin/finance/finance-overview";
import { EstateInvoices } from "@/components/v2/admin/finance/estate-invoices";
import { BankMismatchNotice } from "@/components/v2/admin/finance/bank-mismatch-notice";
import { listBankRecordMismatches } from "@/lib/banking/bank-records";
import { EstatePayroll, type EstatePayrollRun } from "@/components/v2/admin/finance/estate-payroll";
import { EstatePayAdjustments } from "@/components/v2/admin/finance/pay-adjustments";
import { EstateTimeAdjustments } from "@/components/v2/admin/finance/time-adjustments";
import { CleanerInvoicesTabs } from "@/components/v2/admin/cleaner-invoices/cleaner-invoices-tabs";
import { MoneyTodayView } from "@/components/v2/admin/finance/today/money-today";
import { NotSentRow } from "@/components/v2/admin/finance/today/not-sent-row";
import { ReadyToPayPanel } from "@/components/v2/admin/finance/ready-to-pay-panel";
import { getMoneyToday, listCleanerInvoicesToPay, readPayChanges } from "@/lib/finance/money-today";
import type { LaundryTodayPart } from "@/components/v2/admin/finance/today/money-today";
import { LaundryInvoicesOffice } from "@/components/v2/admin/finance/laundry/laundry-invoices-office";
import { countLaundryInvoicesToCheck, OFFICE_LAUNDRY_FILTERS, type OfficeLaundryFilter } from "@/lib/laundry/laundry-invoices";

export const metadata = { title: "Invoices and payments · Estate admin" };
export const dynamic = "force-dynamic";

/**
 * Invoices and payments: what needs the office today, client invoices,
 * cleaner invoices, pay runs, pay and time changes and the reports on one
 * page. /v2/admin/payroll and /v2/admin/cleaner-invoices redirect here. Every
 * old `?tab=` value still lands on its content: `invoices`, `payroll`,
 * `adjustments`, `time`, `overview` (now called Reports) and
 * `cleaner-invoices`. With no `tab` the page opens on Today (2026-12-20); an
 * old link that carries only the client list's own filters still opens the
 * client list. `laundry-invoices` (2026-12-21) lists the invoices the laundry
 * team sends; `stage` picks its filter.
 */
const TAB_ORDER = FINANCE_TAB_ORDER;

function money(value: number) {
  return new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", maximumFractionDigits: 0 }).format(Number(value ?? 0));
}

async function readXero(): Promise<XeroConnectionSummary> {
  try {
    const status = await getXeroStatus();
    if (!status) return { state: "not-connected" };
    if (status.signIn === "lapsed") return { state: "lapsed", tenantName: status.tenantName ?? null };
    // The last renewal failed for now (retried automatically): not reported as connected.
    if (status.state === "attention") return { state: "unknown" };
    // The last whole hourly check against Xero that read everything it asked
    // for; not XeroConnection.lastSyncAt, which only records a token refresh.
    const sync = await readXeroSyncStatus().catch(() => ({ lastSuccessAt: null }));
    return { state: "connected", tenantName: status.tenantName ?? null, lastSyncAt: sync.lastSuccessAt, renewable: status.hasRefreshToken !== false };
  } catch {
    return { state: "unknown" };
  }
}

async function loadPayroll() {
  const [runs, cleaners] = await Promise.all([
    listPayrollRuns({ limit: 50 }),
    db.user.findMany({
      where: { role: Role.CLEANER, isActive: true },
      select: { id: true, name: true, email: true },
      orderBy: { name: "asc" },
    }),
  ]);
  const rows: EstatePayrollRun[] = runs.map((run) => ({
    id: run.id,
    periodStart: run.periodStart instanceof Date ? run.periodStart.toISOString() : String(run.periodStart),
    periodEnd: run.periodEnd instanceof Date ? run.periodEnd.toISOString() : String(run.periodEnd),
    status: String(run.status),
    grandTotal: Number(run.grandTotal ?? 0),
    cleanerCount: run.cleanerCount ?? run.payouts.length,
    createdAt: run.createdAt instanceof Date ? run.createdAt.toISOString() : String(run.createdAt),
    paidCount: run.payouts.filter((p) => p.status === "PAID").length,
    payoutCount: run.payouts.length,
  }));
  return { runs: rows, cleaners: cleaners.map((c) => ({ id: c.id, name: c.name || c.email || "Cleaner" })) };
}

async function PayRunsTab({ canOpenCleanerInvoices }: { canOpenCleanerInvoices: boolean }) {
  const [summary, payroll, bankMismatches, toPay] = await Promise.all([
    getFinanceHubSummary(),
    loadPayroll(),
    listBankRecordMismatches(),
    // Read apart from the runs: when it fails the panel says so and the runs still show.
    canOpenCleanerInvoices ? listCleanerInvoicesToPay().catch(() => "failed" as const) : Promise.resolve(null),
  ]);
  const lastRunLabel = summary.lastRun
    ? `${format(new Date(summary.lastRun.periodStart), "dd MMM")} – ${format(new Date(summary.lastRun.periodEnd), "dd MMM")}`
    : "No runs yet";
  return (
    <div className="space-y-4">
      <BankMismatchNotice rows={bankMismatches} />
      <section className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <EKpiLink label="Payroll due (MTD)" value={money(summary.payrollDue)} tone={summary.payrollDue > 0 ? "info" : "neutral"} />
        <EKpiLink label={`Last run · ${lastRunLabel}`} value={summary.lastRun ? money(summary.lastRun.grandTotal) : "—"} tone="gold" />
      </section>
      <EstatePayroll runs={payroll.runs} cleaners={payroll.cleaners} />
      {toPay ? <ReadyToPayPanel data={toPay} /> : null}
    </div>
  );
}

async function OverviewTab({ canReviewCosts }: { canReviewCosts: boolean }) {
  const [summary, data] = await Promise.all([getFinanceHubSummary(), getFinanceDashboardData()]);
  return (
    <div className="space-y-4">
      <section className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <EKpiLink label="Revenue MTD" value={money(summary.revenueMtd)} />
        <EKpiLink
          label={`Outstanding · ${summary.outstandingCount} issued`}
          value={money(summary.outstandingReceivables)}
          tone={summary.outstandingReceivables > 0 ? "warning" : "neutral"}
          href="/v2/admin/finance?tab=invoices&status=SENT"
        />
      </section>
      <FinanceOverview data={data} canReviewCosts={canReviewCosts} />
    </div>
  );
}

async function AdjustmentsTab({ view, initialSearch }: { view: AdjustmentsView; initialSearch?: string }) {
  // Counts for the two chips. Null when they cannot be read: the chip then shows no number.
  const pending = await readPayChanges().catch(() => null);
  const toDecide = (count: number | undefined) => (count ? ` · ${count} to decide` : "");
  const links: Array<{ key: AdjustmentsView; label: string; tab: string }> = [
    { key: "pay", label: `Extra pay${toDecide(pending?.payRequests.count)}`, tab: "adjustments" },
    { key: "time", label: `Time${toDecide(pending?.timeRequests)}`, tab: "time" },
  ];
  return (
    <div className="space-y-4">
      <div>
        <h3 className="e-display-sm">Pay and time changes</h3>
        <p className="text-[0.8125rem] text-[hsl(var(--e-text-secondary))]">
          Extra pay a cleaner asked for, and corrections to recorded time. Each is decided on its own list.
        </p>
      </div>
      <nav aria-label="Pay and time changes" className="flex flex-wrap gap-1.5">
        {links.map((link) => (
          <Link
            key={link.key}
            href={`/v2/admin/finance?tab=${link.tab}`}
            scroll={false}
            aria-current={view === link.key ? "page" : undefined}
            className={cn(
              "inline-flex h-9 items-center rounded-[var(--e-radius-pill)] border px-3 text-[0.8125rem] font-[500]",
              view === link.key
                ? "border-[hsl(var(--e-primary)/0.35)] bg-[hsl(var(--e-primary-soft))] font-[600] text-[hsl(var(--e-primary))]"
                : "border-[hsl(var(--e-border-strong))] bg-[hsl(var(--e-surface))] text-[hsl(var(--e-text-secondary))]",
            )}
          >
            {link.label}
          </Link>
        ))}
      </nav>
      {view === "time" ? <EstateTimeAdjustments /> : <EstatePayAdjustments initialSearch={initialSearch} />}
    </div>
  );
}

export default async function AdminFinancePage({ searchParams }: { searchParams?: FinanceSearchParams }) {
  const session = await requireRole([Role.ADMIN, Role.OPS_MANAGER]);

  // ADMIN: full rights. OPS_MANAGER: only the tabs their packs allow, using
  // the same tab → feature mapping middleware applies to this page.
  const levels = await getOpsAccess(session.user);
  const allowed = TAB_ORDER.filter((key) => !levels || canUseOpsPath(levels, `/v2/admin/finance?tab=${key}`));
  const requested = resolveFinanceTab(searchParams);
  const tab: FinanceTabKey | null = requested.tab
    ? allowed.includes(requested.tab)
      ? requested.tab
      : null
    : (allowed[0] ?? null);

  const [badges, xero] = await Promise.all([getMoneyAttentionCounts(), readXero()]);
  const canBill = allowed.includes("invoices");
  const canSeeCleanerInvoices = allowed.includes("cleaner-invoices");
  const canSeeLaundryInvoices = allowed.includes("laundry-invoices");
  // Read apart from the rest: a failure shows as unknown, never as none to check.
  const laundryToCheck: LaundryTodayPart = canSeeLaundryInvoices
    ? await countLaundryInvoicesToCheck()
        .then((value) => ({ state: "ok" as const, ...value }))
        .catch(() => ({ state: "failed" as const }))
    : null;
  const rawStage = typeof searchParams?.stage === "string" ? searchParams.stage : "SUBMITTED";
  const laundryFilter: OfficeLaundryFilter = (OFFICE_LAUNDRY_FILTERS as readonly string[]).includes(rawStage)
    ? (rawStage as OfficeLaundryFilter)
    : "SUBMITTED";
  // Today reads only the parts this viewer's packs allow.
  const today = tab === "today" ? await getMoneyToday({ clients: canBill, cleaners: canSeeCleanerInvoices }) : null;

  return (
    <div className="space-y-5">
      <EPageHeader
        title="Invoices and payments"
        description="Money in and money out on one page: what needs you today, client, cleaner and laundry invoices, pay runs and pay changes."
        actions={<MoneyHeaderActions xero={xero} canBill={canBill} newInvoiceDockedOnPhone={tab === "invoices"} />}
      />
      <FinanceTabNavV2
        active={tab ?? "invoices"}
        tabs={allowed}
        badges={{
          clientToSend: canBill ? badges.clientInvoicesToSend : null,
          cleanerToReview: canSeeCleanerInvoices ? badges.cleanerInvoices : null,
          laundryToCheck: laundryToCheck?.state === "ok" ? laundryToCheck.count : null,
        }}
      />
      <div className="min-w-0">
        <h2 className="sr-only">{tab ? FINANCE_TAB_LABEL[tab] : "Not available"}</h2>
        {tab === null ? (
          <p role="alert" className="text-[0.875rem] text-[hsl(var(--e-text-secondary))]">
            This section is not available to your account.
          </p>
        ) : null}
        {today ? (
          <MoneyTodayView
            today={today}
            canOpenPayRuns={allowed.includes("payroll")}
            notSent={canSeeCleanerInvoices ? <NotSentRow /> : null}
            laundry={laundryToCheck}
          />
        ) : null}
        {tab === "invoices" ? <EstateInvoices /> : null}
        {tab === "cleaner-invoices" ? (
          <div className="space-y-4">
            <p className="text-[0.875rem] text-[hsl(var(--e-muted-foreground))]">
              Predict what each cleaner will invoice before they submit, then review and settle the invoices they have sent —
              approve{session.user.role === Role.ADMIN ? "" : " (administrators only)"}, push to Xero, record payment, reverse or
              delete (a reversed or deleted invoice lets the cleaner resend a corrected one).
            </p>
            <CleanerInvoicesTabs role={session.user.role} />
          </div>
        ) : null}
        {tab === "laundry-invoices" ? (
          <LaundryInvoicesOffice filter={laundryFilter} isAdmin={session.user.role === Role.ADMIN} />
        ) : null}
        {tab === "payroll" ? <PayRunsTab canOpenCleanerInvoices={canSeeCleanerInvoices} /> : null}
        {tab === "adjustments" ? <AdjustmentsTab view={requested.adjustments} initialSearch={typeof searchParams?.q === "string" ? searchParams.q.slice(0, 80) : undefined} /> : null}
        {tab === "overview" ? <OverviewTab canReviewCosts={session.user.role === Role.ADMIN} /> : null}
      </div>
    </div>
  );
}

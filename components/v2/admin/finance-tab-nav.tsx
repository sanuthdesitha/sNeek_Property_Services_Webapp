"use client";

/**
 * Tab row for Invoices and payments, in the concept's large underlined style.
 * Link-driven (`?tab=`), so every tab is deep-linkable and survives reload.
 * "Adjustments and time" covers the old `adjustments` and `time` keys; both
 * still work and choose its sub-view.
 *
 * Phones (below 640px, board "Admin invoices and payments on a phone"): one
 * "Section" selector with the same tabs and counts, instead of a row that
 * scrolls sideways.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { cn } from "@/lib/utils";
import { EPill } from "@/components/v2/ui/pill";
import { ESelect } from "@/components/v2/admin/estate-kit";

import { FINANCE_TAB_LABEL, type FinanceTabKey } from "./finance-tab-labels";

export type FinanceTabBadges = { clientToSend: number | null; cleanerToReview: number | null; laundryToCheck?: number | null };

const tabHref = (key: FinanceTabKey) => `/v2/admin/finance?tab=${key}`;

function badgeText(key: FinanceTabKey, badges: FinanceTabBadges): string | null {
  if (key === "invoices" && badges.clientToSend) return `${badges.clientToSend} to send`;
  if (key === "cleaner-invoices" && badges.cleanerToReview) return `${badges.cleanerToReview} to review`;
  if (key === "laundry-invoices" && badges.laundryToCheck) return `${badges.laundryToCheck} to check`;
  return null;
}

export function FinanceTabNavV2({
  active,
  tabs,
  badges,
}: {
  active: FinanceTabKey;
  /** Tabs this viewer may open (operations-manager packs can hide some). */
  tabs: FinanceTabKey[];
  badges: FinanceTabBadges;
}) {
  const router = useRouter();

  return (
    <nav aria-label="Invoices and payments sections">
      <label className="block sm:hidden">
        <span className="mb-1 block text-[0.75rem] font-[600] text-[hsl(var(--e-text-secondary))]">Section</span>
        <ESelect
          value={active}
          onChange={(event) => router.push(tabHref(event.target.value as FinanceTabKey), { scroll: false })}
          className="w-full"
        >
          {tabs.map((key) => {
            const badge = badgeText(key, badges);
            return (
              <option key={key} value={key}>
                {FINANCE_TAB_LABEL[key]}
                {badge ? ` (${badge})` : ""}
              </option>
            );
          })}
        </ESelect>
      </label>
      <div className="-mx-1 hidden overflow-x-auto px-1 [scrollbar-width:none] sm:block [&::-webkit-scrollbar]:hidden">
        <div className="flex min-w-max items-center gap-7 border-b border-[hsl(var(--e-border))]">
          {tabs.map((key) => {
            const isActive = key === active;
            const badge = badgeText(key, badges);
            return (
              <Link
                key={key}
                href={tabHref(key)}
                scroll={false}
                aria-current={isActive ? "page" : undefined}
                className={cn(
                  "-mb-px inline-flex min-h-[2.75rem] items-center gap-2 whitespace-nowrap border-b-2 px-0.5 text-[0.875rem] transition-colors",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--e-ring))]",
                  isActive
                    ? "border-[hsl(var(--e-primary))] font-[600] text-[hsl(var(--e-primary))]"
                    : "border-transparent font-[500] text-[hsl(var(--e-muted-foreground))] hover:text-[hsl(var(--e-foreground))]",
                )}
              >
                {FINANCE_TAB_LABEL[key]}
                {badge ? <EPill tone={key === "invoices" ? "gold" : "warn"}>{badge}</EPill> : null}
              </Link>
            );
          })}
        </div>
      </div>
    </nav>
  );
}

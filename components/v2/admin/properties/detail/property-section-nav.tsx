"use client";

/**
 * The property page's section list (2026-12-16), in place of the seven tabs.
 * Desktop: a column beside the open section. Phone: the list is its own
 * screen; a section opens with "All sections" to come back.
 *
 * Badges say what needs the office: What's here counts lines not answered
 * plus cleaner suggestions waiting. A count that has not loaded shows nothing,
 * never 0.
 */
import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { PROPERTY_SECTION_GROUPS, PROPERTY_TAB_LABEL, type PropertyTab } from "@/lib/properties/detail-tabs";

export type SectionBadge = { count: number; tone: "attention" | "plain" };

function Badge({ badge }: { badge: SectionBadge | undefined }) {
  if (!badge || badge.count <= 0) return null;
  return (
    <span
      className={cn(
        "e-tnum ml-auto inline-flex min-w-[1.5rem] flex-none items-center justify-center rounded-full px-1.5 text-[0.75rem] font-[600] leading-5",
        badge.tone === "attention"
          ? "bg-[hsl(var(--e-warning-soft))] text-[hsl(var(--e-warning))]"
          : "bg-[hsl(var(--e-muted))] text-[hsl(var(--e-muted-foreground))]",
      )}
    >
      {badge.count}
    </span>
  );
}

export function PropertySectionNav({
  active,
  badges,
  onSelect,
  className,
}: {
  active: PropertyTab;
  badges: Partial<Record<PropertyTab, SectionBadge>>;
  onSelect: (tab: PropertyTab) => void;
  className?: string;
}) {
  return (
    <nav aria-label="Property sections" className={cn("flex min-w-0 flex-col gap-3", className)}>
      {PROPERTY_SECTION_GROUPS.map((group) => (
        <div key={group.label ?? "top"} className="flex flex-col gap-0.5">
          {group.label ? (
            <p className="px-3 pb-1 text-[0.6875rem] font-[600] uppercase tracking-[0.08em] text-[hsl(var(--e-muted-foreground))]">{group.label}</p>
          ) : null}
          <ul className="flex flex-col gap-0.5">
            {group.sections.map((tab) => {
              const current = tab === active;
              return (
                <li key={tab}>
                  <button
                    type="button"
                    aria-current={current ? "page" : undefined}
                    onClick={() => onSelect(tab)}
                    className={cn(
                      "flex min-h-11 w-full items-center gap-2 rounded-[var(--e-radius)] px-3 text-left text-[0.875rem] transition-colors",
                      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--e-ring))]",
                      current
                        ? "bg-[hsl(var(--e-primary)/0.1)] font-[600] text-[hsl(var(--e-primary))]"
                        : "font-[500] text-[hsl(var(--e-foreground))] hover:bg-[hsl(var(--e-muted))]",
                    )}
                  >
                    <span className="min-w-0 flex-1 truncate">{PROPERTY_TAB_LABEL[tab]}</span>
                    <Badge badge={badges[tab]} />
                    <ChevronRight aria-hidden className="size-4 flex-none text-[hsl(var(--e-muted-foreground))] lg:hidden" />
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

/** Phone only: back from a section to the list. */
export function AllSectionsButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex min-h-11 items-center gap-1 self-start rounded-[var(--e-radius)] pr-3 text-[0.875rem] font-[600] text-[hsl(var(--e-primary))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--e-ring))] lg:hidden"
    >
      <ChevronLeft aria-hidden className="size-4" />
      All sections
    </button>
  );
}

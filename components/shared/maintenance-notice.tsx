/**
 * The maintenance page's content (brief feature 3 redesign, 2026-12-20, canvas
 * "Maintenance mode redesign"), shared by /system-maintenance and the live
 * preview in Settings › Maintenance mode. Presentational, no hooks: the
 * caller supplies the words and the check controls.
 */
import * as React from "react";
import { cn } from "@/lib/utils";
import { toneNoticeClass } from "@/components/v2/ui/tone-band";
import type { ExpectedBack } from "@/lib/maintenance/expected-back";

export function MaintenanceMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 120 88" fill="none" aria-hidden="true" className={className}>
      <rect x="0" y="78" width="120" height="2" rx="1" fill="hsl(var(--e-border))" />
      <path d="M18 78V40L52 14l34 26v38" stroke="hsl(var(--e-primary))" strokeWidth="3" strokeLinejoin="round" />
      <rect x="42" y="50" width="20" height="28" rx="2" stroke="hsl(var(--e-primary))" strokeWidth="3" />
      <circle cx="92" cy="30" r="13" stroke="hsl(var(--e-gold))" strokeWidth="3" />
      <circle cx="92" cy="30" r="4" fill="hsl(var(--e-gold))" />
      <path d="M92 13v-5M92 52v-5M75 30h-5M114 30h-5M80 18l-3-3M107 45l-3-3M80 42l-3 3M107 15l-3 3" stroke="hsl(var(--e-gold))" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

export function BrandLine({ compact = false }: { compact?: boolean }) {
  return (
    <p className="flex items-baseline gap-2.5">
      <span className={cn("e-serif font-[600] tracking-[-0.01em] text-[hsl(var(--e-primary))]", compact ? "text-[1.125rem]" : "text-[1.625rem]")}>sNeek</span>
      {compact ? null : <span className="text-[0.625rem] font-[600] tracking-[0.14em] text-[hsl(var(--e-muted-foreground))]">PROPERTY SERVICES</span>}
    </p>
  );
}

export function MaintenanceStatusPill({ tone, children }: { tone: "attention" | "good"; children: React.ReactNode }) {
  return (
    <span className={cn("inline-flex items-center gap-2 self-start rounded-full px-3 py-1 text-[0.75rem] font-[600]", toneNoticeClass(tone))}>
      <span
        aria-hidden
        className={cn(
          "h-2 w-2 rounded-full",
          tone === "attention" ? "bg-[hsl(var(--e-warning))] motion-safe:animate-pulse" : "bg-[hsl(var(--e-success))]",
        )}
      />
      {children}
    </span>
  );
}

export function OfficeMessage({ message, back, compact = false }: { message: string; back: ExpectedBack | null; compact?: boolean }) {
  return (
    <section aria-label="From the office" className={cn("flex flex-col gap-2 rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] bg-[hsl(var(--e-surface))]", compact ? "p-3" : "p-4")}>
      <span className="text-[0.6875rem] font-[600] tracking-[0.1em] text-[hsl(var(--e-muted-foreground))]">FROM THE OFFICE</span>
      <p className={cn("whitespace-pre-line [overflow-wrap:anywhere]", compact ? "text-[0.75rem] leading-[1.5]" : "text-[0.9375rem] leading-[1.5]")}>{message}</p>
      {back ? (
        <p className={cn("border-t border-[hsl(var(--e-border))] pt-2 text-[hsl(var(--e-text-secondary))]", compact ? "text-[0.75rem]" : "text-[0.8125rem]")}>
          Expected back around <b className="text-[hsl(var(--e-foreground))]">{back.time}</b>
          {compact ? null : <> · {back.relative}</>}
        </p>
      ) : null}
    </section>
  );
}

export function WorkIsSafe({ compact = false }: { compact?: boolean }) {
  return (
    <section aria-label="Your work is safe" className={cn("flex gap-3 rounded-[var(--e-radius)]", toneNoticeClass("good"), compact ? "px-3 py-2.5" : "p-4")}>
      {compact ? null : (
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden className="mt-px shrink-0">
          <path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z" />
          <path d="M9 12l2 2 4-4" />
        </svg>
      )}
      <div className="flex flex-col gap-1">
        <b className={compact ? "text-[0.75rem]" : "text-[0.9375rem]"}>Your work is safe</b>
        {compact ? null : (
          <span className="text-[0.875rem] leading-[1.5]">Photos and answers you haven’t sent yet stay on this device. They send by themselves when we’re back.</span>
        )}
      </div>
    </section>
  );
}

/** The closed page as a small phone, for the Settings preview. */
export function MaintenancePreview({ message, back }: { message: string; back: ExpectedBack | null }) {
  return (
    <div className="flex flex-col gap-3 rounded-[28px] border-[8px] border-[hsl(var(--e-foreground))] bg-[hsl(var(--e-background))] px-4 py-5 text-[hsl(var(--e-foreground))]">
      <BrandLine compact />
      <MaintenanceStatusPill tone="attention">Planned maintenance</MaintenanceStatusPill>
      <p className="e-serif text-[1.375rem] font-[600] leading-[1.15]">We’re making a few improvements</p>
      <OfficeMessage message={message || "Your message appears here."} back={back} compact />
      <WorkIsSafe compact />
      <span aria-hidden className="flex min-h-[34px] items-center justify-center rounded-[var(--e-radius-sm)] bg-[hsl(var(--e-primary))] text-[0.75rem] font-[600] text-[hsl(var(--e-primary-foreground))]">Check now</span>
    </div>
  );
}

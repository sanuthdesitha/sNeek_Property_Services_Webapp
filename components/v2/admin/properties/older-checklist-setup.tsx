"use client";

/**
 * The older per-property checklist tools (module builder and form copies),
 * kept behind a closed disclosure on Property › Forms. They still work for
 * properties set up that way; nothing is mounted until it is opened.
 */
import * as React from "react";
import { ChevronDown } from "lucide-react";
import { ECard } from "@/components/v2/ui/primitives";

export function OlderChecklistSetup({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = React.useState(false);
  const [mounted, setMounted] = React.useState(false);
  const panelId = React.useId();
  return (
    <ECard className="overflow-hidden p-0">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => { setOpen((value) => !value); setMounted(true); }}
        className="flex min-h-11 w-full items-center justify-between gap-3 px-4 py-2.5 text-left"
      >
        <span className="min-w-0">
          <span className="block text-[0.9375rem] font-[600]">Older setup: property form copies</span>
          <span className="block text-[0.8125rem] text-[hsl(var(--e-text-secondary))]">The module builder and per-type form copies used before the live checklist.</span>
        </span>
        <ChevronDown aria-hidden className={`h-4 w-4 shrink-0 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      <div id={panelId} hidden={!open} className="space-y-3 border-t border-[hsl(var(--e-border))] p-3">
        {mounted ? children : null}
      </div>
    </ECard>
  );
}

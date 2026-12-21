"use client";

/**
 * The earlier PDF tool (period, property, template, download) kept as a
 * secondary tool under the laundry invoice (2026-12-21). Nothing loads until
 * it is opened; once opened it stays mounted, so a half-filled template is
 * kept when it is closed again.
 */
import { useId, useState } from "react";
import { ChevronDown } from "lucide-react";
import { ECard } from "@/components/v2/ui/primitives";
import { cn } from "@/lib/utils";
import { InvoicesPanel } from "./invoices-panel";

type PropertyOption = { id: string; name: string; suburb: string };

export function LaundryPdfDisclosure({ properties }: { properties: PropertyOption[] }) {
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState(false);
  const regionId = useId();
  return (
    <ECard className="overflow-hidden">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={regionId}
        onClick={() => {
          setOpen((value) => !value);
          setOpened(true);
        }}
        className="flex min-h-11 w-full items-center justify-between gap-3 px-4 py-2.5 text-left text-[0.875rem] font-[600] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[hsl(var(--e-primary))]"
      >
        <span>PDF report by property</span>
        <ChevronDown aria-hidden="true" className={cn("h-4 w-4 shrink-0 transition-transform", open && "rotate-180")} />
      </button>
      {opened ? (
        <div id={regionId} hidden={!open} className="border-t border-[hsl(var(--e-border))] p-4">
          <InvoicesPanel properties={properties} />
        </div>
      ) : null}
    </ECard>
  );
}

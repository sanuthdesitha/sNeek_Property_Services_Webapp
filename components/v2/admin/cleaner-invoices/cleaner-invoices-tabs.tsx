"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { useRestorableState } from "@/hooks/use-restorable-state";

/**
 * The Cleaner invoices tab's two views over the same domain:
 *   • "Submitted" — invoices payees have sent: the paged table, review page,
 *     approve, Xero, payment, reverse, delete.
 *   • "Predicted" — what each active payee is expected to invoice before they
 *     submit (unchanged in function).
 * The switch uses the shared filter chips (toggle buttons) and remembers the
 * last view.
 */
import { EFilterChips } from "@/components/v2/ui/filter-chips";
import { CleanerInvoicesWorkspace } from "@/components/v2/admin/cleaner-invoices/cleaner-invoices-workspace";
import { ExpectedInvoicesPanel } from "@/components/v2/admin/cleaner-invoices/expected-invoices-panel";

type ViewKey = "submitted" | "predicted";

export function CleanerInvoicesTabs({ role }: { role: string }) {
  const [view, setView] = useRestorableState<ViewKey>("cleaner-invoices-tabs:tab", "submitted");
  // A link from Today names the view it wants (`view=`); without it the last
  // view is kept. The link decides the first render, so the other view never
  // mounts and starts reads it would abandon; a chosen chip then takes over.
  const param = useSearchParams().get("view");
  const linkedView: ViewKey | null = param === "submitted" || param === "predicted" ? param : null;
  const [chosen, setChosen] = useState(false);
  const shown = !chosen && linkedView ? linkedView : view;
  function choose(next: ViewKey) {
    setChosen(true);
    setView(next);
  }
  return (
    <div className="space-y-4">
      <EFilterChips
        label="Cleaner invoice view"
        chips={[
          { key: "submitted", label: "Submitted" },
          { key: "predicted", label: "Predicted" },
        ]}
        active={shown}
        onChange={choose}
      />
      {shown === "predicted" ? <ExpectedInvoicesPanel /> : <CleanerInvoicesWorkspace role={role} />}
    </div>
  );
}

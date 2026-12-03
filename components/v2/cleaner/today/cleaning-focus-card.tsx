/**
 * Today: "This fortnight's focus" (or "This week's focus") — the one focus
 * area the office sets at every property in the current period (pilot
 * "Cleaning focus", 2026-11-30). Server-rendered from `cleanerDashboardFocus`;
 * nothing is drawn when no focus applies or the pilot is off for this cleaner.
 */
import { Sparkles } from "lucide-react";
import { ECard, ECardBody } from "@/components/v2/ui/primitives";
import { toneNoticeClass } from "@/components/v2/ui/tone-band";
import { focusExplainer, formatDateRange } from "@/lib/cleaning-focus/model";
import type { DashboardFocus } from "@/lib/cleaning-focus/job";

export function CleaningFocusCard({ focus }: { focus: DashboardFocus }) {
  if (focus.status === "none") return null;
  if (focus.status === "unavailable") {
    return (
      <p role="status" className={`rounded-[var(--e-radius)] ${toneNoticeClass("attention")} p-3 text-[0.8125rem]`}>
        The cleaning focus could not be loaded. It shows on each job when you open it.
      </p>
    );
  }
  return (
    <section aria-labelledby="today-cleaning-focus">
      <ECard>
        <ECardBody className="space-y-2 pt-5">
          <h2 id="today-cleaning-focus" className="e-eyebrow flex items-center gap-1.5">
            <Sparkles aria-hidden className="h-3.5 w-3.5 text-[hsl(var(--e-gold))]" /> {focus.heading}
          </h2>
          <p className="text-[1.0625rem] font-[650] [overflow-wrap:anywhere]">{focus.title}</p>
          <p className="whitespace-pre-wrap text-[0.875rem] text-[hsl(var(--e-text-secondary))] [overflow-wrap:anywhere]">{focus.instructions}</p>
          <p className="text-[0.8125rem] text-[hsl(var(--e-text-secondary))]">{focusExplainer(focus.startDate, focus.endDate, focus.propertyNames ? "chosen" : "every")}</p>
          <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
            {formatDateRange(focus.startDate, focus.endDate)}
            {focus.propertyNames ? ` · At ${focus.propertyNames.join(", ")}` : " · Every property"}
            {focus.proofRequired ? " · Add a photo in Wrap up on each job" : ""}
          </p>
        </ECardBody>
      </ECard>
    </section>
  );
}

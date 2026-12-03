"use client";

/**
 * Section overview (pilot "New cleaner job flow"). Owner decision 2026-11-30:
 * cleaners take and add photos whenever they like, in any order, including
 * all at the end — the checklist is no longer worked one room at a time and
 * nothing here holds a section back. Every section of the form stays on
 * screen (the accordion); this panel only informs and navigates: how many
 * sections have nothing missing, "Go to section" (any section, any time) and
 * what is still missing per section, each a jump.
 *
 * Nothing is stored by this component and nothing it shows blocks anything:
 * a section has nothing missing exactly when the shared validation
 * (lib/forms/navigation.ts) finds nothing missing in it, the same check the
 * submit list uses. The submit route's own gates are unchanged.
 */
import * as React from "react";
import { CheckCircle2, Lock, Video } from "lucide-react";
import { stripHtmlToText } from "@/lib/forms/sanitize";
import { toneNoticeClass } from "@/components/v2/ui/tone-band";

/** One thing still missing in a section: a form question, or a room reminder waiting for "Done". */
export type SectionMissingItem = { fieldId: string; label: string; kind: "field" | "reminder" };

export type SectionStatus = {
  id: string;
  label: string;
  missing: SectionMissingItem[];
};

/** Window event asking the form to open one section and scroll to it (FormRenderer listens). */
export const OPEN_FORM_SECTION_EVENT = "sneek:open-form-section";

export function openFormSection(sectionId: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(OPEN_FORM_SECTION_EVENT, { detail: { sectionId } }));
}

function sectionStatusText(section: SectionStatus): string {
  return section.missing.length === 0 ? "nothing missing" : `${section.missing.length} missing`;
}

export function SectionOverview({
  sections,
  onOpenSection,
  onJump,
}: {
  sections: SectionStatus[];
  onOpenSection: (sectionId: string) => void;
  onJump: (item: SectionMissingItem, sectionId: string) => void;
}) {
  const selectId = React.useId();
  if (sections.length === 0) return null;
  const completeCount = sections.filter((section) => section.missing.length === 0).length;
  const withMissing = sections.filter((section) => section.missing.length > 0);
  const missingCount = withMissing.reduce((total, section) => total + section.missing.length, 0);
  const percent = Math.round((completeCount / sections.length) * 100);
  return (
    <section aria-labelledby={`${selectId}-title`} className="space-y-2 rounded-[var(--e-radius-lg)] border border-[hsl(var(--e-border))] bg-[hsl(var(--e-surface))] p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id={`${selectId}-title`} className="text-[0.9375rem] font-[650]">Checklist sections</h2>
        <span className="text-[0.75rem] tabular-nums text-[hsl(var(--e-muted-foreground))]">
          {completeCount} of {sections.length} with nothing missing
        </span>
      </div>
      <div aria-hidden className="h-1.5 overflow-hidden rounded-full bg-[hsl(var(--e-muted))]">
        <div className="h-full bg-[hsl(var(--e-success))]" style={{ width: `${percent}%` }} />
      </div>
      <p className="text-[0.8125rem] text-[hsl(var(--e-text-secondary))]">
        Take the photos whenever it suits you, in any order. The app shows what is still missing.
      </p>
      <label htmlFor={selectId} className="block text-[0.75rem] font-[550]">
        Go to section
        <select
          id={selectId}
          className="mt-1 h-10 w-full rounded-[var(--e-radius-sm)] border border-[hsl(var(--e-input))] bg-[hsl(var(--e-surface))] px-2.5 text-[16px] sm:text-[0.8125rem]"
          value=""
          onChange={(event) => {
            if (event.target.value) onOpenSection(event.target.value);
          }}
        >
          <option value="">Choose a section…</option>
          {sections.map((section) => (
            <option key={section.id} value={section.id}>
              {stripHtmlToText(section.label)} — {sectionStatusText(section)}
            </option>
          ))}
        </select>
      </label>
      {missingCount > 0 ? (
        <details className={`rounded-[var(--e-radius)] ${toneNoticeClass("attention")} p-2`}>
          <summary className="cursor-pointer text-[0.75rem] font-[600]">
            Still missing: {missingCount} {missingCount === 1 ? "item" : "items"} in {withMissing.length} {withMissing.length === 1 ? "section" : "sections"}
          </summary>
          <ul className="mt-1.5 space-y-1.5">
            {withMissing.map((section) => (
              <li key={section.id}>
                <p className="px-1.5 text-[0.75rem] font-[650] [overflow-wrap:anywhere]">{stripHtmlToText(section.label)}</p>
                <ul className="space-y-0.5">
                  {section.missing.map((item) => (
                    <li key={item.fieldId}>
                      <button
                        type="button"
                        onClick={() => onJump(item, section.id)}
                        className="min-h-9 w-full rounded-[var(--e-radius-sm)] px-1.5 text-left text-[0.8125rem] underline-offset-2 [overflow-wrap:anywhere] hover:underline focus-visible:outline focus-visible:outline-2"
                      >
                        {stripHtmlToText(item.label)}
                      </button>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </details>
      ) : (
        <p className="flex items-center gap-1.5 text-[0.8125rem] text-[hsl(var(--e-success))]">
          <CheckCircle2 aria-hidden className="h-4 w-4" /> Nothing missing in the checklist.
        </p>
      )}
    </section>
  );
}

/** Shown instead of the rest of the checklist until the arrival video is uploaded. */
export function ArrivalVideoLockNotice() {
  return (
    <div role="status" className={`flex items-start gap-2 rounded-[var(--e-radius)] ${toneNoticeClass("attention")} p-3 text-[0.8125rem]`}>
      <Lock aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
      <p>
        <span className="font-[600]">
          <Video aria-hidden className="mr-1 inline h-4 w-4" />
          Upload the arrival video first.
        </span>{" "}
        One video of the whole property, before you touch anything. Any length is fine; it is made smaller automatically. If your phone split it, add every part to the same question. The rest of the checklist opens once it is uploaded.
      </p>
    </div>
  );
}

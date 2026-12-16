"use client";

/**
 * Two read-only summaries built on What's here (2026-12-16):
 *  - "What cleaners see here": for each job type, the form cleaners get at
 *    this property and which of its sections show, hide or wait for an answer.
 *  - Overview's "Setup": what is left to finish at this property, each line
 *    opening its section.
 */
import { AlertTriangle, Check, CircleDashed, X } from "lucide-react";
import { EBadge, EButton, ECard } from "@/components/v2/ui/primitives";
import type { FormPreview } from "@/lib/properties/amenities-server";
import type { PropertyTab } from "@/lib/properties/detail-tabs";
import type { PropertyRecord } from "./property-record";
import { amenityAttention, type AmenitiesRemote } from "./use-amenities";

function SectionLine({ state, title, reason }: { state: "shown" | "hidden" | "unanswered"; title: string; reason: string }) {
  const icon =
    state === "shown" ? <Check aria-hidden className="h-4 w-4 text-[hsl(var(--e-success))]" />
    : state === "unanswered" ? <AlertTriangle aria-hidden className="h-4 w-4 text-[hsl(var(--e-warning))]" />
    : <X aria-hidden className="h-4 w-4 text-[hsl(var(--e-muted-foreground))]" />;
  const word = state === "shown" ? "Shown" : state === "unanswered" ? "Waiting for an answer" : "Hidden";
  return (
    <li className="flex items-start gap-2 border-t border-[hsl(var(--e-border))] py-2 text-[0.8125rem] first:border-t-0">
      <span className="mt-px">{icon}</span>
      <span className={"min-w-0 flex-1 break-words " + (state === "hidden" ? "text-[hsl(var(--e-muted-foreground))]" : "")}>
        <span className="sr-only">{word}: </span>{title}
      </span>
      <span className="max-w-[50%] text-right text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">{reason}</span>
    </li>
  );
}

function FormBlock({ form }: { form: FormPreview }) {
  return (
    <div className="border-t border-[hsl(var(--e-border))] pt-3 first:border-t-0 first:pt-0">
      <p className="text-[0.8125rem]">
        <span className="font-[600]">{form.jobTypeLabel}</span> uses <span className="font-[600]">{form.formName}</span>{" "}
        <EBadge tone={form.appliesTo === "property" ? "gold" : "neutral"} soft>{form.appliesTo === "property" ? "This property only" : "All properties"}</EBadge>
      </p>
      {form.sections.length > 0 ? (
        <ul className="mt-1">{form.sections.map((section, index) => <SectionLine key={`${section.title}-${index}`} {...section} />)}</ul>
      ) : null}
      <p className="mt-1 text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
        {form.sections.length === 0 ? "No section depends on the property. " : ""}
        {form.alwaysShown} other section{form.alwaysShown === 1 ? "" : "s"} every clean has.
      </p>
    </div>
  );
}

export function FormsPreviewCard({ remote, onOpen, only }: { remote: AmenitiesRemote; onOpen: (tab: PropertyTab) => void; only?: string }) {
  const data = remote.data;
  const forms = (data?.forms ?? []).filter((form) => !only || form.jobType === only);
  return (
    <ECard className="flex min-w-0 flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[0.9375rem] font-[600]">What cleaners see here</h3>
        <EButton size="sm" variant="ghost" onClick={() => onOpen("here")}>What's here</EButton>
      </div>
      {!data ? (
        remote.error ? (
          <p role="alert" className="text-[0.8125rem] text-[hsl(var(--e-danger))]">{remote.error}</p>
        ) : (
          <p role="status" className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">Loading the forms…</p>
        )
      ) : forms.length === 0 ? (
        <p className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">No published form applies to this property yet.</p>
      ) : (
        forms.map((form) => <FormBlock key={form.jobType} form={form} />)
      )}
      <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">Sections with a show or hide rule. Bedroom and bathroom sections repeat for each room.</p>
    </ECard>
  );
}

type SetupLine = { key: string; ok: boolean | null; text: string; tab: PropertyTab; action: string };

export function SetupCard({ property, remote, onOpen }: { property: PropertyRecord; remote: AmenitiesRemote; onOpen: (tab: PropertyTab) => void }) {
  const { unanswered, waiting } = amenityAttention(remote.data);
  const guideSteps = Array.isArray(property.accessGuide) ? property.accessGuide.length : 0;
  const sync = property.integration;
  const lines: SetupLine[] = [
    unanswered === null
      ? { key: "here", ok: null, text: remote.error ? "What's here could not be loaded" : "Checking What's here…", tab: "here", action: "What's here" }
      : { key: "here", ok: unanswered === 0, text: unanswered === 0 ? "Every line in What's here answered" : `${unanswered} line${unanswered === 1 ? "" : "s"} in What's here not answered`, tab: "here", action: "What's here" },
    ...(waiting ? [{ key: "suggestions", ok: false, text: `${waiting} cleaner suggestion${waiting === 1 ? "" : "s"} waiting`, tab: "here" as PropertyTab, action: "Decide" }] : []),
    ...(remote.data?.checklistStatus === "STALE"
      ? [{ key: "checklist", ok: false, text: "Property checklist made with older answers: review it", tab: "forms" as PropertyTab, action: "Forms and checklist" }]
      : []),
    { key: "access", ok: guideSteps > 0, text: guideSteps > 0 ? `Access guide: ${guideSteps} step${guideSteps === 1 ? "" : "s"}` : "No access guide steps yet", tab: "access", action: "Access guide" },
    sync?.icalUrl
      ? { key: "ical", ok: !sync.syncError, text: sync.syncError ? "Calendar sync has an error" : "Calendar sync set up", tab: "ical", action: "Calendar sync" }
      : { key: "ical", ok: false, text: "No calendar sync", tab: "ical", action: "Calendar sync" },
  ];
  const left = lines.filter((line) => line.ok === false).length;
  return (
    <ECard className="flex min-w-0 flex-col gap-2 p-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[0.9375rem] font-[600]">Setup</h3>
        {left > 0 ? <EBadge tone="warning" soft>{left} to finish</EBadge> : <EBadge tone="success" soft>Done</EBadge>}
      </div>
      <ul>
        {lines.map((line) => (
          <li key={line.key} className="flex items-center gap-2 border-t border-[hsl(var(--e-border))] py-1.5 text-[0.8125rem] first:border-t-0">
            {line.ok === null ? (
              <CircleDashed aria-hidden className="h-4 w-4 flex-none text-[hsl(var(--e-muted-foreground))]" />
            ) : line.ok ? (
              <Check aria-hidden className="h-4 w-4 flex-none text-[hsl(var(--e-success))]" />
            ) : (
              <AlertTriangle aria-hidden className="h-4 w-4 flex-none text-[hsl(var(--e-warning))]" />
            )}
            <span className="min-w-0 flex-1 break-words">{line.text}</span>
            <EButton size="sm" variant="ghost" onClick={() => onOpen(line.tab)}>{line.action}</EButton>
          </li>
        ))}
      </ul>
    </ECard>
  );
}

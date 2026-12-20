"use client";

/**
 * The property page (`/v2/admin/properties/[id]`), 2026-12-16 redesign:
 * header and key facts, then a section list grouped under seven headings
 * (The property, Cleaning setup, Jobs and bookings, Stock and laundry, Care
 * and devices, Money and client, Files) beside the open section. On a phone
 * the list is its own screen and a section opens with "All sections".
 *
 * The property › What's here holds every amenity the forms read, each Yes, No
 * or Not answered, plus cleaners' suggestions (GET/PUT .../amenities). Every
 * other section is an existing component or endpoint, moved:
 *   GET/PATCH/DELETE /api/admin/properties/:id, /integration (+ /undo),
 *   /pending-tasks, /stats, /overview (Coming up and summaries),
 *   POST /api/admin/inventory/property/:id/set-levels.
 * Old `?tab=` links keep working (profile → Overview, inventory → Stock,
 * checklist → Forms and checklist, jobs → History, care → Property memory).
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { toast } from "@/hooks/use-toast";
import { useRestorableState } from "@/hooks/use-restorable-state";
import { cn } from "@/lib/utils";
import { EButton, EEmptyState } from "@/components/v2/ui/primitives";
import { PropertyCareWorkspace } from "@/components/property-care/workspace";
import { PROPERTY_TAB_LABEL, propertySectionGroup, resolvePropertyTab, type PropertyTab } from "@/lib/properties/detail-tabs";
import { NfcTagsCard } from "./nfc-tags-card";
import { PropertyDevicesPanel } from "./property-devices-panel";
import { PropertyRemindersPanel } from "./property-reminders-panel";
import { PropertyDeepCleanPlanning } from "./property-deep-clean-planning";
import { PropertyCadenceLedger } from "./property-cadence-ledger";
import { PropertyJobsHistory } from "./property-jobs-history";
import { PropertyStatsStrip } from "./property-stats-strip";
import { RecurringRulesList } from "@/components/v2/admin/jobs/recurring-rules-list";
import { PropertyBillingRates } from "./property-billing-rates";
import { PropertyChecklistProfile, PropertyFormOverrides } from "./property-checklist-profile";
import { PropertyChecklistCard } from "./property-checklist-card";
import { OlderChecklistSetup } from "./older-checklist-setup";
import { PropertyAccessGuideEditor } from "./property-access-guide-editor";
import { PropertyHeader, PropertyKeyFacts, PropertyPhoneActions } from "./detail/property-header";
import { AllSectionsButton, PropertySectionNav, type SectionBadge } from "./detail/property-section-nav";
import { StockTab } from "./detail/stock-tab";
import { NextJobChecklist, usePendingTasks } from "./detail/next-job-checklist";
import { usePropertyRecord } from "./detail/use-property-record";
import { usePropertyOverview, usePropertyStats } from "./detail/use-property-summaries";
import { amenityAttention, useAmenities } from "./detail/use-amenities";
import { WhatsHere } from "./detail/whats-here";
import { FormsPreviewCard, SetupCard } from "./detail/amenity-summaries";
import { SofaBedCard } from "./detail/sofa-bed-card";
import { ComingUpCard } from "./detail/coming-up-card";
import { CleaningStandardCard, DetailsCard, RoomsCard } from "./detail/profile-cards";
import { ServiceSettingsCard } from "./detail/service-settings-card";
import { NotesCard, SetupGuideCard } from "./detail/guide-notes-cards";
import { DocumentsCard } from "./detail/documents-card";
import { AccessCard, LaundryCard } from "./detail/access-laundry-cards";
import { PropertyLinenCard } from "./property-linen-card";
import { IcalCard } from "./detail/ical-card";
import { ClientCard, RatesCard, StockCard } from "./detail/summary-cards";

/** Every issue at this property from every source: the All issues register, pre-filtered. */
function PropertyIssueHistoryLink({ href }: { href: string }) {
  return (
    <section aria-labelledby="property-issue-history" className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] px-4 py-3">
      <div className="min-w-0">
        <h2 id="property-issue-history" className="text-[0.875rem] font-[600]">Issue history</h2>
        <p className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">QA issues, complaints, damage, maintenance and stock at this property, the last 12 months.</p>
      </div>
      <EButton asChild size="sm" variant="outline"><Link href={href}>Open issue history</Link></EButton>
    </section>
  );
}

export function PropertyDetail({
  propertyId,
  timeZone = "Australia/Sydney",
  initialTab,
  issueHistoryHref = null,
}: {
  propertyId: string;
  timeZone?: string;
  initialTab?: string;
  /** "Issue history" (pilot "All issues register"): the register for this property, or null when off. */
  issueHistoryHref?: string | null;
}) {
  const { state, reload, save } = usePropertyRecord(propertyId);
  const overview = usePropertyOverview(propertyId);
  const stats = usePropertyStats(propertyId);
  const pending = usePendingTasks(propertyId);
  const amenityRemote = useAmenities(propertyId);
  const [remembered, setRemembered] = useRestorableState<string>("property-detail:tab", "overview");
  // Phones show the section list first unless a section was asked for by link.
  const [phoneList, setPhoneList] = useState(!initialTab);
  const [syncing, setSyncing] = useState(false);
  const tab = resolvePropertyTab(remembered);

  // An explicit ?tab= (a deep link, e.g. Inventory → By property) wins over the remembered section.
  useEffect(() => {
    const requested = initialTab ?? new URLSearchParams(window.location.search).get("tab");
    if (requested) {
      setRemembered(resolvePropertyTab(requested));
      setPhoneList(false);
    }
  }, [propertyId, initialTab, setRemembered]);

  function selectTab(next: PropertyTab) {
    setRemembered(next);
    setPhoneList(false);
    const url = new URL(window.location.href);
    url.searchParams.set("tab", next);
    window.history.replaceState(window.history.state, "", url.toString());
    if (window.matchMedia("(max-width: 1023px)").matches) window.scrollTo({ top: 0 });
  }

  async function syncNow() {
    setSyncing(true);
    try {
      const response = await fetch(`/api/admin/properties/${propertyId}/integration`, { method: "POST" });
      const body = (await response.json().catch(() => ({}))) as { error?: string; summary?: { reservationsCreated?: number; jobsCreated?: number; jobsUpdated?: number } };
      if (!response.ok) {
        toast({ title: "Sync failed", description: body.error ?? "Could not trigger sync.", variant: "destructive" });
        return;
      }
      const summary = body.summary ?? {};
      toast({ title: "Sync completed", description: `${summary.reservationsCreated ?? 0} reservations, ${summary.jobsCreated ?? 0} jobs created, ${summary.jobsUpdated ?? 0} updated.` });
    } finally {
      setSyncing(false);
      reload();
      overview.reload();
    }
  }

  if (state.status === "loading") {
    return <div role="status" className="flex items-center justify-center py-24 text-[0.875rem] text-[hsl(var(--e-muted-foreground))]">Loading property…</div>;
  }
  if (state.status === "missing" || state.status === "failed") {
    return (
      <div className="space-y-6">
        <h1 className="sr-only">Property</h1>
        <EEmptyState
          eyebrow={state.status === "missing" ? "Not found" : "Could not load"}
          title="Property unavailable"
          description={state.status === "missing" ? "This property could not be loaded. It may have been removed." : state.message}
          action={
            <div className="flex gap-2">
              {state.status === "failed" ? <EButton variant="outline" onClick={reload}>Try again</EButton> : null}
              <EButton asChild variant="outline"><Link href="/v2/admin/properties">Back to properties</Link></EButton>
            </div>
          }
        />
      </div>
    );
  }

  const property = state.property;
  // A What's here save also changes the property record (balcony, plants in the header).
  const amenities = { ...amenityRemote, replace: (next: Parameters<typeof amenityRemote.replace>[0]) => { amenityRemote.replace(next); reload(); } };
  const attention = amenityAttention(amenities.data);
  const hereCount = attention.unanswered === null || attention.waiting === null ? null : attention.unanswered + attention.waiting;
  const plain = (count: number | undefined | null): SectionBadge | undefined => (typeof count === "number" ? { count, tone: "plain" } : undefined);
  const badges: Partial<Record<PropertyTab, SectionBadge>> = {
    here: hereCount === null ? undefined : { count: hereCount, tone: "attention" },
    forms: pending.tasks.length > 0 ? { count: pending.tasks.length, tone: "plain" } : undefined,
    access: plain(Array.isArray(property.accessGuide) ? property.accessGuide.length : undefined),
    stock: plain(property.propertyStock.length),
    history: plain(property._count?.jobs),
    billing: plain(overview.data?.rates.length),
  };
  const changed = () => {
    reload();
    overview.reload();
  };
  const nextJobDayKey = overview.data?.comingUp.find((row) => row.job)?.dayKey ?? null;
  const groupLabel = propertySectionGroup(tab);

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <PropertyHeader property={property} syncing={syncing} onSync={syncNow} />
      <PropertyKeyFacts property={property} overview={overview} stats={stats} />

      <div className="flex min-w-0 flex-col gap-4 lg:flex-row lg:items-start">
        <PropertySectionNav
          active={tab}
          badges={badges}
          onSelect={selectTab}
          className={cn("lg:sticky lg:top-20 lg:w-[232px] lg:flex-none", phoneList ? "" : "max-lg:hidden")}
        />

        <section aria-label={PROPERTY_TAB_LABEL[tab]} className={cn("flex min-w-0 flex-1 flex-col gap-3", phoneList ? "max-lg:hidden" : "")}>
          <AllSectionsButton onClick={() => setPhoneList(true)} />
          {groupLabel ? <p className="text-[0.6875rem] font-[600] uppercase tracking-[0.08em] text-[hsl(var(--e-muted-foreground))]">{groupLabel}</p> : null}

          {tab === "overview" ? (
            <>
              <ComingUpCard overview={overview} onShowJobs={() => selectTab("history")} />
              <div className="grid gap-3 xl:grid-cols-2">
                <SetupCard property={property} remote={amenities} onOpen={selectTab} />
                <NextJobChecklist propertyId={propertyId} pending={pending} nextJobDayKey={nextJobDayKey} compact />
              </div>
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                <ClientCard overview={overview} clientId={property.client?.id ?? null} clientName={property.client?.name ?? null} />
                <StockCard overview={overview} onOpenStock={() => selectTab("stock")} />
                <RatesCard overview={overview} onOpenRates={() => selectTab("billing")} />
              </div>
              <PropertyStatsStrip propertyId={propertyId} />
            </>
          ) : null}

          {tab === "details" ? <DetailsCard property={property} save={save} /> : null}
          {tab === "rooms" ? (
            <>
              <RoomsCard property={property} save={async (patch) => { const result = await save(patch); if (result.ok) amenities.reload(); return result; }} />
              <SofaBedCard key={propertyId} propertyId={propertyId} remote={amenities} sofaBedCount={property.sofaBedCount} />
            </>
          ) : null}
          {tab === "here" ? (
            <WhatsHere key={propertyId} propertyId={propertyId} remote={amenities} sofaBedCount={property.sofaBedCount} timeZone={timeZone} onOpen={selectTab} />
          ) : null}
          {tab === "access" ? (
            <>
              <AccessCard property={property} overview={overview.data} save={save} onOpenGuide={() => document.getElementById("property-access-guide")?.scrollIntoView({ behavior: "smooth" })} />
              <div id="property-access-guide" className="min-w-0"><PropertyAccessGuideEditor propertyId={propertyId} /></div>
              <NfcTagsCard propertyId={propertyId} />
            </>
          ) : null}

          {tab === "services" ? <ServiceSettingsCard property={property} save={save} /> : null}
          {tab === "forms" ? (
            <>
              <FormsPreviewCard remote={amenities} onOpen={selectTab} />
              <PropertyChecklistCard key={propertyId} propertyId={propertyId} />
              <OlderChecklistSetup key={`older-${propertyId}`}>
                <PropertyChecklistProfile propertyId={propertyId} onOpenWhatsHere={() => selectTab("here")} onSaved={amenities.reload} />
                <PropertyFormOverrides propertyId={propertyId} />
              </OlderChecklistSetup>
              <NextJobChecklist propertyId={propertyId} pending={pending} nextJobDayKey={nextJobDayKey} />
            </>
          ) : null}
          {tab === "standard" ? <CleaningStandardCard property={property} save={save} /> : null}
          {tab === "reminders" ? <PropertyRemindersPanel key={propertyId} propertyId={propertyId} timeZone={timeZone} /> : null}
          {tab === "setup" ? <SetupGuideCard property={property} save={save} /> : null}

          {tab === "coming" ? <ComingUpCard overview={overview} onShowJobs={() => selectTab("history")} /> : null}
          {tab === "ical" ? <IcalCard property={property} timeZone={timeZone} syncing={syncing} onSync={syncNow} onChanged={changed} /> : null}
          {tab === "recurring" ? <RecurringRulesList propertyId={propertyId} showCreateLink /> : null}
          {tab === "history" ? (
            <>
              <PropertyCadenceLedger propertyId={propertyId} />
              <PropertyJobsHistory propertyId={propertyId} />
              {issueHistoryHref ? <PropertyIssueHistoryLink href={issueHistoryHref} /> : null}
            </>
          ) : null}

          {tab === "stock" ? <StockTab property={property} onSaved={changed} /> : null}
          {tab === "laundry" ? (
            <>
              <LaundryCard property={property} overview={overview.data} save={async (patch) => { const result = await save(patch); if (result.ok) overview.reload(); return result; }} />
              <PropertyLinenCard key={propertyId} propertyId={propertyId} timeZone={timeZone} />
            </>
          ) : null}

          {tab === "memory" ? <PropertyCareWorkspace propertyId={propertyId} timeZone={timeZone} panel /> : null}
          {tab === "devices" ? <PropertyDevicesPanel key={propertyId} propertyId={propertyId} timeZone={timeZone} /> : null}
          {tab === "deep" ? <PropertyDeepCleanPlanning propertyId={propertyId} /> : null}

          {tab === "billing" ? <PropertyBillingRates propertyId={propertyId} /> : null}
          {tab === "client" ? <ClientCard overview={overview} clientId={property.client?.id ?? null} clientName={property.client?.name ?? null} /> : null}

          {tab === "docs" ? (
            <>
              <DocumentsCard property={property} overview={overview.data} save={save} onSaved={overview.reload} />
              <NotesCard property={property} save={save} />
            </>
          ) : null}
        </section>
      </div>
      <PropertyPhoneActions property={property} syncing={syncing} onSync={syncNow} />
    </div>
  );
}

"use client";

/**
 * The Quality hub (/v2/admin/quality): one period control and one filter row
 * shared by every tab, six stat cards, and the Review queue, Issues,
 * Cleaners, Inspectors, Categories and Coaching tabs. Everything lives in the
 * URL. QA inspectors get the Issues tab only, read-only.
 */
import * as React from "react";
import { Download } from "lucide-react";
import { EButton, EPageHeader } from "@/components/v2/ui/primitives";
import { sharedFiltersOnly } from "@/lib/quality/filters";
import { QUALITY_TAB_LABEL, type IssueListFilters, type QualityTab } from "@/lib/quality/types";
import { IssuePanel } from "../issues/issue-panel";
import type { HubContext, QualityIssueRow } from "./hub-types";
import { isOptions, isSummary } from "./hub-types";
import { hubApiQuery, useHubState } from "./use-hub-state";
import { useQualityRead } from "./use-quality-read";
import { PeriodControl } from "./period-control";
import { QualityStatCards } from "./stat-cards";
import { QualityTabs } from "./hub-tabs";
import { SharedFilters } from "./shared-filters";
import { CleanersTab } from "./cleaners-tab";
import { IssueStatusFilters, IssuesTab, issueStatusActiveFilters } from "./issues-tab";
import { useIsPhone } from "@/components/v2/ui/use-phone";
import { emptyIssueDraft, type IssueActionKey, type IssueDraft } from "../issues/issue-action-forms";
import { InspectorsTab } from "./inspectors-tab";
import { CategoriesTab } from "./categories-tab";
import { ReviewTab } from "./review-tab";
import { CoachingTab } from "./coaching-tab";
import type { OpenIssueRequest } from "./cleaner-expanded";
import { LaundryTeamSection } from "./laundry-team-section";
import { RegisterTab, type RegisterSharedFilters } from "./register-tab";
import { NeedsReviewTab } from "./needs-review-tab";

const MANAGER_TABS: readonly QualityTab[] = ["review", "needs-review", "issues", "register", "cleaners", "inspectors", "categories", "coaching"];
const INSPECTOR_TABS: readonly QualityTab[] = ["issues"];
/** A manager whose packs refuse the coaching endpoints never gets a blank tab. */
const MANAGER_TABS_WITHOUT_COACHING: readonly QualityTab[] = MANAGER_TABS.filter((tab) => tab !== "coaching");

type OpenDetail = { issue: QualityIssueRow; action: IssueActionKey | null };

/** "All issues" sits after Issues and "Needs review" after Review queue, each only where its pilot is on. */
function withPilotTabs(tabs: readonly QualityTab[], visible: { register: boolean; needsReview: boolean }): readonly QualityTab[] {
  return tabs.filter((tab) => (tab === "register" ? visible.register : tab === "needs-review" ? visible.needsReview : true));
}

export function QualityHub({ context }: { context: HubContext }) {
  const coaching = context.coaching ?? { visible: true, canManage: context.canManage, fullPageLink: true };
  const registerVisible = !context.inspectorView && context.register?.visible === true;
  const needsReviewVisible = !context.inspectorView && context.needsReview?.visible === true;
  const tabs = React.useMemo(
    () => withPilotTabs(context.inspectorView ? INSPECTOR_TABS : coaching.visible ? MANAGER_TABS : MANAGER_TABS_WITHOUT_COACHING, { register: registerVisible, needsReview: needsReviewVisible }),
    [context.inspectorView, coaching.visible, registerVisible, needsReviewVisible],
  );
  const defaultTab: QualityTab = context.inspectorView ? "issues" : "cleaners";
  const { state, update, hrefForTab } = useHubState(tabs, defaultTab);
  const [refreshToken, setRefreshToken] = React.useState(0);
  const [detail, setDetail] = React.useState<OpenDetail | null>(null);
  // Unsent text in the issue's forms. Closing the panel keeps it; opening a
  // different issue (or a save that succeeds) starts a fresh draft.
  const [draft, setDraft] = React.useState<IssueDraft | null>(null);

  const sharedQuery = hubApiQuery({ period: state.period, filters: sharedFiltersOnly(state.filters) }).toString();
  const issueQuery = hubApiQuery({ period: state.period, filters: state.filters }).toString();
  const queueQuery = new URLSearchParams(
    Object.entries({ propertyId: state.filters.propertyId, q: state.filters.q.trim() }).filter(([, value]) => value),
  ).toString();

  const summary = useQualityRead(context.inspectorView ? null : `/api/admin/quality/summary?${sharedQuery}`, isSummary, "Figures could not be loaded.");
  const options = useQualityRead("/api/admin/quality/options", isOptions, "Filter options could not be loaded.");
  const labels = React.useMemo(() => new Map((options.data?.categories ?? []).map((option) => [option.id, option.label])), [options.data]);
  const labelFor = React.useCallback((key: string) => labels.get(key) ?? key, [labels]);

  const reloadSummary = summary.reload;
  const onChanged = React.useCallback(() => {
    setRefreshToken((value) => value + 1);
    reloadSummary();
  }, [reloadSummary]);

  // A different scope closes an open issue so it cannot act on stale context.
  React.useEffect(() => setDetail(null), [issueQuery, state.tab]);

  const onFilters = React.useCallback((patch: Partial<IssueListFilters>) => update({ filters: patch }), [update]);
  const onSort = React.useCallback((sort: string, dir: "asc" | "desc") => update({ sort, dir }), [update]);
  const onPage = React.useCallback((page: number) => update({ page }), [update]);
  const showIssue = React.useCallback((issue: QualityIssueRow, action: IssueActionKey | null) => {
    setDraft((current) => (current && current.issueId === issue.id ? current : emptyIssueDraft(issue)));
    setDetail({ issue, action });
  }, []);
  const openIssue = React.useCallback((issue: QualityIssueRow) => showIssue(issue, null), [showIssue]);
  const openIssueRequest = React.useCallback((request: OpenIssueRequest) => showIssue(request.issue, request.action), [showIssue]);
  const openIssueAction = React.useCallback((issue: QualityIssueRow, action: IssueActionKey) => showIssue(issue, action), [showIssue]);
  const phone = useIsPhone();
  // Phones: the Issues tab's status filters join the shared filter sheet.
  const phoneIssueFilters = phone && state.tab === "issues";

  const counts: Partial<Record<QualityTab, number>> = summary.data
    ? { review: summary.data.tabs.reviewQueue, issues: summary.data.tabs.issues, coaching: summary.data.tabs.coaching }
    : {};
  const exportParams = new URLSearchParams(issueQuery);
  const onRegister = state.tab === "register";
  // The register and Needs review carry their own filters and figures.
  const ownFilters = onRegister || state.tab === "needs-review";
  const onRegisterShared = React.useCallback((patch: Partial<RegisterSharedFilters>) => update({ filters: patch }), [update]);

  return (
    <div className="space-y-4">
      <EPageHeader
        title="Quality"
        description="Review queue, issues, cleaner accountability and inspector performance in one place"
        actions={
          <>
            <PeriodControl period={state.period} onChange={(period) => update({ period })} />
            {ownFilters ? null : (
            <EButton asChild size="sm" variant="outline">
              <a href={`/api/admin/quality/issues/export?${exportParams.toString()}`} download title="Download the issues for this period and these filters as CSV">
                <Download aria-hidden className="h-3.5 w-3.5" /> Export
              </a>
            </EButton>
            )}
          </>
        }
      />

      {context.inspectorView || ownFilters ? null : <QualityStatCards summary={summary.data} loading={summary.loading} error={summary.error} />}

      <QualityTabs tabs={tabs} active={state.tab} counts={counts} hrefFor={(tab) => hrefForTab(tab)} />

      {ownFilters ? null : (
      <SharedFilters
        filters={state.filters}
        options={options.data}
        optionsError={options.error}
        searchLabel="Search cleaner, property or job"
        onChange={onFilters}
        phoneExtra={phoneIssueFilters ? <IssueStatusFilters filters={state.filters} onFilters={onFilters} /> : undefined}
        phoneExtraActive={phoneIssueFilters ? issueStatusActiveFilters(state.filters, onFilters) : undefined}
      />
      )}

      <div className="lg:flex lg:items-start lg:gap-5">
        <div className="min-w-0 lg:flex-1">
          <h2 className="sr-only">{QUALITY_TAB_LABEL[state.tab]}</h2>
          {state.tab === "cleaners" ? (
            <CleanersTab
              apiQuery={sharedQuery}
              sort={state.sort}
              dir={state.dir}
              context={context}
              labelFor={labelFor}
              refreshToken={refreshToken}
              hrefForTab={hrefForTab}
              onSort={onSort}
              onOpenIssue={openIssueRequest}
              onChanged={onChanged}
            />
          ) : null}
          {state.tab === "needs-review" && needsReviewVisible ? (
            <NeedsReviewTab
              period={state.period}
              shared={{ q: state.filters.q, propertyId: state.filters.propertyId, cleanerId: state.filters.cleanerId }}
              page={state.page}
              timeZone={context.timeZone}
              refreshToken={refreshToken}
              onPage={onPage}
              onChanged={onChanged}
            />
          ) : null}
          {state.tab === "issues" ? (
            <IssuesTab
              apiQuery={issueQuery}
              filters={state.filters}
              sort={state.sort}
              dir={state.dir}
              page={state.page}
              context={context}
              labelFor={labelFor}
              refreshToken={refreshToken}
              onFilters={onFilters}
              onSort={onSort}
              onPage={onPage}
              onOpenIssue={openIssue}
              onOpenIssueAction={openIssueAction}
              onChanged={onChanged}
              activeIssueId={detail?.issue.id ?? null}
            />
          ) : null}
          {onRegister && registerVisible ? (
            <RegisterTab
              period={state.period}
              shared={{ q: state.filters.q, propertyId: state.filters.propertyId, cleanerId: state.filters.cleanerId, category: state.filters.category }}
              sort={state.sort}
              dir={state.dir}
              page={state.page}
              timeZone={context.timeZone}
              canLog={context.register?.canLog === true}
              onShared={onRegisterShared}
              onSort={onSort}
              onPage={onPage}
            />
          ) : null}
          {state.tab === "inspectors" ? (
            <InspectorsTab apiQuery={sharedQuery} sort={state.sort} dir={state.dir} refreshToken={refreshToken} hrefForTab={hrefForTab} onSort={onSort} />
          ) : null}
          {state.tab === "categories" ? (
            <CategoriesTab apiQuery={sharedQuery} sort={state.sort} dir={state.dir} refreshToken={refreshToken} hrefForTab={hrefForTab} onSort={onSort} />
          ) : null}
          {state.tab === "review" ? (
            <ReviewTab
              filterQuery={queueQuery}
              sort={state.sort}
              dir={state.dir}
              page={state.page}
              quickScoreTotal={summary.data?.tabs.quickScore ?? null}
              timeZone={context.timeZone}
              refreshToken={refreshToken}
              onSort={onSort}
              onPage={onPage}
              onChanged={onChanged}
            />
          ) : null}
          {state.tab === "coaching" && coaching.visible ? <CoachingTab canManage={coaching.canManage} fullPageLink={coaching.fullPageLink} /> : null}
        </div>
        {detail && draft && draft.issueId === detail.issue.id ? (
          <IssuePanel
            key={`${detail.issue.id}:${detail.action ?? "view"}`}
            issue={detail.issue}
            categoryLabel={labelFor(detail.issue.category)}
            canManage={context.canManage}
            initialAction={detail.action}
            falseConfirmationDeduction={context.falseConfirmationDeduction}
            timeZone={context.timeZone}
            draft={draft}
            onDraft={setDraft}
            onClose={() => setDetail(null)}
            onChanged={() => {
              setDetail(null);
              setDraft(null);
              onChanged();
            }}
          />
        ) : null}
      </div>

      {/* Restored for quality-pack viewers (parity audit 2026-11-12): the same
          figures as Laundry statistics, read through the quality pack. */}
      {context.inspectorView ? null : <LaundryTeamSection laundryStatsLink={context.laundryStatsLink ?? true} />}
    </div>
  );
}

"use client";

/**
 * "Needs review" tab of the Quality hub (pilot "Review flags and Needs review
 * list", 2026-11-28): cleaners' submissions with a flag, plus a stable random
 * sample of unflagged ones. Each row says why it is listed and what could not
 * be checked (unknown is never shown as fine). The office marks a row
 * reviewed, or raises a QA issue for one of the job's cleaners.
 *
 * The period is the hub's; status, kind and search are in the URL
 * (`reviewStatus`, `reviewKind`, `q`). Reads are cancelled when the filter
 * changes and a late answer never fills a different filter (useQualityRead).
 * The raise dialog keeps its draft while closed and starts again for another
 * submission; fields freeze while saving and a failed save keeps the text and
 * its request key, so trying again is the same request.
 */
import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Search } from "lucide-react";
import { EAlert, EButton, ECard } from "@/components/v2/ui/primitives";
import { EDataTable, type EDataColumn } from "@/components/v2/ui/data-table";
import { EPagination } from "@/components/v2/ui/pagination";
import { EFilterPopover } from "@/components/v2/ui/filter-popover";
import { EPill } from "@/components/v2/ui/pill";
import { EActionDialog } from "@/components/v2/ui/action-dialog";
import { EField, EInput, ESelect, ETextarea } from "@/components/v2/admin/estate-kit";
import { periodQuery, type QualityPeriod } from "@/lib/quality/period";
import { severityLabel } from "@/lib/quality/severity";
import {
  formatMinutes,
  REVIEW_KINDS,
  REVIEW_KIND_LABEL,
  REVIEW_STATUSES,
  REVIEW_STATUS_LABEL,
  parseReviewFilters,
  type ReviewKindFilter,
  type ReviewResponse,
  type ReviewRow,
  type ReviewStatusFilter,
} from "@/lib/quality/review/model";
import { newRequestKey, officeRequest } from "@/components/v2/admin/office-actions/office-outcomes";
import { formatIssueMoment } from "../issues/issue-format";
import { hasArray, isRecord, useQualityRead } from "./use-quality-read";

type OwnFilters = { reviewStatus: ReviewStatusFilter; reviewKind: ReviewKindFilter | "" };
type SharedFilters = { q: string; propertyId: string; cleanerId: string };

type RaiseDraft = {
  submissionId: string;
  cleanerId: string;
  category: string;
  severity: Severity | "";
  description: string;
  requestKey: string;
};

type Busy = { submissionId: string; action: "reviewed" | "raise" } | null;
type RowMessage = { submissionId: string; tone: "danger" | "success"; text: string } | null;

const SEVERITIES = ["MINOR", "MAJOR", "CRITICAL"] as const;
type Severity = (typeof SEVERITIES)[number];
const MUTED = "text-[0.75rem] text-[hsl(var(--e-muted-foreground))]";

const isReview = (body: unknown): body is ReviewResponse =>
  hasArray(body, "rows") && isRecord(body) && typeof body.total === "number" && isRecord(body.counts) && isRecord(body.thresholds);

function readOwn(params: URLSearchParams): OwnFilters {
  const parsed = parseReviewFilters(params, false);
  return { reviewStatus: parsed.status, reviewKind: parsed.kind };
}

function freshRaise(row: ReviewRow): RaiseDraft {
  return {
    submissionId: row.submissionId,
    cleanerId: row.cleaners.length === 1 ? row.cleaners[0].id : "",
    category: "",
    severity: "",
    description: row.flags.map((flag) => `${flag.label}: ${flag.detail}`).join("\n").slice(0, 3900),
    requestKey: newRequestKey("needs-review-raise"),
  };
}

function Choice<T extends string>({ label, value, options, anyLabel, onChange }: { label: string; value: T | ""; options: Array<{ id: T; label: string }>; anyLabel?: string; onChange: (value: T | "") => void }) {
  const current = options.find((option) => option.id === value);
  return (
    <EFilterPopover label={label} value={value ? current?.label ?? value : null}>
      <label className="block space-y-1 text-[0.75rem] font-[600] text-[hsl(var(--e-text-secondary))]">
        {label}
        <ESelect value={value} onChange={(event) => onChange(event.target.value as T | "")}>
          {anyLabel ? <option value="">{anyLabel}</option> : null}
          {options.map((option) => (
            <option key={option.id} value={option.id}>{option.label}</option>
          ))}
        </ESelect>
      </label>
    </EFilterPopover>
  );
}

function SearchBox({ value, onSearch }: { value: string; onSearch: (q: string) => void }) {
  const [text, setText] = React.useState(value);
  React.useEffect(() => setText(value), [value]);
  return (
    <form role="search" className="flex min-w-0 items-center gap-1" onSubmit={(event) => { event.preventDefault(); onSearch(text.trim()); }}>
      <label className="sr-only" htmlFor="needs-review-search">Search submissions</label>
      <EInput id="needs-review-search" value={text} maxLength={100} placeholder="Search job, property or cleaner" className="h-9 w-56 max-w-full" onChange={(event) => setText(event.target.value)} />
      <EButton type="submit" size="sm" variant="outline" aria-label="Search">
        <Search aria-hidden className="h-3.5 w-3.5" />
      </EButton>
    </form>
  );
}

function whyCell(row: ReviewRow) {
  return (
    <div className="min-w-0 space-y-1">
      {row.flags.length === 0 && row.sampled ? <EPill tone="neutral">Random sample</EPill> : null}
      {row.flags.length > 0 ? (
        <ul className="space-y-1">
          {row.flags.map((flag, index) => (
            <li key={`${flag.kind}-${index}`} className="text-[0.8125rem]">
              <EPill tone="warn">{flag.label}</EPill> <span className="break-words">{flag.detail}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {row.unknowns.length > 0 ? (
        <ul className="space-y-0.5">
          {row.unknowns.map((item, index) => (
            <li key={`${item.kind}-${index}`} className={MUTED}>{`Unknown: ${item.detail}`}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function timeCell(row: ReviewRow) {
  const time = row.time;
  if (time.state === "unknown") {
    return <span className={MUTED}>{time.expectedMinutes === null ? "Expected time unknown" : "Time on site unknown"}</span>;
  }
  return (
    <div className="space-y-0.5 text-[0.8125rem]">
      <span className="block">{`${formatMinutes(time.onSiteMinutes)} of ${formatMinutes(time.expectedMinutes)}`}</span>
      <span className={MUTED}>{`${time.sharePercent}%${time.cleaners > 1 ? ` · ${time.cleaners} cleaners` : ""}`}</span>
    </div>
  );
}

function statusCell(row: ReviewRow, timeZone: string) {
  if (!row.review) return <EPill tone="warn">Not reviewed</EPill>;
  const when = `${formatIssueMoment(row.review.reviewedAt, timeZone)} · ${row.review.reviewedBy}`;
  return (
    <div className="space-y-0.5">
      <EPill tone="ok">{row.review.outcome === "QA_ISSUE_RAISED" ? "QA issue raised" : "Reviewed"}</EPill>
      <span className={`block ${MUTED}`}>{when}</span>
      {row.review.qaIssueHref ? <Link className="text-[0.75rem] underline" href={row.review.qaIssueHref}>Open the QA issue</Link> : null}
    </div>
  );
}

function RaiseDialog({
  row,
  draft,
  categories,
  sending,
  error,
  onDraft,
  onClose,
  onSubmit,
}: {
  row: ReviewRow;
  draft: RaiseDraft;
  categories: ReviewResponse["categories"];
  sending: boolean;
  error: string | null;
  onDraft: (patch: Partial<RaiseDraft>) => void;
  onClose: () => void;
  onSubmit: () => void;
}) {
  const formId = React.useId();
  const ready = Boolean(draft.cleanerId && draft.category && draft.severity && draft.description.trim().length >= 3);
  return (
    <EActionDialog
      open
      busy={sending}
      onClose={onClose}
      eyebrow={`${row.jobNumber} · ${row.propertyName}`}
      title="Raise QA issue"
      description="A normal QA issue on this job, followed up in Quality › Issues. It counts in the cleaner's quality figures; it makes no deduction and changes no score."
      footer={
        <>
          <EButton size="sm" variant="outline" disabled={sending} onClick={onClose}>Not now</EButton>
          <EButton type="submit" form={formId} size="sm" disabled={!ready || sending}>{sending ? "Raising…" : "Raise QA issue"}</EButton>
        </>
      }
    >
      <form id={formId} className="space-y-3" onSubmit={(event) => { event.preventDefault(); if (ready) onSubmit(); }}>
        <fieldset disabled={sending} className="space-y-3">
          <EField label="Cleaner">
            <ESelect value={draft.cleanerId} onChange={(event) => onDraft({ cleanerId: event.target.value })}>
              <option value="">Choose…</option>
              {row.cleaners.map((cleaner) => <option key={cleaner.id} value={cleaner.id}>{cleaner.name}</option>)}
            </ESelect>
          </EField>
          <EField label="Category">
            <ESelect value={draft.category} onChange={(event) => onDraft({ category: event.target.value })}>
              <option value="">Choose…</option>
              {categories.map((category) => <option key={category.key} value={category.key}>{category.label}</option>)}
            </ESelect>
          </EField>
          <EField label="Severity">
            <ESelect value={draft.severity} onChange={(event) => onDraft({ severity: event.target.value as Severity | "" })}>
              <option value="">Choose…</option>
              {SEVERITIES.map((severity) => <option key={severity} value={severity}>{severityLabel(severity)}</option>)}
            </ESelect>
          </EField>
          <EField label="What needs fixing">
            <ETextarea rows={5} maxLength={4000} value={draft.description} onChange={(event) => onDraft({ description: event.target.value })} />
          </EField>
        </fieldset>
        {error ? <EAlert tone="danger">{error}</EAlert> : null}
      </form>
    </EActionDialog>
  );
}

export function NeedsReviewTab({
  period,
  shared,
  page,
  timeZone,
  refreshToken,
  onPage,
  onChanged,
}: {
  period: QualityPeriod;
  shared: SharedFilters;
  page: number;
  timeZone: string;
  refreshToken: number;
  onPage: (page: number) => void;
  onChanged: () => void;
}) {
  const searchParams = useSearchParams();
  const own = readOwn(new URLSearchParams(searchParams?.toString() ?? ""));
  const [q, setQ] = React.useState(shared.q);

  const params = new URLSearchParams(periodQuery(period));
  params.set("reviewStatus", own.reviewStatus);
  if (own.reviewKind) params.set("reviewKind", own.reviewKind);
  if (q) params.set("q", q);
  params.set("page", String(page));
  params.set("r", String(refreshToken));
  const read = useQualityRead(`/api/admin/quality/needs-review?${params.toString()}`, isReview, "The Needs review list could not be loaded.");
  const data = read.data;

  const setOwn = React.useCallback(
    (patch: Partial<OwnFilters & { q: string }>) => {
      const next = new URLSearchParams(window.location.search);
      for (const [key, value] of Object.entries(patch)) {
        if (value) next.set(key, value);
        else next.delete(key);
      }
      window.history.replaceState(window.history.state, "", `${window.location.pathname}?${next.toString()}`);
      if (patch.q !== undefined) setQ(patch.q);
      onPage(1);
    },
    [onPage],
  );

  const [busy, setBusy] = React.useState<Busy>(null);
  const [message, setMessage] = React.useState<RowMessage>(null);
  const [raise, setRaise] = React.useState<RaiseDraft | null>(null);
  const [raiseOpen, setRaiseOpen] = React.useState(false);
  const [raiseError, setRaiseError] = React.useState<string | null>(null);
  const reviewKeys = React.useRef(new Map<string, string>());

  // A different period or filter is a different scope: drop the drafts.
  const scopeKey = `${periodQuery(period).period}:${own.reviewStatus}:${own.reviewKind}:${q}`;
  React.useEffect(() => {
    setRaise(null);
    setRaiseOpen(false);
    setMessage(null);
  }, [scopeKey]);

  const markReviewed = async (row: ReviewRow) => {
    const requestKey = reviewKeys.current.get(row.submissionId) ?? newRequestKey("needs-review");
    reviewKeys.current.set(row.submissionId, requestKey);
    setBusy({ submissionId: row.submissionId, action: "reviewed" });
    setMessage(null);
    const result = await officeRequest<{ outcome: string }>("/api/admin/quality/needs-review", { body: { action: "reviewed", submissionId: row.submissionId, requestKey } });
    setBusy(null);
    if (!result.ok) {
      setMessage({ submissionId: row.submissionId, tone: "danger", text: result.message });
      if (result.status === 409) read.reload();
      return;
    }
    reviewKeys.current.delete(row.submissionId);
    setMessage({ submissionId: row.submissionId, tone: "success", text: "Marked reviewed." });
    onChanged();
  };

  const openRaise = (row: ReviewRow) => {
    setRaise((current) => (current && current.submissionId === row.submissionId ? current : freshRaise(row)));
    setRaiseError(null);
    setRaiseOpen(true);
  };

  const sendRaise = async (row: ReviewRow, draft: RaiseDraft) => {
    setBusy({ submissionId: row.submissionId, action: "raise" });
    setRaiseError(null);
    const result = await officeRequest<{ qaIssueHref: string | null }>("/api/admin/quality/needs-review", {
      body: { action: "raise", submissionId: row.submissionId, requestKey: draft.requestKey, cleanerId: draft.cleanerId, category: draft.category, severity: draft.severity, description: draft.description.trim() },
    });
    setBusy(null);
    if (!result.ok) {
      setRaiseError(result.message);
      return;
    }
    setRaiseOpen(false);
    setRaise(null);
    setMessage({ submissionId: row.submissionId, tone: "success", text: "QA issue raised." });
    onChanged();
  };

  const canDecide = data?.canDecide === true;
  const columns: Array<EDataColumn<ReviewRow>> = [
    {
      key: "job",
      header: "Job",
      phoneTitle: true,
      cell: (row) => (
        <div className="min-w-0 space-y-0.5">
          <Link className="font-[600] underline-offset-2 hover:underline" href={row.jobHref}>{`${row.jobNumber} · ${row.propertyName}`}</Link>
          <span className={`block ${MUTED}`}>{`Submitted ${formatIssueMoment(row.submittedAt, timeZone)}`}</span>
          <span className={`block ${MUTED}`}>{row.cleaners.map((cleaner) => cleaner.name).join(", ")}</span>
        </div>
      ),
    },
    { key: "why", header: "Why it is listed", cell: whyCell },
    { key: "time", header: "Time on site", cell: timeCell },
    { key: "status", header: "Status", cell: (row) => statusCell(row, timeZone) },
    {
      key: "actions",
      header: <span className="sr-only">Actions</span>,
      cell: (row) => {
        if (row.review || !canDecide) return null;
        const working = busy?.submissionId === row.submissionId;
        return (
          <div className="flex flex-wrap gap-2">
            <EButton size="sm" variant="outline" disabled={busy !== null} onClick={() => void markReviewed(row)}>{working && busy?.action === "reviewed" ? "Saving…" : "Mark reviewed"}</EButton>
            <EButton size="sm" variant="outline" disabled={busy !== null} onClick={() => openRaise(row)}>Raise QA issue</EButton>
            {message?.submissionId === row.submissionId ? <span role="status" className={message.tone === "danger" ? "text-[0.75rem] text-[hsl(var(--e-danger))]" : MUTED}>{message.text}</span> : null}
          </div>
        );
      },
    },
  ];
  const raiseRow = raise ? data?.rows.find((row) => row.submissionId === raise.submissionId) ?? null : null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <SearchBox value={q} onSearch={(value) => setOwn({ q: value })} />
        <Choice label="Status" value={own.reviewStatus} options={REVIEW_STATUSES.map((id) => ({ id, label: REVIEW_STATUS_LABEL[id] }))} onChange={(value) => setOwn({ reviewStatus: (value || "open") as ReviewStatusFilter })} />
        <Choice label="Listed because" value={own.reviewKind} anyLabel="Flagged or sample" options={REVIEW_KINDS.map((id) => ({ id, label: REVIEW_KIND_LABEL[id] }))} onChange={(value) => setOwn({ reviewKind: value })} />
      </div>

      {data ? (
        <p className={MUTED}>
          {`${data.counts.open} not reviewed · ${data.counts.reviewed} reviewed · ${data.counts.checked} submissions checked in this period. Flagged under ${data.thresholds.shortSharePercent}% of the expected time; ${data.thresholds.sampleOneIn > 0 ? `1 in ${data.thresholds.sampleOneIn} without a flag is sampled` : "no random sample"}.`}
        </p>
      ) : null}
      {data?.truncated ? <EAlert tone="warning">More submissions than can be checked at once in this period: only the newest are listed. Choose a shorter period to see the rest.</EAlert> : null}
      {data && !data.thresholds.readable ? <EAlert tone="warning">The review flag settings could not be read, so the defaults are used.</EAlert> : null}
      {data && !canDecide ? <p className={MUTED}>Viewing only: deciding needs the Quality permission at manage, and is not possible while testing as someone.</p> : null}
      {message && !data?.rows.some((row) => row.submissionId === message.submissionId) ? (
        <p role="status" className={message.tone === "danger" ? "text-[0.8125rem] text-[hsl(var(--e-danger))]" : MUTED}>{message.text}</p>
      ) : null}

      <ECard className="overflow-hidden p-0">
        <EDataTable<ReviewRow>
          label="Needs review"
          columns={columns}
          rows={data?.rows ?? []}
          rowKey={(row) => row.submissionId}
          loading={read.loading}
          error={read.error}
          onRetry={read.reload}
          emptyTitle={own.reviewStatus === "open" ? "Nothing waiting for review" : "No submissions match"}
          emptyDescription="Change the period or the filters."
          minWidth="56rem"
        />
      </ECard>
      {data ? <EPagination page={data.page} pageSize={data.pageSize} total={data.total} onPageChange={onPage} disabled={read.loading} noun="submissions" /> : null}
      <p className={MUTED}>{`Times in ${timeZone}. Flags only ask the office to look; cleaners do not see them and nothing about the job or pay changes.`}</p>

      {raiseOpen && raise && raiseRow && data ? (
        <RaiseDialog
          row={raiseRow}
          draft={raise}
          categories={data.categories}
          sending={busy?.action === "raise"}
          error={raiseError}
          onDraft={(patch) => setRaise((current) => (current ? { ...current, ...patch } : current))}
          onClose={() => setRaiseOpen(false)}
          onSubmit={() => void sendRaise(raiseRow, raise)}
        />
      ) : null}
    </div>
  );
}

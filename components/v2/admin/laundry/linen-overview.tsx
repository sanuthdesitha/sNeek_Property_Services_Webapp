"use client";

/**
 * Laundry › Linen (pilot "linen-tracking"): beds that are low before a clean
 * in the next week, piece counts that differ and are not answered, cleaner
 * reports waiting, and losses and cost per property. Reads only, except
 * answering a count that differed, which uses the existing exceptions route.
 */
import * as React from "react";
import Link from "next/link";
import { BedLevelPill } from "@/components/v2/admin/properties/property-linen-card";
import { LinenChoices, linenFieldClass, linenHintClass, linenLabelClass, useLinenResource, LinenStaleNotice } from "@/components/v2/linen/linen-client";
import { EButton, ECard } from "@/components/v2/ui/primitives";
import { EToneNotice } from "@/components/v2/ui/tone-band";
import { LINEN_COUNT_STAGE_LABEL, LINEN_METHOD_LABEL, LINEN_REPORT_REASON_LABEL, costInWords, type LinenCountStage, type LinenReportReason } from "@/lib/linen/model";
import type { LinenOverview, PieceExceptionRow, WarningRow } from "@/lib/linen/property";

type Payload = { pilotOn: false } | { pilotOn: true; canChange: boolean; overview: LinenOverview };
type Period = "30" | "90" | "365";

const PERIODS: { value: Period; label: string }[] = [
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
  { value: "365", label: "12 months" },
];

const heading = "text-[0.9375rem] font-semibold text-[hsl(var(--e-foreground))]";
const columnHead = "text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-[hsl(var(--e-muted-foreground))]";
const propertyHref = (id: string) => `/v2/admin/properties/${encodeURIComponent(id)}?tab=laundry`;

/** A calendar date (YYYY-MM-DD) shown as it is, never shifted by a time zone. */
function calendarDay(key: string): string {
  const [year, month, day] = key.split("-").map(Number);
  return new Intl.DateTimeFormat("en-AU", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(new Date(Date.UTC(year, month - 1, day)));
}

function warningInWords(row: WarningRow): string {
  if (row.level === "NOT_COUNTED") return "Sets not counted yet, so no warning can be worked out";
  const clean = `${row.cleanOnSite} clean on site`;
  const away = row.atLaundry ? `, ${row.atLaundry} at the laundry` : "";
  return `${clean}${away}, target ${row.targetSets}`;
}

export function LinenOverviewPanel({ timeZone }: { timeZone: string }) {
  const [period, setPeriod] = React.useState<Period>("90");
  const { resource, reload } = useLinenResource<Payload>(`/api/admin/linen/overview?days=${period}`);
  const when = new Intl.DateTimeFormat("en-AU", { timeZone, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

  if (resource.status === "loading") return <p className={linenHintClass}>Loading linen…</p>;
  if (resource.status === "failed") {
    return (
      <EToneNotice tone="problem" title="Linen could not be loaded">
        <p>{resource.error}</p>
        <EButton variant="outline" size="sm" className="mt-2" onClick={reload}>Try again</EButton>
      </EToneNotice>
    );
  }
  if (!resource.data.pilotOn) {
    return <EToneNotice tone="info" title="Linen tracking is switched off">Switch it on in Settings › System › Pilot features.</EToneNotice>;
  }
  const { overview, canChange } = resource.data;

  return (
    <div className="space-y-6">
      <LinenStaleNotice stale={resource.stale} reload={reload} />
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <ECard className="space-y-3 p-5">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className={heading}>Low before a clean</h2>
            <span className={linenHintClass}>Next {overview.warningDays} days</span>
          </div>
          {overview.warnings.length === 0 ? (
            <p className="text-[0.875rem]">No bed with a clean in the next {overview.warningDays} days is low. Beds are checked only at properties that have beds set up.</p>
          ) : (
            <ul className="divide-y divide-[hsl(var(--e-border))]">
              {overview.warnings.map((row) => (
                <li key={`${row.propertyId}:${row.bedName}`} className="flex items-center justify-between gap-3 py-2.5 text-[0.875rem]">
                  <div className="min-w-0">
                    <Link className="font-[550] underline-offset-2 hover:underline" href={propertyHref(row.propertyId)}>{row.propertyName}</Link>
                    <p className={linenHintClass}>{row.bedName} · {warningInWords(row)} · clean on {calendarDay(row.nextCleanDate)}</p>
                  </div>
                  <BedLevelPill level={row.level} />
                </li>
              ))}
            </ul>
          )}
        </ECard>

        <ECard className="space-y-3 p-5">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className={heading}>Counts that differ</h2>
            <Link className="text-[0.8125rem] underline" href="/v2/laundry/tracking">All bag exceptions</Link>
          </div>
          {overview.pieceExceptions.length === 0 ? (
            <p className="text-[0.875rem]">No piece count is waiting for an answer.</p>
          ) : (
            <ul className="divide-y divide-[hsl(var(--e-border))]">
              {overview.pieceExceptions.map((row) => <ExceptionItem key={row.id} row={row} formatWhen={(iso) => when.format(new Date(iso))} canAnswer={canChange} onAnswered={reload} />)}
            </ul>
          )}
          <p className={linenHintClass}>These are the existing bag exceptions with pieces as the unit. Answer one here, and write a piece off on the property if it is gone.</p>
        </ECard>
      </div>

      {overview.reports.length > 0 ? (
        <ECard className="space-y-3 p-5">
          <h2 className={heading}>Cleaner reports waiting</h2>
          <ul className="divide-y divide-[hsl(var(--e-border))]">
            {overview.reports.map((report) => (
              <li key={report.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-[0.875rem]">
                <span>
                  <b className="font-[550]">{report.propertyName}</b> · {report.quantity} × {report.pieceName} · {LINEN_REPORT_REASON_LABEL[report.reason as LinenReportReason] ?? report.reason}
                  {report.bedName ? ` · ${report.bedName}` : ""}
                </span>
                <EButton asChild variant="outline" size="sm"><Link href={propertyHref(report.propertyId)}>Review on the property</Link></EButton>
              </li>
            ))}
          </ul>
        </ECard>
      ) : null}

      <ECard className="space-y-3 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className={heading}>Losses and cost by property</h2>
          <LinenChoices label="Period" className="[&>button]:flex-none" value={period} options={PERIODS} onChange={setPeriod} />
        </div>
        {overview.losses.length === 0 ? (
          <p className="text-[0.875rem]">Nothing was written off in this period.</p>
        ) : (
          <>
          <ul className="divide-y divide-[hsl(var(--e-border))] text-[0.875rem] sm:hidden">
            {overview.losses.map((row) => (
              <li key={row.propertyId} className="flex items-start justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <Link className="font-[550] underline-offset-2 hover:underline" href={propertyHref(row.propertyId)}>{row.propertyName}</Link>
                  <p className={linenHintClass}>{LINEN_METHOD_LABEL[row.method]} · {row.total.pieces} {row.total.pieces === 1 ? "piece" : "pieces"}: {row.stained} stained, {row.torn} torn, {row.lost} lost</p>
                </div>
                <span className="shrink-0 text-right font-semibold tabular-nums">{costInWords(row.total)}</span>
              </li>
            ))}
            <li className="flex items-start justify-between gap-3 border-t-2 border-[hsl(var(--e-foreground))] py-2.5 font-bold">
              <span>All properties · {overview.lossTotal.pieces} {overview.lossTotal.pieces === 1 ? "piece" : "pieces"}</span>
              <span className="shrink-0 text-right tabular-nums">{costInWords(overview.lossTotal)}</span>
            </li>
          </ul>
          <div className="hidden overflow-x-auto sm:block">
            <table className="w-full min-w-[36rem] text-left text-[0.875rem]">
              <thead>
                <tr className={columnHead}>
                  <th scope="col" className="py-2 pr-2 font-semibold">Property</th>
                  <th scope="col" className="px-2 py-2 font-semibold">Method</th>
                  <th scope="col" className="px-2 py-2 text-right font-semibold">Stained</th>
                  <th scope="col" className="px-2 py-2 text-right font-semibold">Torn</th>
                  <th scope="col" className="px-2 py-2 text-right font-semibold">Lost</th>
                  <th scope="col" className="px-2 py-2 text-right font-semibold">Pieces</th>
                  <th scope="col" className="py-2 pl-2 text-right font-semibold">Cost</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[hsl(var(--e-border))]">
                {overview.losses.map((row) => (
                  <tr key={row.propertyId}>
                    <th scope="row" className="py-2.5 pr-2 font-[550]"><Link className="underline-offset-2 hover:underline" href={propertyHref(row.propertyId)}>{row.propertyName}</Link></th>
                    <td className="px-2 py-2.5">{LINEN_METHOD_LABEL[row.method]}</td>
                    <td className="px-2 py-2.5 text-right tabular-nums">{row.stained}</td>
                    <td className="px-2 py-2.5 text-right tabular-nums">{row.torn}</td>
                    <td className="px-2 py-2.5 text-right tabular-nums">{row.lost}</td>
                    <td className="px-2 py-2.5 text-right font-semibold tabular-nums">{row.total.pieces}</td>
                    <td className="py-2.5 pl-2 text-right tabular-nums">{costInWords(row.total)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-[hsl(var(--e-foreground))]">
                  <th scope="row" colSpan={5} className="py-2.5 pr-2 text-left font-semibold">All properties</th>
                  <td className="px-2 py-2.5 text-right font-bold tabular-nums">{overview.lossTotal.pieces}</td>
                  <td className="py-2.5 pl-2 text-right font-bold tabular-nums">{costInWords(overview.lossTotal)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
          </>
        )}
        <p className={linenHintClass}>Cost is the piece&apos;s replacement price on the day it was written off. A piece with no price is shown as not priced and left out of the sum.</p>
      </ECard>
    </div>
  );
}

function ExceptionItem({ row, formatWhen, canAnswer, onAnswered }: { row: PieceExceptionRow; formatWhen: (iso: string) => string; canAnswer: boolean; onAnswered: () => void }) {
  const [open, setOpen] = React.useState(false);
  const [note, setNote] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const stage = row.stage && row.stage in LINEN_COUNT_STAGE_LABEL ? LINEN_COUNT_STAGE_LABEL[row.stage as LinenCountStage] : "Piece count";

  const answer = async () => {
    setSaving(true);
    setError(null);
    try {
      const response = await fetch("/api/laundry/quantity-exceptions", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: row.id, version: row.version, note }) });
      const body = await response.json().catch(() => null);
      if (!response.ok || !body?.resolvedAt) {
        setError(body?.error || "The answer could not be saved. Your note is still here.");
        return;
      }
      onAnswered();
    } catch {
      setError("No connection. The answer was not saved; your note is still here.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <li className="space-y-2 py-2.5 text-[0.875rem]">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <Link className="font-[550] underline-offset-2 hover:underline" href={propertyHref(row.propertyId)}>{row.propertyName}</Link>
          <p className={linenHintClass}>{stage} · {formatWhen(row.createdAt)} · <a className="underline" href={row.photoUrl} target="_blank" rel="noreferrer">View photo</a></p>
          <ul className="mt-1">
            {row.differences.map((difference) => <li key={difference.name}>{difference.name}: {difference.expected} before, {difference.actual} counted</li>)}
          </ul>
          <p className="mt-1 text-[hsl(var(--e-text-secondary))]">{row.reason}</p>
        </div>
        {canAnswer && !open ? <EButton variant="outline" size="sm" onClick={() => setOpen(true)}>Answer</EButton> : null}
      </div>
      {open ? (
        <div className="space-y-2">
          <label className="block space-y-1.5">
            <span className={linenLabelClass}>What was found</span>
            <input className={linenFieldClass} value={note} maxLength={2000} disabled={saving} onChange={(event) => setNote(event.target.value)} placeholder="Found at the laundry, nothing lost" />
          </label>
          {error ? <p role="alert" className="text-[0.8125rem] font-medium text-[hsl(var(--e-danger))]">{error}</p> : null}
          <div className="flex flex-wrap gap-2">
            <EButton size="sm" disabled={saving || note.trim().length < 3} onClick={answer}>{saving ? "Saving…" : "Save answer"}</EButton>
            <EButton size="sm" variant="ghost" disabled={saving} onClick={() => setOpen(false)}>Cancel</EButton>
          </div>
        </div>
      ) : null}
    </li>
  );
}

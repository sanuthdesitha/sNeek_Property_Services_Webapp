"use client";

/**
 * Shown to administrators while maintenance mode is on (build brief feature 3;
 * redesigned 2026-12-20 as the "problem" tone band): everyone else is seeing
 * the maintenance page, so they know it is still on, who closed it, since when
 * and the expected end. Past that time it says "overdue" but stays closed:
 * only a person opens the system again. Refreshes its wording every 30 seconds
 * (the root layout is not re-rendered between pages).
 *
 * Like the "test as" bar it is fixed at the top (sticky cannot work: html and
 * body clip horizontal overflow, see app/globals.css). It publishes its height
 * as --sneek-strip-h and marks <html> with .has-maintenance-strip; the body is
 * padded by that height and the portal shell's fixed rail starts below it, so
 * nothing is hidden under the strip.
 */
import "@/app/v2/estate.css";
import * as React from "react";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { toneNoticeClass } from "@/components/v2/ui/tone-band";
import { clockTime, closedFor, expectedBack } from "@/lib/maintenance/expected-back";

export type MaintenanceStripProps = {
  startedAt: string | null;
  startedByName: string | null;
  expectedBackAt: string | null;
  timezone: string;
};

const STRIP_HEIGHT_VAR = "--sneek-strip-h";

function usePublishedHeight(ref: React.RefObject<HTMLElement>) {
  React.useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const root = document.documentElement;
    const publish = () => root.style.setProperty(STRIP_HEIGHT_VAR, `${element.offsetHeight}px`);
    publish();
    root.classList.add("has-maintenance-strip");
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(publish);
    observer?.observe(element);
    return () => {
      observer?.disconnect();
      root.style.removeProperty(STRIP_HEIGHT_VAR);
      root.classList.remove("has-maintenance-strip");
    };
  }, [ref]);
}

export function MaintenanceStrip({ startedAt, startedByName, expectedBackAt, timezone }: MaintenanceStripProps) {
  const stripRef = React.useRef<HTMLDivElement>(null);
  usePublishedHeight(stripRef);
  const [now, setNow] = React.useState<number | null>(null);
  React.useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const back = now === null ? null : expectedBack(expectedBackAt, now, timezone);
  const duration = now === null ? null : closedFor(startedAt, now);
  const since = startedAt ? `Since ${clockTime(startedAt, timezone)}${startedByName ? ` by ${startedByName}` : ""}` : null;
  return (
    <div
      ref={stripRef}
      data-skin="estate"
      role="note"
      aria-label="Maintenance mode is on"
      className={cn("fixed inset-x-0 top-0 z-[45] flex w-full flex-wrap items-center gap-x-4 gap-y-1 rounded-none border-x-0 border-t-0 px-4 py-2 text-[0.8125rem] sm:px-5", toneNoticeClass("problem"))}
    >
      <span className="inline-flex items-center gap-2">
        <span aria-hidden className="h-2 w-2 shrink-0 rounded-full bg-[hsl(var(--e-danger))]" />
        <b>Closed for everyone else</b>
        {duration ? <span className="sm:hidden">· {duration}</span> : null}
      </span>
      <span className="hidden sm:inline">
        {[since, back ? `back around ${back.time}` : null].filter(Boolean).join(" · ")}
        {back && back.overdueMinutes > 1 ? <b> · {back.overdueMinutes} min overdue</b> : null}
      </span>
      <span className="ml-auto inline-flex gap-4">
        <Link href="/system-maintenance" className="hidden underline sm:inline">See their page</Link>
        <Link href="/v2/admin/settings/maintenance" className="font-[650] underline">Open the system again</Link>
      </span>
    </div>
  );
}

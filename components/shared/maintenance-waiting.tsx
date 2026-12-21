"use client";

/**
 * The maintenance page people see while sNeek is closed (brief feature 3
 * redesign, 2026-12-20, canvas "Maintenance mode redesign").
 *
 * It checks GET /api/public/system-status every 30 seconds, when the tab
 * comes back into view and on "Check now"; an obsolete check is aborted. The
 * office's message and expected-back time update in place. When maintenance
 * is over it says "We're back" and, after 5 seconds, opens the page the person
 * asked for: the request gate showed this page at that address, so a reload
 * opens it (a direct visit to /system-maintenance goes to the start page).
 * A failed check is said as such and never read as "open".
 */
import * as React from "react";
import Link from "next/link";
import { EButton } from "@/components/v2/ui/primitives";
import { clockTime, expectedBack } from "@/lib/maintenance/expected-back";
import { BrandLine, MaintenanceMark, MaintenanceStatusPill, OfficeMessage, WorkIsSafe } from "@/components/shared/maintenance-notice";

export type MaintenanceStatus = { closed: boolean; message: string | null; expectedBackAt: string | null };

type CheckState = { kind: "idle" } | { kind: "checking" } | { kind: "failed" };

const CHECK_EVERY_MS = 30_000;
// Longer than the request gate's 3-second state cache (scripts/maintenance/system-maintenance.cjs):
// once this check reads "open", every gate cache entry has expired before the page reloads.
const REOPEN_AFTER_S = 5;

function reopen() {
  if (window.location.pathname === "/system-maintenance") window.location.assign("/");
  else window.location.reload();
}

function BrandPanel() {
  return (
    <aside aria-hidden className="hidden flex-col justify-between bg-[hsl(var(--e-primary))] p-14 text-[hsl(var(--e-primary-foreground))] lg:flex">
      <p className="flex items-baseline gap-3">
        <span className="e-serif text-[2.125rem] font-[600]">sNeek</span>
        <span className="text-[0.6875rem] font-[600] tracking-[0.14em] opacity-80">PROPERTY SERVICES</span>
      </p>
      <svg viewBox="0 0 120 88" fill="none" className="w-[300px]">
        <rect x="0" y="78" width="120" height="2" rx="1" fill="currentColor" opacity=".25" />
        <path d="M18 78V40L52 14l34 26v38" stroke="currentColor" strokeWidth="2.5" strokeLinejoin="round" />
        <rect x="42" y="50" width="20" height="28" rx="2" stroke="currentColor" strokeWidth="2.5" />
        <circle cx="92" cy="30" r="13" stroke="hsl(var(--e-gold))" strokeWidth="2.5" />
        <circle cx="92" cy="30" r="4" fill="hsl(var(--e-gold))" />
        <path d="M92 13v-5M92 52v-5M75 30h-5M114 30h-5M80 18l-3-3M107 45l-3-3M80 42l-3 3M107 15l-3 3" stroke="hsl(var(--e-gold))" strokeWidth="2.5" strokeLinecap="round" />
      </svg>
      <p className="e-serif text-[1.375rem] italic leading-[1.35] opacity-90">Looking after the homes you look after.</p>
    </aside>
  );
}

export function MaintenanceWaiting({ initial, timezone, preview = false }: { initial: MaintenanceStatus; timezone: string; preview?: boolean }) {
  const [status, setStatus] = React.useState<MaintenanceStatus>(initial);
  const [check, setCheck] = React.useState<CheckState>({ kind: "idle" });
  const [lastChecked, setLastChecked] = React.useState<string | null>(null);
  const [now, setNow] = React.useState<number | null>(null);
  const [reopenIn, setReopenIn] = React.useState<number | null>(null);
  const controllerRef = React.useRef<AbortController | null>(null);
  const wasClosed = React.useRef(initial.closed);

  const runCheck = React.useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setCheck({ kind: "checking" });
    try {
      const res = await fetch("/api/public/system-status", { cache: "no-store", signal: controller.signal });
      const body = (await res.json().catch(() => null)) as Partial<MaintenanceStatus> | null;
      if (controller.signal.aborted) return;
      if (!res.ok || !body || typeof body.closed !== "boolean") {
        setCheck({ kind: "failed" });
        return;
      }
      const checkedAt = new Date();
      setNow(checkedAt.getTime());
      setLastChecked(checkedAt.toISOString());
      setCheck({ kind: "idle" });
      setStatus((current) => ({
        closed: body.closed as boolean,
        message: typeof body.message === "string" ? body.message : current.message,
        expectedBackAt: typeof body.expectedBackAt === "string" ? body.expectedBackAt : null,
      }));
    } catch {
      if (!controller.signal.aborted) setCheck({ kind: "failed" });
    }
  }, []);

  React.useEffect(() => {
    setNow(Date.now());
    if (preview) return;
    const timer = window.setInterval(() => void runCheck(), CHECK_EVERY_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void runCheck();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      controllerRef.current?.abort();
    };
  }, [preview, runCheck]);

  // Closed when the page opened, open now: count down, then open the page asked for.
  React.useEffect(() => {
    if (preview || status.closed || !wasClosed.current) return;
    let left = REOPEN_AFTER_S;
    setReopenIn(left);
    const timer = window.setInterval(() => {
      left -= 1;
      setReopenIn(left);
      if (left <= 0) {
        window.clearInterval(timer);
        reopen();
      }
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [preview, status.closed]);

  const back = now === null ? null : expectedBack(status.expectedBackAt, now, timezone);

  return (
    <div data-skin="estate" className="min-h-screen bg-[hsl(var(--e-background))] text-[hsl(var(--e-foreground))] lg:grid lg:grid-cols-[5fr_7fr]">
      <BrandPanel />
      <main className="mx-auto flex min-h-screen w-full max-w-[40rem] flex-col gap-6 px-5 py-8 lg:mx-0 lg:px-20 lg:py-[4.5rem]">
        <div className="lg:hidden">
          <BrandLine />
        </div>
        {status.closed ? (
          <>
            <div className="flex flex-col gap-3.5 pt-2">
              <MaintenanceMark className="w-[120px] lg:hidden" />
              <MaintenanceStatusPill tone="attention">{preview ? "Preview · planned maintenance" : "Planned maintenance"}</MaintenanceStatusPill>
              <h1 className="e-serif text-[2.125rem] font-[600] leading-[1.1] tracking-[-0.015em] lg:text-[3rem]">We’re making a few improvements</h1>
              <p className="text-[0.9375rem] leading-[1.55] text-[hsl(var(--e-text-secondary))] lg:text-[1.0625rem]">
                sNeek is closed for a short while. You don’t need to do anything: this page opens your work again by itself.
              </p>
            </div>
            <div className="grid gap-4 lg:grid-cols-2">
              <OfficeMessage message={status.message ?? ""} back={back} />
              <WorkIsSafe />
            </div>
            {preview ? (
              <p className="text-[0.8125rem] text-[hsl(var(--e-text-secondary))]">This is a preview for administrators. It does not check or reopen anything.</p>
            ) : (
              <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:gap-4">
                <EButton className="min-h-12 lg:min-h-11" disabled={check.kind === "checking"} onClick={() => void runCheck()}>
                  {check.kind === "checking" ? "Checking…" : "Check now"}
                </EButton>
                <p role="status" className="text-[0.8125rem] text-[hsl(var(--e-text-secondary))]">
                  {check.kind === "failed"
                    ? "Could not check just now. We’ll try again in 30 seconds."
                    : lastChecked
                      ? `We check every 30 seconds · last checked ${clockTime(lastChecked, timezone)}`
                      : "We check every 30 seconds."}
                </p>
              </div>
            )}
          </>
        ) : (
          <>
            <div className="flex flex-col gap-3.5 pt-2">
              <MaintenanceStatusPill tone="good">Back online</MaintenanceStatusPill>
              <h1 className="e-serif text-[2.125rem] font-[600] leading-[1.1] tracking-[-0.015em] lg:text-[3rem]">{wasClosed.current ? "We’re back" : "sNeek is open"}</h1>
              <p className="text-[0.9375rem] leading-[1.55] text-[hsl(var(--e-text-secondary))] lg:text-[1.0625rem]">
                {wasClosed.current
                  ? "Thanks for waiting. Opening the page you were on. Anything you saved on this device sends by itself once it is open."
                  : "Maintenance has finished."}
              </p>
            </div>
            <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:gap-4">
              {wasClosed.current ? (
                <EButton className="min-h-12 lg:min-h-11" onClick={reopen}>Open now</EButton>
              ) : (
                <EButton asChild className="min-h-12 lg:min-h-11"><Link href="/login">Sign in</Link></EButton>
              )}
              {reopenIn !== null && reopenIn > 0 ? (
                <p role="status" className="text-[0.8125rem] text-[hsl(var(--e-text-secondary))]">Opening by itself in {reopenIn} second{reopenIn === 1 ? "" : "s"}</p>
              ) : null}
            </div>
          </>
        )}
        {status.closed ? (
          <p className="mt-auto text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">
            Office administrator? <Link className="text-[hsl(var(--e-primary))] underline" href="/login">Sign in</Link>
          </p>
        ) : null}
      </main>
    </div>
  );
}

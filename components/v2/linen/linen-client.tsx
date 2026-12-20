"use client";

/**
 * Shared pieces for the linen screens: one reader that cancels an obsolete
 * read (and checks again after parsing, so a late answer never fills a
 * different property or job), one writer that reports failure in words, and
 * the count stepper.
 */
import * as React from "react";
import { Minus, Plus } from "lucide-react";
import { cn } from "@/lib/utils";

export const linenFieldClass =
  "h-11 w-full min-w-0 rounded-[var(--e-radius-sm)] border border-[hsl(var(--e-input))] bg-[hsl(var(--e-surface))] px-3 text-[16px] text-[hsl(var(--e-foreground))] disabled:opacity-60 sm:text-[0.875rem]";

export const linenLabelClass = "text-[0.8125rem] font-[550] text-[hsl(var(--e-foreground))]";
export const linenHintClass = "text-[0.75rem] text-[hsl(var(--e-muted-foreground))]";

export type LinenResource<T> =
  | { status: "loading"; data: null; error: null }
  | { status: "failed"; data: null; error: string }
  | { status: "ready"; data: T; error: null; stale: boolean };

/**
 * Reads one linen resource. A different URL starts from "loading", so one
 * property or job never shows another's data. Reloading the same URL keeps
 * what is on screen (and so the drafts typed into it) while the new answer
 * is fetched; if that refresh fails the old data stays and is marked stale.
 */
export function useLinenResource<T>(url: string | null): { resource: LinenResource<T>; reload: () => void; setData: (data: T) => void } {
  const [resource, setResource] = React.useState<LinenResource<T>>({ status: "loading", data: null, error: null });
  const [attempt, setAttempt] = React.useState(0);
  const shown = React.useRef<{ url: string; data: T } | null>(null);

  React.useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    const kept = shown.current && shown.current.url === url ? shown.current.data : null;
    if (kept === null) {
      shown.current = null;
      setResource({ status: "loading", data: null, error: null });
    }
    const fail = (message: string) => {
      if (kept === null) setResource({ status: "failed", data: null, error: message });
      else setResource({ status: "ready", data: kept, error: null, stale: true });
    };
    (async () => {
      try {
        const response = await fetch(url, { signal: controller.signal, cache: "no-store" });
        const body = await response.json().catch(() => null);
        if (controller.signal.aborted) return;
        if (!response.ok || !body) {
          fail(body?.error || "Linen could not be loaded.");
          return;
        }
        shown.current = { url, data: body as T };
        setResource({ status: "ready", data: body as T, error: null, stale: false });
      } catch {
        if (!controller.signal.aborted) fail("No connection. Linen could not be loaded.");
      }
    })();
    return () => controller.abort();
  }, [url, attempt]);

  const reload = React.useCallback(() => setAttempt((value) => value + 1), []);
  const setData = React.useCallback((data: T) => {
    if (url) shown.current = { url, data };
    setResource({ status: "ready", data, error: null, stale: false });
  }, [url]);
  return { resource, reload, setData };
}

/** Shown above data that could not be refreshed after a save. */
export function LinenStaleNotice({ stale, reload }: { stale: boolean; reload: () => void }) {
  if (!stale) return null;
  return (
    <p role="status" className="flex flex-wrap items-center gap-x-2 text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">
      Could not refresh. This is what was loaded earlier.
      <button type="button" className="font-semibold underline" onClick={reload}>Try again</button>
    </p>
  );
}

export type LinenPostResult<T> = { ok: true; data: T } | { ok: false; error: string };

export async function postLinen<T>(url: string, body: unknown): Promise<LinenPostResult<T>> {
  try {
    const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) return { ok: false, error: data?.error || "Could not save. Nothing was changed." };
    return { ok: true, data: data as T };
  } catch {
    return { ok: false, error: "No connection. Nothing was saved; what you entered is still here." };
  }
}

export function newRequestId(): string {
  return crypto.randomUUID();
}

export function LinenStepper({
  value,
  onChange,
  min = 0,
  max = 500,
  label,
  disabled = false,
  compact = false,
}: {
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  /** What is being counted, for screen readers: "Pillowcase", "target sets for Bed 1". */
  label: string;
  disabled?: boolean;
  compact?: boolean;
}) {
  const size = compact ? "h-9 w-9" : "h-11 w-11";
  const button = cn(
    size,
    "inline-flex shrink-0 items-center justify-center rounded-[var(--e-radius-sm)] border border-[hsl(var(--e-input))] bg-[hsl(var(--e-surface))] text-[hsl(var(--e-foreground))] disabled:opacity-40",
  );
  return (
    <div className="flex items-center gap-1.5">
      <button type="button" className={button} aria-label={`One less ${label}`} disabled={disabled || value <= min} onClick={() => onChange(Math.max(min, value - 1))}>
        <Minus className="h-4 w-4" aria-hidden />
      </button>
      <span className="w-8 text-center text-[1rem] font-semibold tabular-nums" aria-live="polite" aria-label={`${value} ${label}`}>
        {value}
      </span>
      <button type="button" className={button} aria-label={`One more ${label}`} disabled={disabled || value >= max} onClick={() => onChange(Math.min(max, value + 1))}>
        <Plus className="h-4 w-4" aria-hidden />
      </button>
    </div>
  );
}

export type LinenChoice<T extends string> = { value: T; label: string; hint?: string };

/** A small set of options where exactly one is chosen. Arrow keys move between them. */
export function LinenChoices<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled = false,
  className,
}: {
  label: string;
  value: T | null;
  options: readonly LinenChoice<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  className?: string;
}) {
  const move = (event: React.KeyboardEvent, index: number) => {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = options[(index + step + options.length) % options.length];
    onChange(next.value);
    const group = event.currentTarget.parentElement;
    window.requestAnimationFrame(() => group?.querySelector<HTMLButtonElement>(`[data-choice="${next.value}"]`)?.focus());
  };
  return (
    <div role="radiogroup" aria-label={label} className={cn("flex flex-wrap gap-2", className)}>
      {options.map((option, index) => {
        const checked = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            data-choice={option.value}
            aria-checked={checked}
            tabIndex={checked || (value === null && index === 0) ? 0 : -1}
            disabled={disabled}
            onClick={() => onChange(option.value)}
            onKeyDown={(event) => move(event, index)}
            className={cn(
              "min-h-[2.75rem] flex-1 rounded-[var(--e-radius)] border px-3 py-2 text-left text-[0.875rem] disabled:opacity-60",
              checked
                ? "border-[hsl(var(--e-primary))] bg-[hsl(var(--e-primary)/0.08)] font-semibold shadow-[inset_0_0_0_1px_hsl(var(--e-primary))]"
                : "border-[hsl(var(--e-input))] bg-[hsl(var(--e-surface))]",
            )}
          >
            <span className="block">{option.label}</span>
            {option.hint ? <span className={cn("mt-0.5 block font-normal", linenHintClass)}>{option.hint}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

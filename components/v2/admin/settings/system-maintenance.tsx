"use client";

/**
 * Settings › System › Maintenance mode (build brief feature 3, 2026-12-20).
 * One switch and the office's message, behind the "system-maintenance" pilot.
 * Reads GET /api/admin/system-maintenance (obsolete reads aborted); saves PUT
 * the same route and shows the stored result. The message draft survives a
 * failed save; the fields are frozen while a save is in flight.
 */
import * as React from "react";
import Link from "next/link";
import { formatInTimeZone } from "date-fns-tz";
import { Loader2 } from "lucide-react";
import { EAlert, EButton, ECard, ECardBody } from "@/components/v2/ui/primitives";
import { EPill } from "@/components/v2/ui/pill";

type MaintenanceState = {
  enabled: boolean;
  message: string;
  changedAt: string | null;
  changedByName: string | null;
  pilotOn: boolean;
  enforcing: boolean;
};

type HistoryRow = { id: string; action: string; at: string; byName: string; message: string | null };

type MaintenancePayload = { state: MaintenanceState; history: HistoryRow[] };

type LoadState = { status: "loading" } | { status: "failed"; message: string } | { status: "ready"; data: MaintenancePayload };

const MESSAGE_MIN = 10;
const MESSAGE_MAX = 300;

const ACTION_LABELS: Record<string, string> = {
  SYSTEM_MAINTENANCE_ON: "Turned on",
  SYSTEM_MAINTENANCE_OFF: "Turned off",
  SYSTEM_MAINTENANCE_MESSAGE: "Message changed",
};

const TEXTAREA_CLASS =
  "min-h-24 w-full rounded-[var(--e-radius-sm)] border border-[hsl(var(--e-input))] bg-[hsl(var(--e-surface))] px-2.5 py-2 text-[16px] sm:text-[0.8125rem] " +
  "focus:outline-none focus:ring-2 focus:ring-[hsl(var(--e-ring))] disabled:opacity-60";

function statusLabel(state: MaintenanceState): { text: string; tone: "ok" | "neutral" | "warn" } {
  if (state.enforcing) return { text: "On — only administrators can use the system", tone: "warn" };
  if (state.enabled) return { text: "Switched on, but not applying: the pilot is Off", tone: "neutral" };
  return { text: "Off", tone: "ok" };
}

function MaintenanceForm({ data, timezone, onSaved }: { data: MaintenancePayload; timezone: string; onSaved: (data: MaintenancePayload) => void }) {
  const { state } = data;
  const [message, setMessage] = React.useState(state.message);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [confirmOn, setConfirmOn] = React.useState(false);
  const ids = React.useId();
  const trimmed = message.trim();
  const messageProblem =
    trimmed.length < MESSAGE_MIN ? `Write a message of at least ${MESSAGE_MIN} characters.` : trimmed.length > MESSAGE_MAX ? `Keep the message to ${MESSAGE_MAX} characters.` : null;
  const label = statusLabel(state);

  async function save(enabled: boolean) {
    if (messageProblem) {
      setError(messageProblem);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/system-maintenance", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled, message: trimmed }),
      });
      const body = (await res.json().catch(() => null)) as (MaintenancePayload & { error?: string }) | null;
      if (!res.ok || !body?.state) {
        setError(body?.error ?? "Not saved. Maintenance mode is unchanged.");
        return;
      }
      onSaved(body);
      setMessage(body.state.message);
    } catch {
      setError("No connection. Not saved; maintenance mode is unchanged.");
    } finally {
      setBusy(false);
      setConfirmOn(false);
    }
  }

  return (
    <ECard>
      <ECardBody className="space-y-3 pt-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h2 className="min-w-0 text-[1rem] font-[650]">Maintenance mode</h2>
          <EPill tone={label.tone}>{label.text}</EPill>
        </div>
        <dl className="grid gap-1 text-[0.8125rem] sm:grid-cols-[150px_minmax(0,1fr)]">
          <dt className="text-[hsl(var(--e-muted-foreground))]">While it is on</dt>
          <dd>Administrators use the system as normal. Everyone else, including operations managers, sees the message below; phones keep unsent photos and answers and send them afterwards.</dd>
          <dt className="text-[hsl(var(--e-muted-foreground))]">Last changed</dt>
          <dd>{state.changedAt ? `${formatInTimeZone(new Date(state.changedAt), timezone, "d MMM yyyy HH:mm")} by ${state.changedByName ?? "someone"}` : "Never"}</dd>
        </dl>
        {!state.pilotOn ? (
          <EAlert tone="info">
            The Maintenance mode pilot is Off, so this cannot be switched on.{" "}
            <Link className="underline" href="/v2/admin/settings/pilots">Pilot features</Link>
          </EAlert>
        ) : null}
        <div className="space-y-1">
          <label htmlFor={`${ids}-message`} className="text-[0.75rem] font-[550]">Message everyone else sees</label>
          <textarea
            id={`${ids}-message`}
            className={TEXTAREA_CLASS}
            value={message}
            maxLength={MESSAGE_MAX}
            disabled={busy}
            aria-describedby={`${ids}-count`}
            onChange={(event) => setMessage(event.target.value)}
          />
          <p id={`${ids}-count`} className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">{trimmed.length} of {MESSAGE_MAX} characters</p>
        </div>
        {error ? <p role="alert" className="text-[0.8125rem] text-[hsl(var(--e-danger))]">{error}</p> : null}
        <div className="flex flex-wrap gap-2">
          {state.enabled ? (
            <EButton size="sm" variant="gold" disabled={busy} onClick={() => void save(false)}>
              {busy ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : null} Turn off maintenance
            </EButton>
          ) : (
            <EButton
              size="sm"
              variant={confirmOn ? "danger" : "gold"}
              disabled={busy || !state.pilotOn}
              onClick={() => {
                if (!confirmOn) return setConfirmOn(true);
                void save(true);
              }}
            >
              {busy ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : null}
              {confirmOn ? "Confirm: close the system now" : "Turn on maintenance"}
            </EButton>
          )}
          {state.enabled && trimmed !== state.message ? (
            <EButton size="sm" variant="outline" disabled={busy} onClick={() => void save(true)}>Save message</EButton>
          ) : null}
          {confirmOn && !busy ? (
            <EButton size="sm" variant="ghost" onClick={() => setConfirmOn(false)}>Cancel</EButton>
          ) : null}
        </div>
      </ECardBody>
    </ECard>
  );
}

function History({ rows, timezone }: { rows: HistoryRow[]; timezone: string }) {
  return (
    <ECard>
      <ECardBody className="space-y-2 pt-5">
        <h2 className="text-[1rem] font-[650]">Who turned it on and off</h2>
        {rows.length === 0 ? (
          <p className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">No changes yet.</p>
        ) : (
          <ul className="divide-y divide-[hsl(var(--e-border))]">
            {rows.map((row) => (
              <li key={row.id} className="py-2 text-[0.8125rem]">
                <p>
                  <span className="font-[550]">{ACTION_LABELS[row.action] ?? row.action}</span> by {row.byName}
                  <span className="text-[hsl(var(--e-muted-foreground))]"> · {formatInTimeZone(new Date(row.at), timezone, "d MMM yyyy HH:mm")}</span>
                </p>
                {row.message ? <p className="text-[hsl(var(--e-muted-foreground))] [overflow-wrap:anywhere]">“{row.message}”</p> : null}
              </li>
            ))}
          </ul>
        )}
      </ECardBody>
    </ECard>
  );
}

export function SystemMaintenanceSettings({ timezone }: { timezone: string }) {
  const [state, setState] = React.useState<LoadState>({ status: "loading" });
  const controllerRef = React.useRef<AbortController | null>(null);

  const load = React.useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setState({ status: "loading" });
    try {
      const res = await fetch("/api/admin/system-maintenance", { cache: "no-store", signal: controller.signal });
      const body = (await res.json().catch(() => null)) as (MaintenancePayload & { error?: string }) | null;
      if (controller.signal.aborted) return;
      if (!res.ok || !body?.state) {
        setState({ status: "failed", message: body?.error ?? "Could not load maintenance mode." });
        return;
      }
      setState({ status: "ready", data: body });
    } catch {
      if (controller.signal.aborted) return;
      setState({ status: "failed", message: "No connection. Could not load maintenance mode." });
    }
  }, []);

  React.useEffect(() => {
    void load();
    return () => controllerRef.current?.abort();
  }, [load]);

  if (state.status === "loading") {
    return (
      <p className="flex items-center gap-2 text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">
        <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> Loading…
      </p>
    );
  }
  if (state.status === "failed") {
    return (
      <EAlert tone="danger" title="Not loaded">
        <p>{state.message}</p>
        <EButton size="sm" variant="outline" className="mt-2" onClick={() => void load()}>Try again</EButton>
      </EAlert>
    );
  }
  return (
    <div className="space-y-4">
      <MaintenanceForm data={state.data} timezone={timezone} onSaved={(data) => setState({ status: "ready", data })} />
      <History rows={state.data.history} timezone={timezone} />
    </div>
  );
}

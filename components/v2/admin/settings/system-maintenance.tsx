"use client";

/**
 * Settings › System › Maintenance mode (build brief feature 3; redesigned
 * 2026-12-20 from the approved canvas "Maintenance mode redesign").
 *
 * One switch, the office's message (with presets), an optional expected-back
 * time, the work under way, a live preview and the history, behind the
 * "system-maintenance" pilot. Reads GET /api/admin/system-maintenance
 * (obsolete reads aborted); saves PUT the same route and shows the stored
 * result. The message draft survives a failed save; fields are frozen while a
 * save is in flight. The expected-back time is a promise to people, never a
 * switch: only a person opens the system again.
 */
import * as React from "react";
import Link from "next/link";
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import { Home, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { EAlert, EButton, ECard, ECardBody } from "@/components/v2/ui/primitives";
import { EConfirmDialog } from "@/components/v2/ui/confirm-dialog";
import { toneBandClass, toneNoticeClass } from "@/components/v2/ui/tone-band";
import { MaintenancePreview } from "@/components/shared/maintenance-notice";
import { clockTime, closedFor, dayTime, expectedBack } from "@/lib/maintenance/expected-back";

type MaintenanceState = {
  enabled: boolean;
  message: string;
  changedAt: string | null;
  changedByName: string | null;
  startedAt: string | null;
  startedByName: string | null;
  expectedBackAt: string | null;
  pilotOn: boolean;
  enforcing: boolean;
};

type HistoryRow = {
  id: string;
  action: string;
  at: string;
  byName: string;
  message: string | null;
  expectedBackAt: string | null;
  closedMinutes: number | null;
};

type Activity = { cleansUnderWay: number; laundryLinenOut: number } | null;

type MaintenancePayload = { state: MaintenanceState; history: HistoryRow[]; activity: Activity };

type LoadState = { status: "loading" } | { status: "failed"; message: string } | { status: "ready"; data: MaintenancePayload };

type SaveInput = { enabled: boolean; message: string; expectedBackAt?: string | null };

/** "none" = don't say; a number = minutes from now; "custom" = a chosen time. */
type BackChoice = "none" | 15 | 30 | 60 | 120 | "custom";

const MESSAGE_MIN = 10;
const MESSAGE_MAX = 300;

const BACK_CHOICES: Array<{ value: BackChoice; label: string }> = [
  { value: "none", label: "Don’t say" },
  { value: 15, label: "15 min" },
  { value: 30, label: "30 min" },
  { value: 60, label: "1 hour" },
  { value: 120, label: "2 hours" },
  { value: "custom", label: "A time…" },
];

const PRESETS: Array<{ label: string; text: string }> = [
  { label: "Planned update", text: "We’re updating sNeek to make it better. If something is urgent, call the office." },
  { label: "Fixing a problem", text: "We’re fixing a problem and will be back as soon as we can. If something is urgent, call the office." },
  { label: "Moving data", text: "We’re moving data so everything keeps running well. Please don’t enter anything twice: what you saved sends by itself." },
];

const ACTION_LABELS: Record<string, string> = {
  SYSTEM_MAINTENANCE_ON: "Closed",
  SYSTEM_MAINTENANCE_OFF: "Opened again",
  SYSTEM_MAINTENANCE_MESSAGE: "Message changed",
  SYSTEM_MAINTENANCE_EXPECTED_BACK: "Expected-back time changed",
};

const TEXTAREA_CLASS =
  "min-h-24 w-full rounded-[var(--e-radius-sm)] border border-[hsl(var(--e-input))] bg-[hsl(var(--e-surface))] px-3 py-2 text-[16px] leading-[1.5] sm:text-[0.875rem] " +
  "focus:outline-none focus:ring-2 focus:ring-[hsl(var(--e-ring))] disabled:opacity-60";

const CHIP_CLASS =
  "inline-flex min-h-10 items-center gap-1.5 rounded-[var(--e-radius-sm)] border px-3 text-[0.8125rem] font-[500] " +
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--e-ring))] disabled:opacity-60";

function chipTone(selected: boolean): string {
  return selected
    ? "border-[hsl(var(--e-primary))] bg-[hsl(var(--e-primary))] text-[hsl(var(--e-primary-foreground))]"
    : "border-[hsl(var(--e-border))] bg-[hsl(var(--e-surface))] text-[hsl(var(--e-foreground))] hover:bg-[hsl(var(--e-surface-raised))]";
}

function messageProblem(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed.length < MESSAGE_MIN) return `Write a message of at least ${MESSAGE_MIN} characters.`;
  if (trimmed.length > MESSAGE_MAX) return `Keep the message to ${MESSAGE_MAX} characters.`;
  return null;
}

/** The current time, refreshed every 30 seconds (null until mounted, so the server and browser render alike). */
function useNow(): number | null {
  const [now, setNow] = React.useState<number | null>(null);
  React.useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

function backChoiceIso(choice: BackChoice, custom: string, now: number, timezone: string): string | null {
  if (choice === "none") return null;
  if (choice === "custom") {
    if (!custom) return null;
    const at = fromZonedTime(custom, timezone);
    return Number.isNaN(at.getTime()) ? null : at.toISOString();
  }
  return new Date(now + choice * 60_000).toISOString();
}

function activityLine(activity: Activity): { title: string; tone: "attention" | "info" } {
  if (!activity) return { title: "Could not count the work under way right now.", tone: "attention" };
  const parts: string[] = [];
  if (activity.cleansUnderWay) parts.push(`${activity.cleansUnderWay} clean${activity.cleansUnderWay === 1 ? "" : "s"} under way`);
  if (activity.laundryLinenOut) parts.push(`${activity.laundryLinenOut} laundry run${activity.laundryLinenOut === 1 ? "" : "s"} with linen out`);
  if (!parts.length) return { title: "Right now: no cleans under way and no linen out with the laundry.", tone: "info" };
  return { title: `Right now: ${parts.join(", ")}`, tone: "attention" };
}

function useMaintenanceSave(onSaved: (data: MaintenancePayload) => void) {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const save = React.useCallback(
    async (input: SaveInput): Promise<boolean> => {
      setBusy(true);
      setError(null);
      try {
        const res = await fetch("/api/admin/system-maintenance", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
        });
        const body = (await res.json().catch(() => null)) as (MaintenancePayload & { error?: string }) | null;
        if (!res.ok || !body?.state) {
          setError(body?.error ?? "Not saved. Maintenance mode is unchanged.");
          return false;
        }
        onSaved(body);
        return true;
      } catch {
        setError("No connection. Not saved; maintenance mode is unchanged.");
        return false;
      } finally {
        setBusy(false);
      }
    },
    [onSaved],
  );
  return { busy, error, setError, save };
}

function WhileOnFacts() {
  return (
    <div className="flex flex-col gap-2.5 border-t border-[hsl(var(--e-border))] bg-[hsl(var(--e-surface-raised))] px-5 py-4 text-[0.8125rem] sm:border-l sm:border-t-0">
      <b>While it is on</b>
      <dl className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-3 gap-y-2">
        <dt className="text-[hsl(var(--e-text-secondary))]">Can work</dt>
        <dd>Administrators only</dd>
        <dt className="text-[hsl(var(--e-text-secondary))]">See the page</dt>
        <dd>Operations managers, cleaners, clients, laundry, QA and maintenance</dd>
        <dt className="text-[hsl(var(--e-text-secondary))]">Phones</dt>
        <dd>Keep unsent photos and answers and send them afterwards</dd>
      </dl>
    </div>
  );
}

function lastClosure(history: HistoryRow[], timezone: string): string {
  const opened = history.find((row) => row.action === "SYSTEM_MAINTENANCE_OFF");
  if (!opened) return "Never closed yet.";
  const length = opened.closedMinutes !== null ? ` · closed for ${opened.closedMinutes} minute${opened.closedMinutes === 1 ? "" : "s"}` : "";
  return `Last opened again ${dayTime(opened.at, timezone)} by ${opened.byName}${length}`;
}

function NowCard({
  data,
  timezone,
  now,
  busy,
  onSave,
}: {
  data: MaintenancePayload;
  timezone: string;
  now: number | null;
  busy: boolean;
  onSave: (input: SaveInput) => Promise<boolean>;
}) {
  const { state } = data;
  const back = now === null ? null : expectedBack(state.expectedBackAt, now, timezone);
  const extend = (minutes: number) => {
    if (now === null) return;
    const from = Math.max(now, state.expectedBackAt ? Date.parse(state.expectedBackAt) : now);
    void onSave({ enabled: true, message: state.message, expectedBackAt: new Date(from + minutes * 60_000).toISOString() });
  };

  if (!state.enabled) {
    return (
      <section aria-label="Current state" className="grid overflow-hidden rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] bg-[hsl(var(--e-surface))] sm:grid-cols-[1.1fr_1fr]">
        <div className="flex items-start gap-4 p-5">
          <span className={cn("flex h-12 w-12 shrink-0 items-center justify-center rounded-[var(--e-radius)]", toneNoticeClass("good"))}>
            <Home aria-hidden className="h-6 w-6" />
          </span>
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-[0.75rem] font-[600] tracking-[0.08em] text-[hsl(var(--e-muted-foreground))]">NOW</span>
            <b className="text-[1.375rem]">Open to everyone</b>
            <span className="text-[0.8125rem] text-[hsl(var(--e-text-secondary))]">{lastClosure(data.history, timezone)}</span>
          </div>
        </div>
        <WhileOnFacts />
      </section>
    );
  }

  const since = state.startedAt ? `Since ${clockTime(state.startedAt, timezone)}${state.startedByName ? ` by ${state.startedByName}` : ""}` : "On";
  const duration = now === null ? null : closedFor(state.startedAt, now);
  return (
    <section aria-label="Current state" className="grid overflow-hidden rounded-[var(--e-radius)] border border-[hsl(var(--e-band-problem-line))] bg-[hsl(var(--e-surface))] sm:grid-cols-[1.1fr_1fr]">
      <div className="flex min-w-0 flex-col">
        <div className={cn("flex flex-col gap-1 px-5 py-4", toneBandClass("problem"))}>
          <span className="text-[0.75rem] font-[600] tracking-[0.08em]">NOW</span>
          <b className="text-[1.375rem]">{state.enforcing ? "Closed to everyone else" : "Switched on, but not applying"}</b>
          <span className="text-[0.8125rem]">
            {state.enforcing ? `${since}${duration ? ` · ${duration}` : ""}` : "The Maintenance mode pilot is Off, so nobody is shut out."}
          </span>
        </div>
        <div className="flex flex-col gap-3 px-5 py-4 text-[0.8125rem]">
          <div className="flex flex-wrap justify-between gap-x-3 gap-y-1">
            <span className="text-[hsl(var(--e-text-secondary))]">Expected back</span>
            <b>{back ? `${back.time} · ${back.overdueMinutes > 1 ? `${back.overdueMinutes} min overdue` : back.relative}` : "Not said"}</b>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={cn(CHIP_CLASS, chipTone(false))} disabled={busy || now === null} onClick={() => extend(15)}>+15 min</button>
            <button type="button" className={cn(CHIP_CLASS, chipTone(false))} disabled={busy || now === null} onClick={() => extend(30)}>+30 min</button>
            <button
              type="button"
              className={cn(CHIP_CLASS, chipTone(false))}
              disabled={busy || !state.expectedBackAt}
              onClick={() => void onSave({ enabled: true, message: state.message, expectedBackAt: null })}
            >
              Don’t say
            </button>
          </div>
          <span className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">Changing it updates the page people are looking at within 30 seconds. It never opens the system by itself.</span>
          <EButton size="lg" className="mt-1 w-full sm:w-auto sm:self-start" disabled={busy} onClick={() => void onSave({ enabled: false, message: state.message })}>
            {busy ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : null} Open the system again
          </EButton>
        </div>
      </div>
      <WhileOnFacts />
    </section>
  );
}

function MessageField({
  id,
  value,
  disabled,
  onChange,
  note,
}: {
  id: string;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
  note: string;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-[0.8125rem] font-[550]">Message everyone else sees</label>
      <textarea id={id} className={TEXTAREA_CLASS} value={value} maxLength={MESSAGE_MAX} disabled={disabled} aria-describedby={`${id}-count`} onChange={(event) => onChange(event.target.value)} />
      <span id={`${id}-count`} className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">{value.trim().length} of {MESSAGE_MAX} characters · {note}</span>
    </div>
  );
}

function CloseForm({
  data,
  timezone,
  now,
  draft,
  setDraft,
  backChoice,
  setBackChoice,
  customBack,
  setCustomBack,
  saver,
}: {
  data: MaintenancePayload;
  timezone: string;
  now: number | null;
  draft: string;
  setDraft: (value: string) => void;
  backChoice: BackChoice;
  setBackChoice: (value: BackChoice) => void;
  customBack: string;
  setCustomBack: (value: string) => void;
  saver: ReturnType<typeof useMaintenanceSave>;
}) {
  const ids = React.useId();
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const { busy, error, setError, save } = saver;
  const activity = activityLine(data.activity);
  const minCustom = now === null ? undefined : formatInTimeZone(new Date(now), timezone, "yyyy-MM-dd'T'HH:mm");
  const backIso = now === null ? null : backChoiceIso(backChoice, customBack, now, timezone);
  const backProblem = backChoice === "custom" && (!backIso || (now !== null && Date.parse(backIso) <= now)) ? "Choose a time that is still ahead." : null;

  const openConfirm = () => {
    const problem = messageProblem(draft) ?? backProblem;
    if (problem) {
      setError(problem);
      return;
    }
    setError(null);
    setConfirmOpen(true);
  };

  const confirm = async () => {
    // The time is worked out again at the moment of closing, so "30 min" means 30 minutes from now.
    const at = backChoiceIso(backChoice, customBack, Date.now(), timezone);
    const ok = await save({ enabled: true, message: draft.trim(), expectedBackAt: at });
    if (ok) setConfirmOpen(false);
  };

  return (
    <ECard>
      <ECardBody className="space-y-5 pt-5">
        <h2 className="text-[1.0625rem] font-[650]">Close the system</h2>
        <div className="flex flex-col gap-2">
          <span id={`${ids}-presets`} className="text-[0.8125rem] font-[550]">Start from</span>
          <div role="group" aria-labelledby={`${ids}-presets`} className="flex flex-wrap gap-2">
            {PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                aria-pressed={draft.trim() === preset.text}
                disabled={busy}
                className={cn(CHIP_CLASS, "rounded-full", chipTone(draft.trim() === preset.text))}
                onClick={() => setDraft(preset.text)}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>
        <MessageField id={`${ids}-message`} value={draft} disabled={busy} onChange={setDraft} note="shown under “From the office”" />
        <fieldset className="flex flex-col gap-2" disabled={busy}>
          <legend className="pb-2 text-[0.8125rem] font-[550]">Expected back</legend>
          <div className="flex flex-wrap gap-2">
            {BACK_CHOICES.map((choice) => (
              <label key={String(choice.value)} className={cn(CHIP_CLASS, "cursor-pointer", backChoice === choice.value ? "border-[hsl(var(--e-primary))] bg-[hsl(var(--e-surface-raised))]" : "border-[hsl(var(--e-border))]")}>
                <input type="radio" name={`${ids}-back`} checked={backChoice === choice.value} onChange={() => setBackChoice(choice.value)} />
                {choice.label}
              </label>
            ))}
          </div>
          {backChoice === "custom" ? (
            <label className="flex flex-col gap-1 text-[0.8125rem]">
              <span>Time ({timezone.replace("_", " ")})</span>
              <input
                type="datetime-local"
                className="min-h-10 w-full max-w-[16rem] rounded-[var(--e-radius-sm)] border border-[hsl(var(--e-input))] bg-[hsl(var(--e-surface))] px-2.5 text-[16px] sm:text-[0.875rem]"
                min={minCustom}
                value={customBack}
                onChange={(event) => setCustomBack(event.target.value)}
              />
            </label>
          ) : null}
          <span className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">Shown as “around 3:30 pm”. It never turns maintenance off by itself.</span>
        </fieldset>
        <div className={cn("flex flex-col gap-1 rounded-[var(--e-radius)] px-4 py-3 text-[0.8125rem] leading-[1.5]", toneNoticeClass(activity.tone))}>
          <b>{activity.title}</b>
          <span>Those people see the page until you open the system again. What they haven’t sent stays on their phones.</span>
        </div>
        {!data.state.pilotOn ? (
          <EAlert tone="info">
            The Maintenance mode pilot is Off, so the system cannot be closed. <Link className="underline" href="/v2/admin/settings/pilots">Pilot features</Link>
          </EAlert>
        ) : null}
        {error && !confirmOpen ? <p role="alert" className="text-[0.8125rem] text-[hsl(var(--e-danger))]">{error}</p> : null}
        <div className="flex flex-wrap items-center gap-3 border-t border-[hsl(var(--e-border))] pt-4">
          <EButton variant="danger" size="lg" className="w-full sm:w-auto" disabled={busy || !data.state.pilotOn} onClick={openConfirm}>
            Close the system now…
          </EButton>
          <span className="text-[0.8125rem] text-[hsl(var(--e-text-secondary))]">Asks once more before anything changes.</span>
        </div>
        <EConfirmDialog
          open={confirmOpen}
          onClose={() => {
            if (!busy) setConfirmOpen(false);
          }}
          tier="destructive"
          title="Close the system now?"
          confirmLabel="Close the system"
          busy={busy}
          error={confirmOpen ? error : null}
          onConfirm={confirm}
        >
          <ul className="list-disc space-y-1.5 pl-5 text-[0.875rem] leading-[1.45]">
            <li>Everyone except administrators sees the maintenance page within seconds.</li>
            <li>{data.activity ? activity.title.replace("Right now: ", "Right now there are ") : activity.title} Unsent work stays on their phones.</li>
            <li>
              Message: “{draft.trim().length > 60 ? `${draft.trim().slice(0, 60)}…` : draft.trim()}”
              {backIso && now !== null ? ` · back around ${clockTime(backIso, timezone)}` : ""}.
            </li>
          </ul>
        </EConfirmDialog>
      </ECardBody>
    </ECard>
  );
}

function MessageCard({ data, draft, setDraft, saver }: { data: MaintenancePayload; draft: string; setDraft: (value: string) => void; saver: ReturnType<typeof useMaintenanceSave> }) {
  const ids = React.useId();
  const { busy, error, setError, save } = saver;
  const changed = draft.trim() !== data.state.message;
  const saveMessage = () => {
    const problem = messageProblem(draft);
    if (problem) {
      setError(problem);
      return;
    }
    void save({ enabled: true, message: draft.trim() });
  };
  return (
    <ECard>
      <ECardBody className="space-y-3 pt-5">
        <MessageField id={`${ids}-message`} value={draft} disabled={busy} onChange={setDraft} note={changed ? "not saved yet" : "saved"} />
        {error ? <p role="alert" className="text-[0.8125rem] text-[hsl(var(--e-danger))]">{error}</p> : null}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <a className="text-[0.8125rem] text-[hsl(var(--e-primary))] underline" href="/system-maintenance" target="_blank" rel="noreferrer">Preview the page</a>
          <EButton size="sm" variant="outline" disabled={busy || !changed} onClick={saveMessage}>
            {busy ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : null} Save message
          </EButton>
        </div>
      </ECardBody>
    </ECard>
  );
}

function historyDetail(row: HistoryRow, timezone: string): string {
  if (row.action === "SYSTEM_MAINTENANCE_OFF") return row.closedMinutes !== null ? `closed for ${row.closedMinutes} minute${row.closedMinutes === 1 ? "" : "s"}` : "";
  const back = row.expectedBackAt ? `back around ${clockTime(row.expectedBackAt, timezone)}` : null;
  if (row.action === "SYSTEM_MAINTENANCE_EXPECTED_BACK") return back ?? "no time given";
  return [row.message ? `“${row.message}”` : null, back].filter(Boolean).join(" · ");
}

function History({ rows, timezone }: { rows: HistoryRow[]; timezone: string }) {
  return (
    <ECard>
      <ECardBody className="space-y-2 pt-5">
        <h2 className="text-[1.0625rem] font-[650]">History</h2>
        {rows.length === 0 ? (
          <p className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">No changes yet.</p>
        ) : (
          <ol className="divide-y divide-[hsl(var(--e-border))]">
            {rows.map((row) => {
              const detail = historyDetail(row, timezone);
              return (
                <li key={row.id} className="grid gap-x-3 gap-y-0.5 py-2.5 text-[0.8125rem] sm:grid-cols-[9.5rem_11rem_minmax(0,1fr)]">
                  <span className="text-[hsl(var(--e-text-secondary))]">{dayTime(row.at, timezone)}</span>
                  <b>{ACTION_LABELS[row.action] ?? row.action}</b>
                  <span className="[overflow-wrap:anywhere]">{row.byName}{detail ? ` · ${detail}` : ""}</span>
                </li>
              );
            })}
          </ol>
        )}
      </ECardBody>
    </ECard>
  );
}

function MaintenanceWorkspace({ data, timezone, onSaved }: { data: MaintenancePayload; timezone: string; onSaved: (data: MaintenancePayload) => void }) {
  const now = useNow();
  const [draft, setDraft] = React.useState(data.state.message);
  const [backChoice, setBackChoice] = React.useState<BackChoice>(30);
  const [customBack, setCustomBack] = React.useState("");
  const handleSaved = React.useCallback(
    (next: MaintenancePayload) => {
      onSaved(next);
      setDraft(next.state.message);
    },
    [onSaved],
  );
  const saver = useMaintenanceSave(handleSaved);
  const { state } = data;
  const previewBack =
    now === null ? null : state.enabled ? expectedBack(state.expectedBackAt, now, timezone) : expectedBack(backChoiceIso(backChoice, customBack, now, timezone), now, timezone);

  return (
    <div className="space-y-5">
      <NowCard data={data} timezone={timezone} now={now} busy={saver.busy} onSave={saver.save} />
      {state.enabled && saver.error ? <p role="alert" className="text-[0.8125rem] text-[hsl(var(--e-danger))]">{saver.error}</p> : null}
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-4">
          {state.enabled ? (
            <MessageCard data={data} draft={draft} setDraft={setDraft} saver={saver} />
          ) : (
            <CloseForm
              data={data}
              timezone={timezone}
              now={now}
              draft={draft}
              setDraft={setDraft}
              backChoice={backChoice}
              setBackChoice={setBackChoice}
              customBack={customBack}
              setCustomBack={setCustomBack}
              saver={saver}
            />
          )}
          {!state.enabled ? (
            <a className="inline-block text-[0.8125rem] text-[hsl(var(--e-primary))] underline lg:hidden" href="/system-maintenance?preview=1" target="_blank" rel="noreferrer">Preview the page</a>
          ) : null}
        </div>
        <aside aria-label="What they’ll see" className="hidden flex-col gap-2.5 lg:sticky lg:top-6 lg:flex">
          <span className="text-[0.75rem] font-[600] tracking-[0.08em] text-[hsl(var(--e-muted-foreground))]">WHAT THEY’LL SEE</span>
          <MaintenancePreview message={draft.trim()} back={previewBack} />
          <a className="text-[0.8125rem] text-[hsl(var(--e-primary))] underline" href={state.enabled ? "/system-maintenance" : "/system-maintenance?preview=1"} target="_blank" rel="noreferrer">
            Open the full page in a new tab
          </a>
        </aside>
      </div>
      <History rows={data.history} timezone={timezone} />
    </div>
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

  const onSaved = React.useCallback((data: MaintenancePayload) => setState({ status: "ready", data }), []);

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
  return <MaintenanceWorkspace data={state.data} timezone={timezone} onSaved={onSaved} />;
}

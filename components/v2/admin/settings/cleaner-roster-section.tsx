"use client";

// Per-cleaner permission rosters (Settings › Accountability): which cleaners
// may use an option that other cleaners do not get. Each roster is one string
// array in the app settings, saved through the same partial
// PATCH /api/admin/settings as every other section. The server re-reads the
// list on every request; this screen only edits it.

import { useEffect, useState, type ReactNode } from "react";
import { EButton, ECard } from "@/components/v2/ui/primitives";
import { ESaveStatus, ESectionHeading, EToggle, useSaveStatus } from "./estate-form";

/** App settings keys that hold a list of cleaner ids. */
export type CleanerRosterKey =
  | "noPhotoExemptCleanerIds"
  | "selectAllAllowedCleanerIds"
  | "clockOutWithoutFormAllowedCleanerIds";

type CleanerRow = { id: string; name: string | null; email: string };

type LoadState =
  | { kind: "loading" }
  | { kind: "failed" }
  | { kind: "ready"; cleaners: CleanerRow[] };

function toCleanerRows(body: unknown): CleanerRow[] | null {
  const rows = Array.isArray(body) ? body : (body as { users?: unknown } | null)?.users;
  if (!Array.isArray(rows)) return null;
  return rows.map((row: any) => ({
    id: String(row.id),
    name: row.name ?? null,
    email: String(row.email ?? ""),
  }));
}

export function CleanerRosterSection({
  settingKey,
  initial,
  readOnly,
  icon,
  title,
  description,
  saveLabel,
  savedMessage,
}: {
  settingKey: CleanerRosterKey;
  initial: string[];
  readOnly: boolean;
  icon: ReactNode;
  title: string;
  description: string;
  saveLabel: string;
  savedMessage: string;
}) {
  const [load, setLoad] = useState<LoadState>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(() => new Set(initial));
  const [saving, setSaving] = useState(false);
  const { status, flash } = useSaveStatus();

  useEffect(() => {
    const controller = new AbortController();
    setLoad({ kind: "loading" });
    fetch("/api/admin/users?role=CLEANER", { cache: "no-store", signal: controller.signal })
      .then(async (res) => {
        const body = await res.json().catch(() => null);
        if (controller.signal.aborted) return;
        const cleaners = res.ok ? toCleanerRows(body) : null;
        setLoad(cleaners ? { kind: "ready", cleaners } : { kind: "failed" });
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoad({ kind: "failed" });
      });
    return () => controller.abort();
  }, [attempt]);

  function toggle(id: string, on: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  async function save() {
    if (readOnly) return;
    setSaving(true);
    try {
      const res = await fetch("/api/admin/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [settingKey]: Array.from(selected) }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        flash("error", body.error ?? "Could not save the list. Your choices are kept; try again.");
        return;
      }
      flash("saved", savedMessage);
    } catch {
      flash("error", "Could not save the list. Your choices are kept; try again.");
    } finally {
      setSaving(false);
    }
  }

  const muted = "mt-3 text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]";

  return (
    <ECard className="p-5">
      <ESectionHeading
        eyebrow={
          <span className="inline-flex items-center gap-1.5">
            {icon} Cleaner permissions
          </span>
        }
        title={title}
        description={description}
      />
      {load.kind === "loading" ? (
        <p className={muted}>Loading cleaners…</p>
      ) : load.kind === "failed" ? (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <p role="alert" className="text-[0.8125rem] text-[hsl(var(--e-danger))]">
            The cleaner list could not be loaded. The saved list is unchanged.
          </p>
          <EButton size="sm" variant="outline" onClick={() => setAttempt((value) => value + 1)}>
            Try again
          </EButton>
        </div>
      ) : load.cleaners.length === 0 ? (
        <p className={muted}>No active cleaners found.</p>
      ) : (
        <div className="mt-3 divide-y divide-[hsl(var(--e-border))]">
          {load.cleaners.map((cleaner) => (
            <div key={cleaner.id} className="flex items-center justify-between gap-3 py-2.5">
              <div className="min-w-0">
                <p className="truncate text-[0.875rem] font-[550]">{cleaner.name ?? cleaner.email}</p>
                {cleaner.name ? (
                  <p className="truncate text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">{cleaner.email}</p>
                ) : null}
              </div>
              <EToggle
                checked={selected.has(cleaner.id)}
                disabled={readOnly || saving}
                onChange={(on: boolean) => toggle(cleaner.id, on)}
                ariaLabel={`${title}: ${cleaner.name ?? cleaner.email}`}
              />
            </div>
          ))}
        </div>
      )}
      <div className="mt-4 flex items-center justify-end gap-3">
        <ESaveStatus status={status} />
        <EButton size="sm" onClick={() => void save()} disabled={readOnly || saving || load.kind !== "ready"}>
          {saving ? "Saving…" : saveLabel}
        </EButton>
      </div>
    </ECard>
  );
}

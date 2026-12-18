"use client";

/**
 * A cleaner's job form permissions on their profile (2026-12-18): Select all
 * on checklists, clocking out before the form is finished, and the "No photo
 * taken" exemption. The same lists as Settings › Accountability; a switch here
 * changes only this cleaner's entry. Administrators change them; operations
 * managers see them.
 */
import * as React from "react";
import Link from "next/link";
import { EToggle } from "@/components/v2/admin/settings/estate-form";
import { EToneNotice } from "@/components/v2/ui/tone-band";
import {
  CLEANER_JOB_PERMISSION_KEYS,
  CLEANER_JOB_PERMISSIONS,
  type CleanerJobPermissionKey,
  type CleanerJobPermissionState,
} from "@/lib/accounts/cleaner-job-permission-types";

type LoadState =
  | { kind: "loading" }
  | { kind: "failed"; message: string }
  | { kind: "ready"; permissions: CleanerJobPermissionState; canEdit: boolean };

type ResponseBody = { permissions?: CleanerJobPermissionState; canEdit?: boolean; error?: string };

function readBody(body: ResponseBody | null): { permissions: CleanerJobPermissionState; canEdit: boolean } | null {
  const permissions = body?.permissions;
  if (!permissions || CLEANER_JOB_PERMISSION_KEYS.some((key) => typeof permissions[key] !== "boolean")) return null;
  return { permissions, canEdit: body?.canEdit === true };
}

export function JobPermissionsSection({ userId }: { userId: string }) {
  const [load, setLoad] = React.useState<LoadState>({ kind: "loading" });
  const [attempt, setAttempt] = React.useState(0);
  const [saving, setSaving] = React.useState<CleanerJobPermissionKey | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [savedKey, setSavedKey] = React.useState<CleanerJobPermissionKey | null>(null);

  // A different person resets everything; a late answer for the previous person is dropped.
  React.useEffect(() => {
    const controller = new AbortController();
    setLoad({ kind: "loading" });
    setSaving(null);
    setError(null);
    setSavedKey(null);
    // Started inside a promise so any failure to start lands in the failed state.
    Promise.resolve()
      .then(() => fetch(`/api/admin/accounts/users/${encodeURIComponent(userId)}/job-permissions`, { cache: "no-store", signal: controller.signal }))
      .then(async (response) => {
        const body = (await response.json().catch(() => null)) as ResponseBody | null;
        if (controller.signal.aborted) return;
        const parsed = response.ok ? readBody(body) : null;
        setLoad(parsed ? { kind: "ready", ...parsed } : { kind: "failed", message: body?.error ?? "Could not load the job form permissions." });
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoad({ kind: "failed", message: "Could not load the job form permissions." });
      });
    return () => controller.abort();
  }, [userId, attempt]);

  async function change(key: CleanerJobPermissionKey, allowed: boolean) {
    if (load.kind !== "ready" || saving) return;
    setSaving(key);
    setError(null);
    setSavedKey(null);
    try {
      const response = await fetch(`/api/admin/accounts/users/${encodeURIComponent(userId)}/job-permissions`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ permission: key, allowed }),
      });
      const body = (await response.json().catch(() => null)) as ResponseBody | null;
      const parsed = response.ok ? readBody(body) : null;
      if (!parsed) throw new Error(body?.error ?? "Not saved. Try again.");
      setLoad({ kind: "ready", ...parsed });
      setSavedKey(key);
    } catch (failure) {
      setError(`${CLEANER_JOB_PERMISSIONS[key].title}: ${failure instanceof Error ? failure.message : "Not saved. Try again."}`);
    } finally {
      setSaving(null);
    }
  }

  return (
    <section aria-labelledby={`job-permissions-${userId}`} className="flex flex-col gap-2 rounded-[10px] border border-[hsl(var(--e-border))] px-3 py-2.5">
      <h3 id={`job-permissions-${userId}`} className="text-[0.65625rem] font-[600] uppercase tracking-[0.1em] text-[hsl(var(--e-gold-ink))]">Job form permissions</h3>
      {load.kind === "loading" ? <p className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">Loading job form permissions…</p> : null}
      {load.kind === "failed" ? (
        <div className="flex flex-wrap items-center gap-2 text-[0.8125rem]">
          <span className="text-[hsl(var(--e-danger))]">{load.message}</span>
          <button type="button" className="min-h-11 underline" onClick={() => setAttempt((value) => value + 1)}>Try again</button>
        </div>
      ) : null}
      {load.kind === "ready" ? (
        <>
          <ul className="flex flex-col gap-3">
            {CLEANER_JOB_PERMISSION_KEYS.map((key) => (
              <li key={key}>
                <EToggle
                  checked={load.permissions[key]}
                  disabled={!load.canEdit || saving !== null}
                  onChange={(next) => void change(key, next)}
                  label={CLEANER_JOB_PERMISSIONS[key].title}
                  description={
                    saving === key ? "Saving…" : savedKey === key ? `Saved. ${CLEANER_JOB_PERMISSIONS[key].description}` : CLEANER_JOB_PERMISSIONS[key].description
                  }
                />
              </li>
            ))}
          </ul>
          {error ? <EToneNotice tone="problem">{error}</EToneNotice> : null}
          <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
            {load.canEdit ? "Changes apply from the cleaner's next job form load." : "Only an administrator can change these."}{" "}
            All cleaners at once: <Link className="underline" href="/v2/admin/settings?tab=accountability">Settings › Accountability</Link>.
          </p>
        </>
      ) : null}
    </section>
  );
}

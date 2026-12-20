"use client";

/**
 * Settings › Cupboard types (build brief feature 1, 2026-12-20). Saved stock
 * cupboards with their outside size and levels from the top, reused by many
 * properties. "Split height equally" shares the height over the levels.
 * Reads GET /api/admin/cupboard-types (obsolete reads aborted); creates with
 * POST and edits with PATCH (refused when someone else changed it first).
 * The form keeps its draft after a failed save and is frozen while saving.
 */
import * as React from "react";
import Link from "next/link";
import { Loader2, Plus, Trash2 } from "lucide-react";
import { EAlert, EButton, ECard, ECardBody } from "@/components/v2/ui/primitives";
import { EPill } from "@/components/v2/ui/pill";
import { MAX_CUPBOARD_LEVELS, formatCount, splitHeightEqually, type CupboardTypeShape } from "@/lib/inventory/cupboard";

type TypeSummary = CupboardTypeShape & { propertyCount: number; updatedAt: string };
type Payload = { types: TypeSummary[]; pilotOn: boolean };
type LoadState = { status: "loading" } | { status: "failed"; message: string } | { status: "ready"; data: Payload };

type LevelDraft = { key: string; id?: string; name: string; heightCm: string };
type TypeDraft = { id: string | null; updatedAt: string | null; name: string; widthCm: string; depthCm: string; heightCm: string; levels: LevelDraft[] };

const INPUT =
  "h-10 w-full rounded-[var(--e-radius-sm)] border border-[hsl(var(--e-input))] bg-[hsl(var(--e-surface))] px-2.5 text-[16px] sm:text-[0.8125rem] " +
  "focus:outline-none focus:ring-2 focus:ring-[hsl(var(--e-ring))] disabled:opacity-60";

let keySeed = 0;
const nextKey = () => `level-${(keySeed += 1)}`;

/** The owner's cupboard (brief, 20 Dec 2026): IKEA KLEPPSTAD, four equal levels. Only a starting draft. */
function newDraft(): TypeDraft {
  return {
    id: null,
    updatedAt: null,
    name: "",
    widthCm: "79",
    depthCm: "55",
    heightCm: "176",
    levels: splitHeightEqually(4, 176).map((height, index) => ({ key: nextKey(), name: `Level ${index + 1}`, heightCm: String(height) })),
  };
}

function draftOf(type: TypeSummary): TypeDraft {
  return {
    id: type.id,
    updatedAt: type.updatedAt,
    name: type.name,
    widthCm: String(type.widthCm),
    depthCm: String(type.depthCm),
    heightCm: String(type.heightCm),
    levels: type.levels.map((level) => ({ key: nextKey(), id: level.id, name: level.name, heightCm: String(level.heightCm) })),
  };
}

function numberOrNull(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : null;
}

/** What the form would send, or the first problem in words. */
function readDraft(draft: TypeDraft): { body: Record<string, unknown> } | { problem: string } {
  const name = draft.name.trim();
  if (!name) return { problem: "Name the cupboard type." };
  const width = numberOrNull(draft.widthCm);
  const depth = numberOrNull(draft.depthCm);
  const height = numberOrNull(draft.heightCm);
  if (!width || !depth || !height || width <= 0 || depth <= 0 || height <= 0) return { problem: "Enter the width, depth and height in centimetres." };
  const levels: Array<{ id?: string; name: string; heightCm: number }> = [];
  for (let index = 0; index < draft.levels.length; index += 1) {
    const level = draft.levels[index];
    const levelHeight = numberOrNull(level.heightCm);
    if (!level.name.trim()) return { problem: `Name level ${index + 1}.` };
    if (!levelHeight || levelHeight <= 0) return { problem: `Enter the height of level ${index + 1}.` };
    levels.push({ ...(level.id ? { id: level.id } : {}), name: level.name.trim(), heightCm: levelHeight });
  }
  if (levels.length === 0) return { problem: "Add at least one level." };
  return { body: { name, widthCm: width, depthCm: depth, heightCm: height, levels } };
}

function TypeForm({
  initial,
  canEdit,
  onSaved,
  onCancel,
}: {
  initial: TypeDraft;
  canEdit: boolean;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = React.useState<TypeDraft>(initial);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const ids = React.useId();
  const removedPlaced = initial.levels.filter((level) => level.id && !draft.levels.some((kept) => kept.id === level.id));

  function setLevelCount(text: string) {
    const count = Math.max(1, Math.min(MAX_CUPBOARD_LEVELS, Math.round(Number(text) || 1)));
    setDraft((current) => {
      const levels = current.levels.slice(0, count);
      while (levels.length < count) levels.push({ key: nextKey(), name: `Level ${levels.length + 1}`, heightCm: "" });
      return { ...current, levels };
    });
  }

  function splitEqually() {
    const height = numberOrNull(draft.heightCm);
    if (!height || height <= 0) {
      setError("Enter the cupboard's height first.");
      return;
    }
    setError(null);
    const heights = splitHeightEqually(draft.levels.length, height);
    setDraft((current) => ({ ...current, levels: current.levels.map((level, index) => ({ ...level, heightCm: String(heights[index]) })) }));
  }

  async function save() {
    const read = readDraft(draft);
    if ("problem" in read) {
      setError(read.problem);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(draft.id ? `/api/admin/cupboard-types/${draft.id}` : "/api/admin/cupboard-types", {
        method: draft.id ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draft.id ? { expectedUpdatedAt: draft.updatedAt, type: read.body } : read.body),
      });
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) {
        setError(body?.error ?? "Not saved. Your changes are still here.");
        return;
      }
      onSaved();
    } catch {
      setError("No connection. Not saved; your changes are still here.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <ECard>
      <ECardBody className="space-y-3 pt-5">
        <h2 className="text-[1rem] font-[650]">{draft.id ? `Edit ${initial.name}` : "New cupboard type"}</h2>
        <fieldset disabled={busy || !canEdit} className="space-y-3">
          <div className="space-y-1">
            <label htmlFor={`${ids}-name`} className="text-[0.75rem] font-[550]">Name</label>
            <input id={`${ids}-name`} className={INPUT} value={draft.name} placeholder="IKEA KLEPPSTAD, 2 doors" onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
          </div>
          <div className="grid grid-cols-3 gap-2">
            {([
              ["widthCm", "Width, cm"],
              ["depthCm", "Depth, cm"],
              ["heightCm", "Height, cm"],
            ] as const).map(([field, label]) => (
              <div key={field} className="min-w-0 space-y-1">
                <label htmlFor={`${ids}-${field}`} className="text-[0.75rem] font-[550]">{label}</label>
                <input id={`${ids}-${field}`} inputMode="decimal" className={INPUT} value={draft[field]} onChange={(event) => setDraft({ ...draft, [field]: event.target.value })} />
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <div className="w-24 space-y-1">
              <label htmlFor={`${ids}-count`} className="text-[0.75rem] font-[550]">Levels</label>
              <input id={`${ids}-count`} type="number" min={1} max={MAX_CUPBOARD_LEVELS} className={INPUT} value={draft.levels.length} onChange={(event) => setLevelCount(event.target.value)} />
            </div>
            <EButton type="button" size="sm" variant="outline" onClick={splitEqually}>Split height equally</EButton>
          </div>
          <ol className="space-y-2" aria-label="Levels from the top">
            {draft.levels.map((level, index) => (
              <li key={level.key} className="flex items-end gap-2">
                <div className="min-w-0 flex-1 space-y-1">
                  <label htmlFor={`${ids}-ln-${level.key}`} className="text-[0.75rem] font-[550]">Level {index + 1} name</label>
                  <input
                    id={`${ids}-ln-${level.key}`}
                    className={INPUT}
                    value={level.name}
                    onChange={(event) => setDraft({ ...draft, levels: draft.levels.map((item) => (item.key === level.key ? { ...item, name: event.target.value } : item)) })}
                  />
                </div>
                <div className="w-24 space-y-1">
                  <label htmlFor={`${ids}-lh-${level.key}`} className="text-[0.75rem] font-[550]">Height, cm</label>
                  <input
                    id={`${ids}-lh-${level.key}`}
                    inputMode="decimal"
                    className={INPUT}
                    value={level.heightCm}
                    onChange={(event) => setDraft({ ...draft, levels: draft.levels.map((item) => (item.key === level.key ? { ...item, heightCm: event.target.value } : item)) })}
                  />
                </div>
                <EButton
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label={`Remove level ${index + 1}`}
                  disabled={draft.levels.length <= 1}
                  onClick={() => setDraft({ ...draft, levels: draft.levels.filter((item) => item.key !== level.key) })}
                >
                  <Trash2 aria-hidden className="h-4 w-4" />
                </EButton>
              </li>
            ))}
          </ol>
        </fieldset>
        {removedPlaced.length > 0 ? (
          <EAlert tone="warning">Items on a removed level become “not placed” at every property using this type, until someone places them again.</EAlert>
        ) : null}
        {initial.id ? <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">Changing a cupboard type changes it for every property that uses it.</p> : null}
        {error ? <p role="alert" className="text-[0.8125rem] text-[hsl(var(--e-danger))]">{error}</p> : null}
        <div className="flex flex-wrap gap-2">
          {canEdit ? (
            <EButton size="sm" variant="gold" disabled={busy} onClick={() => void save()}>
              {busy ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : null} Save
            </EButton>
          ) : null}
          <EButton size="sm" variant="outline" disabled={busy} onClick={onCancel}>Close</EButton>
        </div>
      </ECardBody>
    </ECard>
  );
}

function TypeCard({ type, canEdit, onEdit, onChanged }: { type: TypeSummary; canEdit: boolean; onEdit: () => void; onChanged: () => void }) {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  async function setActive(isActive: boolean) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/cupboard-types/${type.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ isActive }) });
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) {
        setError(body?.error ?? "Not changed.");
        return;
      }
      onChanged();
    } catch {
      setError("No connection. Not changed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <li>
      <ECard>
        <ECardBody className="space-y-2 pt-5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <h2 className="min-w-0 text-[1rem] font-[650] [overflow-wrap:anywhere]">{type.name}</h2>
            <EPill tone={type.isActive ? "ok" : "neutral"}>{type.isActive ? "In use" : "Archived"}</EPill>
          </div>
          <p className="e-tnum text-[0.8125rem]">
            {formatCount(type.widthCm)} × {formatCount(type.depthCm)} × {formatCount(type.heightCm)} cm · {type.levels.length} {type.levels.length === 1 ? "level" : "levels"} (
            {type.levels.map((level) => `${formatCount(level.heightCm)} cm`).join(", ")})
          </p>
          <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
            {type.propertyCount === 0 ? "No property uses it yet." : `Used by ${type.propertyCount} ${type.propertyCount === 1 ? "property" : "properties"}.`}
          </p>
          {error ? <p role="alert" className="text-[0.8125rem] text-[hsl(var(--e-danger))]">{error}</p> : null}
          <div className="flex flex-wrap gap-2">
            <EButton size="sm" variant="outline" onClick={onEdit}>{canEdit ? "Edit" : "View"}</EButton>
            {canEdit ? (
              <EButton size="sm" variant="ghost" disabled={busy} onClick={() => void setActive(!type.isActive)}>
                {type.isActive ? "Archive" : "Bring back"}
              </EButton>
            ) : null}
          </div>
        </ECardBody>
      </ECard>
    </li>
  );
}

export function CupboardTypesSettings() {
  const [state, setState] = React.useState<LoadState>({ status: "loading" });
  const [editing, setEditing] = React.useState<TypeDraft | null>(null);
  const controllerRef = React.useRef<AbortController | null>(null);

  const load = React.useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    try {
      const res = await fetch("/api/admin/cupboard-types", { cache: "no-store", signal: controller.signal });
      const body = (await res.json().catch(() => null)) as (Payload & { error?: string }) | null;
      if (controller.signal.aborted) return;
      if (!res.ok || !body?.types) {
        setState({ status: "failed", message: body?.error ?? "Could not load cupboard types." });
        return;
      }
      setState({ status: "ready", data: body });
    } catch {
      if (controller.signal.aborted) return;
      setState({ status: "failed", message: "No connection. Could not load cupboard types." });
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
  const { types, pilotOn } = state.data;
  return (
    <div className="space-y-4">
      {!pilotOn ? (
        <EAlert tone="info">
          The Cupboard view pilot is off for you, so cupboard types can be looked at but not changed.{" "}
          <Link className="underline" href="/v2/admin/settings/pilots">Pilot features</Link>
        </EAlert>
      ) : null}
      {editing ? (
        <TypeForm
          key={editing.id ?? "new"}
          initial={editing}
          canEdit={pilotOn}
          onCancel={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void load();
          }}
        />
      ) : pilotOn ? (
        <EButton size="sm" variant="gold" onClick={() => setEditing(newDraft())}>
          <Plus aria-hidden className="h-4 w-4" /> Add a cupboard type
        </EButton>
      ) : null}
      {types.length === 0 ? (
        <p className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">No cupboard types yet.</p>
      ) : (
        <ul className="grid gap-3 lg:grid-cols-2" aria-label="Cupboard types">
          {types.map((type) => (
            <TypeCard key={type.id} type={type} canEdit={pilotOn} onEdit={() => setEditing(draftOf(type))} onChanged={() => void load()} />
          ))}
        </ul>
      )}
    </div>
  );
}

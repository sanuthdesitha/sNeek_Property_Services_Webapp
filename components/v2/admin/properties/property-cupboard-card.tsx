"use client";

/**
 * Property › Stock › Cupboard (build brief feature 1, 2026-12-20), shown only
 * while the Cupboard view pilot applies. Choose the property's cupboard type,
 * see the front-on drawing with on hand against maximum, tap an item to see it
 * and correct its counts (through the existing set-levels route) or move it,
 * and arrange every item's level and order. Reads GET and saves PUT
 * /api/admin/properties/:id/cupboard; obsolete reads are aborted and drafts
 * survive a failed save. The parent remounts this card per property.
 */
import * as React from "react";
import Link from "next/link";
import { ChevronDown, Loader2 } from "lucide-react";
import { EAlert, EButton, ECard, ECardBody } from "@/components/v2/ui/primitives";
import { CupboardDrawing, CupboardSummary, tileNeedText } from "@/components/v2/shared/cupboard-drawing";
import { cn } from "@/lib/utils";
import { toneBandClass } from "@/components/v2/ui/tone-band";
import { formatCount, type CupboardStockRow, type CupboardTile, type CupboardTypeShape, type CupboardView, type StockStatus } from "@/lib/inventory/cupboard";

type CupboardData = { propertyId: string; cupboardTypeId: string | null; rows: CupboardStockRow[]; view: CupboardView | null };
type Payload = { pilotOn: false } | { pilotOn: true; cupboard: CupboardData; types: CupboardTypeShape[] };
type LoadState = { status: "loading" } | { status: "failed"; message: string } | { status: "ready"; data: Payload };

type PlacementDraft = { levelId: string; order: string };
type CountDraft = { onHand: string; parLevel: string; reorderThreshold: string };

const INPUT =
  "h-10 w-full rounded-[var(--e-radius-sm)] border border-[hsl(var(--e-input))] bg-[hsl(var(--e-surface))] px-2.5 text-[16px] sm:text-[0.8125rem] " +
  "focus:outline-none focus:ring-2 focus:ring-[hsl(var(--e-ring))] disabled:opacity-60";

const STATUS_LABEL: Record<StockStatus, string> = { ok: "In stock", low: "Low", out: "Out" };

/** Title band of the selected item: the status tint, never a coloured side line. */
const DETAIL_BAND: Record<StockStatus, string> = {
  ok: "border-b border-[hsl(var(--e-border))] bg-[hsl(var(--e-surface-raised))]",
  low: toneBandClass("attention"),
  out: toneBandClass("problem"),
};

/** Order as people count it: 1 is the left spot (A). */
const ORDER_RULE = "Order is a whole number: 1 is the left spot (A).";

function placementOf(row: CupboardStockRow): PlacementDraft {
  return { levelId: row.cupboardLevelId ?? "", order: row.cupboardOrder === null ? "" : String(row.cupboardOrder) };
}

function countsOf(row: CupboardStockRow): CountDraft {
  return { onHand: String(row.onHand), parLevel: String(row.parLevel), reorderThreshold: String(row.reorderThreshold) };
}

/** A whole number of at least 0, or null when blank or not a number. */
function wholeOrNull(text: string): number | null {
  if (!text.trim()) return null;
  const value = Number(text);
  return Number.isInteger(value) && value >= 0 ? value : null;
}

function countOrNull(text: string): number | null {
  if (!text.trim()) return null;
  const value = Number(text);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

async function readJson<T>(res: Response): Promise<(T & { error?: string }) | null> {
  return (await res.json().catch(() => null)) as (T & { error?: string }) | null;
}

function ItemDetail({
  tile,
  type,
  propertyId,
  busy,
  onBusy,
  onSaved,
}: {
  tile: CupboardTile;
  type: CupboardTypeShape;
  propertyId: string;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  onSaved: (payload: Payload | null, countsOfItemId?: string) => void;
}) {
  const [counts, setCounts] = React.useState<CountDraft>(() => countsOf(tile));
  const [place, setPlace] = React.useState<PlacementDraft>(() => placementOf(tile));
  const [error, setError] = React.useState<string | null>(null);
  const ids = React.useId();

  async function saveCounts() {
    const onHand = countOrNull(counts.onHand);
    const parLevel = countOrNull(counts.parLevel);
    const reorderThreshold = countOrNull(counts.reorderThreshold);
    if (onHand === null || parLevel === null || reorderThreshold === null) {
      setError("Enter on hand, should hold and reorder level as numbers of 0 or more.");
      return;
    }
    onBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/inventory/property/${propertyId}/set-levels`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ levels: [{ itemId: tile.itemId, onHand, parLevel, reorderThreshold }] }),
      });
      const body = await readJson<{ ok: boolean }>(res);
      if (!res.ok) {
        setError(body?.error ?? "Counts not saved. Your numbers are still here.");
        return;
      }
      onSaved(null, tile.itemId);
    } catch {
      setError("No connection. Counts not saved; your numbers are still here.");
    } finally {
      onBusy(false);
    }
  }

  async function savePlace() {
    const order = place.levelId ? wholeOrNull(place.order) : null;
    if (place.levelId && place.order.trim() && order === null) {
      setError(ORDER_RULE);
      return;
    }
    onBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/properties/${propertyId}/cupboard`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cupboardTypeId: type.id, placements: [{ propertyStockId: tile.propertyStockId, cupboardLevelId: place.levelId || null, cupboardOrder: order }] }),
      });
      const body = await readJson<Payload>(res);
      if (!res.ok || !body) {
        setError(body?.error ?? "Not moved. Your choice is still here.");
        return;
      }
      onSaved(body);
    } catch {
      setError("No connection. Not moved; your choice is still here.");
    } finally {
      onBusy(false);
    }
  }

  return (
    <section aria-label={`${tile.name} details`} className="self-start overflow-hidden rounded-[var(--e-radius)] border border-[hsl(var(--e-border))]">
      <div className={cn("flex items-center justify-between gap-2 px-3 py-2 text-[0.8125rem]", DETAIL_BAND[tile.status])}>
        <h3 className="min-w-0 font-[650] [overflow-wrap:anywhere]">{tile.spot ? `${tile.spot} · ` : ""}{tile.name}</h3>
        <span className="shrink-0">{STATUS_LABEL[tile.status]}</span>
      </div>
      <div className="space-y-3 p-3">
      <p className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">{tileNeedText(tile)}</p>
      <fieldset disabled={busy} className="grid grid-cols-3 gap-2">
        <legend className="mb-1 text-[0.75rem] font-[550]">Counts ({tile.unit})</legend>
        {([
          ["onHand", "On hand"],
          ["parLevel", "Should hold"],
          ["reorderThreshold", "Reorder at"],
        ] as const).map(([field, label]) => (
          <div key={field} className="min-w-0 space-y-1">
            <label htmlFor={`${ids}-${field}`} className="text-[0.75rem]">{label}</label>
            <input id={`${ids}-${field}`} type="number" min={0} inputMode="decimal" className={INPUT} value={counts[field]} onChange={(event) => setCounts({ ...counts, [field]: event.target.value })} />
          </div>
        ))}
      </fieldset>
      <EButton size="sm" variant="outline" disabled={busy} onClick={() => void saveCounts()}>Save counts</EButton>
      <fieldset disabled={busy} className="grid grid-cols-[minmax(0,1fr)_6rem] gap-2">
        <legend className="mb-1 text-[0.75rem] font-[550]">Place in the cupboard</legend>
        <div className="space-y-1">
          <label htmlFor={`${ids}-level`} className="text-[0.75rem]">Level</label>
          <select id={`${ids}-level`} className={INPUT} value={place.levelId} onChange={(event) => setPlace({ ...place, levelId: event.target.value })}>
            <option value="">Not in the cupboard</option>
            {type.levels.map((level, index) => <option key={level.id} value={level.id}>{index + 1} · {level.name}</option>)}
          </select>
        </div>
        <div className="space-y-1">
          <label htmlFor={`${ids}-order`} className="text-[0.75rem]">Order</label>
          <input id={`${ids}-order`} type="number" min={1} inputMode="numeric" className={INPUT} value={place.order} disabled={!place.levelId} onChange={(event) => setPlace({ ...place, order: event.target.value })} />
        </div>
      </fieldset>
      <EButton size="sm" variant="outline" disabled={busy} onClick={() => void savePlace()}>Move item</EButton>
      {error ? <p role="alert" className="text-[0.8125rem] text-[hsl(var(--e-danger))]">{error}</p> : null}
      <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">Order 1 is the left spot (A). A count changed here is saved to the stock record, the same one the shopping list reads.</p>
      </div>
    </section>
  );
}

function ArrangeAll({
  cupboard,
  spots,
  type,
  busy,
  onBusy,
  onSaved,
}: {
  cupboard: CupboardData;
  /** Spot label (1A, 1B, …) of each placed item, as saved. */
  spots: Map<string, string>;
  type: CupboardTypeShape;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  onSaved: (payload: Payload) => void;
}) {
  const [drafts, setDrafts] = React.useState<Record<string, PlacementDraft>>(() => Object.fromEntries(cupboard.rows.map((row) => [row.propertyStockId, placementOf(row)])));
  const [error, setError] = React.useState<string | null>(null);
  const unsaved = cupboard.rows.filter((row) => {
    const draft = drafts[row.propertyStockId];
    const saved = placementOf(row);
    return draft !== undefined && (draft.levelId !== saved.levelId || (draft.levelId !== "" && draft.order !== saved.order));
  }).length;

  async function save() {
    const placements = [];
    for (const row of cupboard.rows) {
      const draft = drafts[row.propertyStockId] ?? placementOf(row);
      const order = draft.levelId ? wholeOrNull(draft.order) : null;
      if (draft.levelId && draft.order.trim() && order === null) {
        setError(`${row.name}: ${ORDER_RULE}`);
        return;
      }
      placements.push({ propertyStockId: row.propertyStockId, cupboardLevelId: draft.levelId || null, cupboardOrder: order });
    }
    onBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/properties/${cupboard.propertyId}/cupboard`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cupboardTypeId: type.id, placements }),
      });
      const body = await readJson<Payload>(res);
      if (!res.ok || !body) {
        setError(body?.error ?? "Not saved. Your arrangement is still here.");
        return;
      }
      onSaved(body);
    } catch {
      setError("No connection. Not saved; your arrangement is still here.");
    } finally {
      onBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <div role="region" aria-label="Where each item sits" tabIndex={0} className="overflow-x-auto rounded-[var(--e-radius)] border border-[hsl(var(--e-border))]">
        <fieldset disabled={busy} className="contents">
          <table className="w-full min-w-[27rem] text-[0.8125rem]">
            <thead className="bg-[hsl(var(--e-surface-raised))] text-left text-[0.75rem] text-[hsl(var(--e-text-secondary))]">
              <tr>
                <th scope="col" className="px-3 py-2 font-[550]">Item</th>
                <th scope="col" className="px-3 py-2 font-[550]">Spot</th>
                <th scope="col" className="px-3 py-2 font-[550]">Level</th>
                <th scope="col" className="px-3 py-2 font-[550]">Order</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[hsl(var(--e-border))]">
              {cupboard.rows.map((row) => {
                const draft = drafts[row.propertyStockId] ?? placementOf(row);
                const set = (patch: Partial<PlacementDraft>) => setDrafts((current) => ({ ...current, [row.propertyStockId]: { ...draft, ...patch } }));
                return (
                  <tr key={row.propertyStockId}>
                    <th scope="row" className="px-3 py-1.5 text-left font-[400]">{row.name} <span className="text-[hsl(var(--e-muted-foreground))]">({row.unit})</span></th>
                    <td className="e-tnum px-3 py-1.5 text-[hsl(var(--e-muted-foreground))]">{spots.get(row.propertyStockId) || "Not placed"}</td>
                    <td className="px-3 py-1.5">
                      <select aria-label={`Level for ${row.name}`} className={INPUT} value={draft.levelId} onChange={(event) => set({ levelId: event.target.value })}>
                        <option value="">Not in the cupboard</option>
                        {type.levels.map((level, index) => <option key={level.id} value={level.id}>{index + 1} · {level.name}</option>)}
                      </select>
                    </td>
                    <td className="px-3 py-1.5">
                      <input aria-label={`Order for ${row.name}`} type="number" min={1} inputMode="numeric" className={`${INPUT} w-20`} value={draft.order} disabled={!draft.levelId} onChange={(event) => set({ order: event.target.value })} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </fieldset>
      </div>
      <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">Set several at once, then save. Order 1 is the left spot (A). Items with the same order sort by name; a blank order goes last.</p>
      {error ? <p role="alert" className="text-[0.8125rem] text-[hsl(var(--e-danger))]">{error}</p> : null}
      <div className="flex flex-wrap items-center gap-3">
        <EButton size="sm" variant="gold" disabled={busy} onClick={() => void save()}>
          {busy ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : null} Save places
        </EButton>
        {unsaved > 0 ? <span role="status" className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">{unsaved} {unsaved === 1 ? "change" : "changes"} not saved yet</span> : null}
      </div>
    </div>
  );
}

export function PropertyCupboardCard({ propertyId, onCountsSaved }: { propertyId: string; onCountsSaved: (itemId: string) => void }) {
  const [state, setState] = React.useState<LoadState>({ status: "loading" });
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [typeChoice, setTypeChoice] = React.useState<string>("");
  const [busy, setBusy] = React.useState(false);
  const [typeError, setTypeError] = React.useState<string | null>(null);
  const [arrangeOpen, setArrangeOpen] = React.useState(false);
  const [version, setVersion] = React.useState(0);
  const controllerRef = React.useRef<AbortController | null>(null);

  const apply = React.useCallback((data: Payload) => {
    setState({ status: "ready", data });
    if (data.pilotOn) setTypeChoice(data.cupboard.cupboardTypeId ?? "");
    setVersion((current) => current + 1);
  }, []);

  const load = React.useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    try {
      const res = await fetch(`/api/admin/properties/${propertyId}/cupboard`, { cache: "no-store", signal: controller.signal });
      const body = await readJson<Payload>(res);
      if (controller.signal.aborted) return;
      if (!res.ok || !body) {
        setState({ status: "failed", message: body?.error ?? "Could not load the cupboard." });
        return;
      }
      apply(body);
    } catch {
      if (controller.signal.aborted) return;
      setState({ status: "failed", message: "No connection. Could not load the cupboard." });
    }
  }, [propertyId, apply]);

  React.useEffect(() => {
    void load();
    return () => controllerRef.current?.abort();
  }, [load]);

  if (state.status === "loading") {
    return (
      <p className="flex items-center gap-2 text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">
        <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> Loading the cupboard…
      </p>
    );
  }
  if (state.status === "failed") {
    return (
      <EAlert tone="danger" title="Cupboard not loaded">
        <p>{state.message}</p>
        <EButton size="sm" variant="outline" className="mt-2" onClick={() => void load()}>Try again</EButton>
      </EAlert>
    );
  }
  if (!state.data.pilotOn) return null;
  const { cupboard, types } = state.data;
  const type = cupboard.view?.type ?? null;
  const tiles = cupboard.view ? [...cupboard.view.levels.flatMap((level) => level.tiles), ...cupboard.view.unplaced] : [];
  const selected = tiles.find((tile) => tile.propertyStockId === selectedId) ?? null;
  const spots = new Map(tiles.map((tile) => [tile.propertyStockId, tile.spot]));
  const placedCount = cupboard.rows.filter((row) => row.cupboardLevelId).length;

  async function saveType() {
    setBusy(true);
    setTypeError(null);
    try {
      const res = await fetch(`/api/admin/properties/${propertyId}/cupboard`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cupboardTypeId: typeChoice || null, placements: [] }),
      });
      const body = await readJson<Payload>(res);
      if (!res.ok || !body) {
        setTypeError(body?.error ?? "Not changed. The cupboard type is as it was.");
        return;
      }
      setSelectedId(null);
      apply(body);
    } catch {
      setTypeError("No connection. The cupboard type is as it was.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <ECard>
      <ECardBody className="space-y-4 pt-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h2 className="text-[1rem] font-[650]">Cupboard</h2>
          <Link href="/v2/admin/settings/cupboards" className="text-[0.8125rem] underline">Cupboard types</Link>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-0 flex-1 space-y-1 sm:max-w-sm">
            <label htmlFor={`cupboard-type-${propertyId}`} className="text-[0.75rem] font-[550]">Cupboard type</label>
            <select id={`cupboard-type-${propertyId}`} className={INPUT} value={typeChoice} disabled={busy} onChange={(event) => setTypeChoice(event.target.value)}>
              <option value="">No cupboard set up</option>
              {types.map((choice) => <option key={choice.id} value={choice.id}>{choice.name}{choice.isActive ? "" : " (not offered)"}</option>)}
            </select>
          </div>
          {typeChoice !== (cupboard.cupboardTypeId ?? "") ? (
            <EButton size="sm" variant="gold" disabled={busy} onClick={() => void saveType()}>
              {busy ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : null} Use this cupboard
            </EButton>
          ) : null}
        </div>
        {typeChoice !== (cupboard.cupboardTypeId ?? "") && placedCount > 0 ? (
          <EAlert tone="warning">The {placedCount} placed {placedCount === 1 ? "item becomes" : "items become"} “not placed” until you place {placedCount === 1 ? "it" : "them"} on the new cupboard&apos;s levels.</EAlert>
        ) : null}
        {typeError ? <p role="alert" className="text-[0.8125rem] text-[hsl(var(--e-danger))]">{typeError}</p> : null}
        {types.length === 0 && !cupboard.view ? (
          <p className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">
            No cupboard types yet. Add one in <Link className="underline" href="/v2/admin/settings/cupboards">Settings › Cupboard types</Link>.
          </p>
        ) : null}
        {cupboard.view && type ? (
          <>
            <CupboardSummary view={cupboard.view} />
            <div className="grid gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
              <CupboardDrawing view={cupboard.view} selectedId={selectedId} onSelect={(tile) => setSelectedId((current) => (current === tile.propertyStockId ? null : tile.propertyStockId))} />
              {selected ? (
                <ItemDetail
                  key={`${selected.propertyStockId}-${version}`}
                  tile={selected}
                  type={type}
                  propertyId={propertyId}
                  busy={busy}
                  onBusy={setBusy}
                  onSaved={(payload, countsOfItemId) => {
                    if (payload) apply(payload);
                    if (countsOfItemId) {
                      onCountsSaved(countsOfItemId);
                      void load();
                    }
                  }}
                />
              ) : (
                <p className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">Tap an item in the cupboard to see its counts, correct them or move it.</p>
              )}
            </div>
            {cupboard.rows.length > 0 ? (
              <div className="space-y-3">
                <EButton size="sm" variant="outline" aria-expanded={arrangeOpen} onClick={() => setArrangeOpen((open) => !open)}>
                  <ChevronDown aria-hidden className={`h-4 w-4 transition-transform ${arrangeOpen ? "rotate-180" : ""}`} /> Where each item sits
                </EButton>
                {/* Kept mounted while collapsed so a typed arrangement survives closing it. */}
                <div hidden={!arrangeOpen}>
                  <ArrangeAll key={version} cupboard={cupboard} spots={spots} type={type} busy={busy} onBusy={setBusy} onSaved={apply} />
                </div>
              </div>
            ) : (
              <p className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">No stock is tracked at this property yet, so there is nothing to place.</p>
            )}
          </>
        ) : null}
        <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
          Low and out follow the shopping list: an item is low when on hand is at or below its reorder level. &ldquo;Should hold&rdquo; is the property&apos;s par level{type ? "" : "."}
          {type ? ` · ${formatCount(type.widthCm)} × ${formatCount(type.depthCm)} × ${formatCount(type.heightCm)} cm.` : ""}
        </p>
      </ECardBody>
    </ECard>
  );
}

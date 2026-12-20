"use client";

/**
 * Front-on drawing of a property's stock cupboard (build brief feature 1,
 * 2026-12-20): its size, each level from the top with its height, and each
 * item in its spot (1A, 1B, …) with on hand against its maximum. Low and out
 * use the shopping list's rule (on hand at or below the reorder level).
 * Presentational: the parent owns the data and what selecting an item does.
 * Phone first: tiles wrap to two a row at 390 px.
 */
import * as React from "react";
import { cn } from "@/lib/utils";
import { toneNoticeClass } from "@/components/v2/ui/tone-band";
import { formatCount, type CupboardTile, type CupboardView, type StockStatus } from "@/lib/inventory/cupboard";

const STATUS_LABEL: Record<StockStatus, string> = { ok: "In stock", low: "Low", out: "Out" };

/** Tone band rule (owner decision 2026-11-13): a flagged tile takes the tint, never a coloured left line. */
const TILE_TONE: Record<StockStatus, string> = {
  ok: "border border-[hsl(var(--e-border))] bg-[hsl(var(--e-surface))]",
  low: toneNoticeClass("attention"),
  out: toneNoticeClass("problem"),
};

const BAR_TONE: Record<StockStatus, string> = {
  ok: "bg-[hsl(var(--e-success))]",
  low: "bg-[hsl(var(--e-warning))]",
  out: "bg-[hsl(var(--e-danger))]",
};

const TEXT_TONE: Record<StockStatus, string> = {
  ok: "text-[hsl(var(--e-success))]",
  low: "text-[hsl(var(--e-warning))]",
  out: "text-[hsl(var(--e-danger))]",
};

/** Smallest drawn height of a level, so a short level still fits its items. */
const MIN_LEVEL_PX = 64;
const DRAWN_HEIGHT_PX = 420;

function Tile({ tile, selected, onSelect }: { tile: CupboardTile; selected: boolean; onSelect: (tile: CupboardTile) => void }) {
  const percent = tile.parLevel > 0 ? Math.min(100, Math.round((tile.onHand / tile.parLevel) * 100)) : 0;
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={() => onSelect(tile)}
      className={cn(
        "min-w-0 flex-[1_1_8.5rem] rounded-[var(--e-radius-sm)] px-2 py-1.5 text-left sm:max-w-[11rem]",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--e-ring))]",
        TILE_TONE[tile.status],
        selected && "ring-2 ring-[hsl(var(--e-ring))]",
      )}
    >
      <span className="block text-[0.75rem] font-[600] leading-tight [overflow-wrap:anywhere]">
        {tile.spot ? `${tile.spot} · ` : ""}{tile.name}
      </span>
      <span className="e-tnum mt-0.5 block text-[0.75rem]">
        {formatCount(tile.onHand)} of {formatCount(tile.parLevel)} {tile.unit}
        {tile.status !== "ok" ? <span className={cn("ml-1 text-[0.625rem] font-[650] uppercase tracking-[0.04em]", TEXT_TONE[tile.status])}>{STATUS_LABEL[tile.status]}</span> : null}
      </span>
      <span aria-hidden className="mt-1 block h-1 overflow-hidden rounded-full bg-[hsl(var(--e-border))]">
        <span className={cn("block h-full", BAR_TONE[tile.status])} style={{ width: `${percent}%` }} />
      </span>
    </button>
  );
}

export function CupboardSummary({ view }: { view: CupboardView }) {
  const chips: Array<{ label: string; value: number; tone: StockStatus | "neutral" }> = [
    { label: "in the cupboard", value: view.counts.placed, tone: "neutral" },
    { label: "in stock", value: view.counts.ok, tone: "ok" },
    { label: "low", value: view.counts.low, tone: "low" },
    { label: "out", value: view.counts.out, tone: "out" },
  ];
  return (
    <ul className="flex flex-wrap gap-2" aria-label="Cupboard summary">
      {chips.map((chip) => (
        <li key={chip.label} className="rounded-[var(--e-radius-sm)] border border-[hsl(var(--e-border))] bg-[hsl(var(--e-surface))] px-2.5 py-1 text-[0.8125rem]">
          <b className={cn("e-tnum mr-1 text-[1rem]", chip.tone !== "neutral" && TEXT_TONE[chip.tone])}>{chip.value}</b>
          {chip.label}
        </li>
      ))}
    </ul>
  );
}

export function CupboardDrawing({
  view,
  selectedId,
  onSelect,
}: {
  view: CupboardView;
  selectedId: string | null;
  onSelect: (tile: CupboardTile) => void;
}) {
  const total = view.levels.reduce((sum, level) => sum + level.heightCm, 0) || 1;
  return (
    <figure className="min-w-0 space-y-2" aria-label={`${view.type.name} cupboard`}>
      <figcaption className="flex flex-wrap justify-between gap-x-3 text-[0.75rem] text-[hsl(var(--e-muted-foreground))] e-tnum">
        <span>Width {formatCount(view.type.widthCm)} cm · depth {formatCount(view.type.depthCm)} cm</span>
        <span>Height {formatCount(view.type.heightCm)} cm</span>
      </figcaption>
      <div className="rounded-[var(--e-radius-sm)] border-[3px] border-[hsl(var(--e-foreground))] bg-[hsl(var(--e-surface-sunken))]">
        {view.levels.map((level, index) => (
          <section
            key={level.id}
            aria-label={`Level ${level.number}, ${level.name}`}
            className={cn("flex gap-2 p-2", index > 0 && "border-t-[3px] border-[hsl(var(--e-foreground))]")}
            style={{ minHeight: Math.max(MIN_LEVEL_PX, Math.round((level.heightCm / total) * DRAWN_HEIGHT_PX)) }}
          >
            <div className="w-11 shrink-0 text-[0.6875rem] leading-tight text-[hsl(var(--e-muted-foreground))] e-tnum">
              <b className="block text-[0.9375rem] text-[hsl(var(--e-foreground))]">{level.number}</b>
              <span className="[overflow-wrap:anywhere]">{level.name}</span>
              <br />
              {formatCount(level.heightCm)} cm
            </div>
            <div className="flex min-w-0 flex-1 flex-wrap content-start gap-1.5">
              {level.tiles.length === 0 ? (
                <p className="self-center text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">Nothing placed on this level yet.</p>
              ) : (
                level.tiles.map((tile) => <Tile key={tile.propertyStockId} tile={tile} selected={selectedId === tile.propertyStockId} onSelect={onSelect} />)
              )}
            </div>
          </section>
        ))}
      </div>
      <ul className="flex flex-wrap gap-3 text-[0.75rem] text-[hsl(var(--e-muted-foreground))]" aria-label="Colours">
        {(["ok", "low", "out"] as const).map((status) => (
          <li key={status} className="flex items-center gap-1.5">
            <span aria-hidden className={cn("inline-block h-2.5 w-2.5 rounded-[2px]", BAR_TONE[status])} />
            {status === "low" ? "Low: at or below reorder level" : STATUS_LABEL[status]}
          </li>
        ))}
      </ul>
      {view.unplaced.length > 0 ? (
        <div className="space-y-1.5">
          <p className="text-[0.75rem] font-[550]">Not placed in the cupboard ({view.unplaced.length})</p>
          <div className="flex flex-wrap gap-1.5">
            {view.unplaced.map((tile) => <Tile key={tile.propertyStockId} tile={tile} selected={selectedId === tile.propertyStockId} onSelect={onSelect} />)}
          </div>
        </div>
      ) : null}
    </figure>
  );
}

/** What a selected item needs, in words (same rule as the drawing). */
export function tileNeedText(tile: CupboardTile): string {
  if (tile.status === "out") return `Out of stock. Needs ${formatCount(tile.parLevel)} ${tile.unit} to fill.`;
  if (tile.status === "low") return `Low. Needs ${formatCount(tile.free)} ${tile.unit} to fill.`;
  return `In stock. ${formatCount(tile.free)} free ${tile.free === 1 ? "place" : "places"}.`;
}

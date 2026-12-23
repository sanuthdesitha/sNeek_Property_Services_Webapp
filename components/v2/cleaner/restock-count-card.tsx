"use client";

/**
 * Count card for the item tapped in the cupboard drawing (cupboard view,
 * design approved 2026-12-20): where it sits, what it should hold, and how
 * many are in the cupboard now. The cleaner raises the number to what is there
 * after topping up; saving sends the difference through the existing restock
 * route, the same as typing it in the list below (the two share one draft).
 * This screen only adds stock: a count below the record is not sent, because a
 * lower count changes the record only through the job form's stock count,
 * which the office checks when the clean is approved.
 */
import * as React from "react";
import { Loader2, Minus, Plus } from "lucide-react";
import { EButton, ECard } from "@/components/v2/ui/primitives";
import { cn } from "@/lib/utils";
import { toneBandClass } from "@/components/v2/ui/tone-band";
import { formatCount, type CupboardTile, type CupboardView, type StockStatus } from "@/lib/inventory/cupboard";

const STATUS_LABEL: Record<StockStatus, string> = { ok: "In stock", low: "Low", out: "Out" };

const HEADER_TONE: Record<StockStatus, string> = {
  ok: "border-b border-[hsl(var(--e-border))] bg-[hsl(var(--e-surface-raised))]",
  low: toneBandClass("attention"),
  out: toneBandClass("problem"),
};

const ORDINALS = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"];

/** "Level 2, third from the left", from the drawing itself. */
export function spotInWords(view: CupboardView, tile: CupboardTile): string {
  for (const level of view.levels) {
    const index = level.tiles.findIndex((item) => item.propertyStockId === tile.propertyStockId);
    if (index === -1) continue;
    const place = ORDINALS[index] ? `${ORDINALS[index]} from the left` : `spot ${tile.spot}`;
    return `Level ${level.number}, ${place}`;
  }
  return "Not placed in the cupboard";
}

/** The amount added, as the list's input holds it: a number above 0, else none. */
function addedNumber(added: string): number {
  const value = Number(added);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

export function RestockCountCard({
  tile,
  view,
  added,
  saving,
  onAdded,
  onSave,
}: {
  tile: CupboardTile;
  view: CupboardView;
  /** The shared draft: how many were added, as typed in the list. */
  added: string;
  saving: boolean;
  onAdded: (value: string) => void;
  onSave: (addQty: number) => void;
}) {
  const inputId = React.useId();
  // What is typed in the count box, kept as text so a half-typed or lower number is not rewritten under the cleaner.
  const [typed, setTyped] = React.useState<string | null>(null);
  const addQty = addedNumber(added);
  const countNow = tile.onHand + addQty;
  const shown = typed ?? formatCount(countNow);
  const typedNumber = typed === null || !typed.trim() ? null : Number(typed);
  const below = typedNumber !== null && Number.isFinite(typedNumber) && typedNumber < tile.onHand;
  const stillNeeds = Math.max(0, tile.parLevel - countNow);

  function setCount(next: number) {
    setTyped(null);
    const add = Math.max(0, next - tile.onHand);
    onAdded(add > 0 ? formatCount(add) : "");
  }

  function type(text: string) {
    setTyped(text);
    const value = Number(text);
    if (text.trim() && Number.isFinite(value) && value >= tile.onHand) {
      const add = value - tile.onHand;
      onAdded(add > 0 ? formatCount(add) : "");
    }
  }

  return (
    <ECard>
      <section aria-label={`${tile.name} count`} className="overflow-hidden rounded-[inherit]">
        <div className={cn("flex items-center justify-between gap-2 px-4 py-2.5 text-[0.8125rem]", HEADER_TONE[tile.status])}>
          <h2 className="min-w-0 font-[650] [overflow-wrap:anywhere]">{tile.spot ? `${tile.spot} · ` : ""}{tile.name}</h2>
          <span className="shrink-0">{STATUS_LABEL[tile.status]}</span>
        </div>
        <div className="space-y-3 px-4 pb-4 pt-3.5 text-[0.875rem]">
          <dl className="space-y-3">
            <div className="flex justify-between gap-3">
              <dt className="text-[hsl(var(--e-text-secondary))]">Where</dt>
              <dd className="text-right font-[600]">{spotInWords(view, tile)}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-[hsl(var(--e-text-secondary))]">Should hold</dt>
              <dd className="e-tnum text-right font-[600]">{formatCount(tile.parLevel)} {tile.unit}</dd>
            </div>
          </dl>
          <div className="flex items-center justify-between gap-3">
            <label htmlFor={inputId} className="text-[hsl(var(--e-text-secondary))]">In the cupboard now</label>
            <div className="flex shrink-0 items-center gap-2">
              <EButton type="button" variant="outline" size="icon" className="h-11 w-11" aria-label="One less" disabled={saving || addQty <= 0} onClick={() => setCount(countNow - 1)}>
                <Minus aria-hidden className="h-4 w-4" />
              </EButton>
              <input
                id={inputId}
                inputMode="numeric"
                disabled={saving}
                value={shown}
                onChange={(event) => type(event.target.value)}
                onBlur={() => { if (!below) setTyped(null); }}
                className="e-tnum h-11 w-14 rounded-[var(--e-radius-sm)] border border-[hsl(var(--e-input))] bg-[hsl(var(--e-surface))] text-center text-[16px] focus:outline-none focus:ring-2 focus:ring-[hsl(var(--e-ring))] disabled:opacity-60"
              />
              <EButton type="button" variant="outline" size="icon" className="h-11 w-11" aria-label="One more" disabled={saving} onClick={() => setCount(countNow + 1)}>
                <Plus aria-hidden className="h-4 w-4" />
              </EButton>
            </div>
          </div>
          {below ? (
            <p role="alert" className="text-[0.8125rem] text-[hsl(var(--e-danger))]">
              The record says {formatCount(tile.onHand)} {tile.unit}. This screen only adds what you put in, so a lower count is not saved here. Tell the office so they can check it.
            </p>
          ) : (
            <p className="text-[0.8125rem] text-[hsl(var(--e-text-secondary))]">
              {stillNeeds > 0 ? `Needs ${formatCount(stillNeeds)} ${tile.unit} to fill.` : "Full."} Saving updates the stock record the office sees; nothing is ordered from here.
            </p>
          )}
          <EButton variant="primary" className="h-12 w-full" disabled={saving || below || addQty <= 0} onClick={() => onSave(addQty)}>
            {saving ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : null}
            {addQty > 0 ? `Save count (+${formatCount(addQty)})` : "Save count"}
          </EButton>
        </div>
      </section>
    </ECard>
  );
}

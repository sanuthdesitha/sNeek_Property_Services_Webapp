"use client";

/**
 * Settings › Laundry & locations › Linen: the default method, clients set
 * differently, kits, and pieces with a replacement price. Everything here is
 * a list the office edits. Read-only while the pilot is Off or for anyone
 * who is not an administrator.
 */
import * as React from "react";
import { EButton, ECard } from "@/components/v2/ui/primitives";
import { EToneNotice } from "@/components/v2/ui/tone-band";
import {
  LinenChoices,
  LinenStepper,
  linenFieldClass,
  linenHintClass,
  linenLabelClass,
  postLinen,
  useLinenResource,
} from "@/components/v2/linen/linen-client";
import type { KitRow, LinenCatalog, PieceTypeRow } from "@/lib/linen/catalog";
import { LINEN_METHODS, LINEN_METHOD_LABEL, formatCents, parsePriceToCents, type LinenMethod } from "@/lib/linen/model";

type Payload = { pilotOn: boolean; canEdit: boolean; catalog: LinenCatalog };
type Saved = { catalog: LinenCatalog };
type Save = (body: Record<string, unknown>) => Promise<string | null>;

const METHOD_OPTIONS = LINEN_METHODS.map((value) => ({ value, label: LINEN_METHOD_LABEL[value] }));
const heading = "text-[0.9375rem] font-semibold text-[hsl(var(--e-foreground))]";
const subheading = "text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-[hsl(var(--e-muted-foreground))]";

export function LinenSettings() {
  const { resource, reload, setData } = useLinenResource<Payload>("/api/admin/linen/settings");
  const [saving, setSaving] = React.useState(false);

  if (resource.status === "loading") return <p className={linenHintClass}>Loading linen settings…</p>;
  if (resource.status === "failed") {
    return (
      <EToneNotice tone="problem" title="Linen settings could not be loaded">
        <p>{resource.error}</p>
        <EButton variant="outline" size="sm" className="mt-2" onClick={reload}>Try again</EButton>
      </EToneNotice>
    );
  }
  const { pilotOn, canEdit, catalog } = resource.data;
  if (!pilotOn) {
    return (
      <EToneNotice tone="info" title="Linen tracking is switched off">
        Switch it on in <a className="font-medium underline" href="/v2/admin/settings?tab=pilot-features">Settings › System › Pilot features</a> to set up kits, pieces and methods.
      </EToneNotice>
    );
  }

  const save: Save = async (body) => {
    setSaving(true);
    const result = await postLinen<Saved>("/api/admin/linen/settings", body);
    setSaving(false);
    if (!result.ok) return result.error;
    setData({ pilotOn, canEdit, catalog: result.data.catalog });
    return null;
  };
  const locked = !canEdit || saving;

  return (
    <div className="grid items-start gap-6 lg:grid-cols-2">
      {!canEdit ? <p className={`${linenHintClass} lg:col-span-2`}>Read-only: an administrator changes linen settings.</p> : null}
      <MethodCard catalog={catalog} locked={locked} canEdit={canEdit} save={save} />
      <div className="space-y-6">
        <KitsCard catalog={catalog} locked={locked} canEdit={canEdit} save={save} />
        <PiecesCard pieces={catalog.pieces} locked={locked} canEdit={canEdit} save={save} />
      </div>
    </div>
  );
}

type CardProps = { locked: boolean; canEdit: boolean; save: Save };

function SaveError({ message }: { message: string | null }) {
  return message ? <p role="alert" className="text-[0.8125rem] font-medium text-[hsl(var(--e-danger))]">{message}</p> : null;
}

function MethodCard({ catalog, locked, canEdit, save }: CardProps & { catalog: LinenCatalog }) {
  const [method, setMethod] = React.useState<LinenMethod>(catalog.settings.defaultMethod);
  const [target, setTarget] = React.useState(catalog.settings.defaultTargetSets);
  const [error, setError] = React.useState<string | null>(null);
  const [clientId, setClientId] = React.useState("");
  const [clientMethod, setClientMethod] = React.useState<LinenMethod>("PIECE_COUNT");
  const changed = method !== catalog.settings.defaultMethod || target !== catalog.settings.defaultTargetSets;
  const overridden = new Set(catalog.clientOverrides.map((row) => row.id));

  return (
    <ECard className="space-y-4 p-6">
      <h3 className={heading}>Method</h3>
      <div className="space-y-1.5">
        <p className={linenLabelClass}>For every client, unless set below</p>
        <LinenChoices label="Default linen method" value={method} options={METHOD_OPTIONS} onChange={setMethod} disabled={locked} />
      </div>
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className={linenLabelClass}>Sets per bed for a new bed</p>
          <p className={linenHintClass}>One on the bed, one clean on site, one at the laundry. Each bed can be changed on its property.</p>
        </div>
        <LinenStepper value={target} onChange={setTarget} min={1} max={20} label="default target sets" disabled={locked} />
      </div>
      {canEdit ? (
        <div className="flex flex-wrap items-center gap-3">
          <EButton disabled={locked || !changed} onClick={async () => setError(await save({ action: "saveDefaults", defaultMethod: method, defaultTargetSets: target }))}>
            Save method
          </EButton>
          {changed ? <span className={linenHintClass}>Not saved yet</span> : null}
        </div>
      ) : null}
      <SaveError message={error} />

      <h4 className={subheading}>Clients set differently</h4>
      {catalog.clientOverrides.length === 0 ? <p className={linenHintClass}>None. Every client follows the method above.</p> : null}
      <ul className="divide-y divide-[hsl(var(--e-border))]">
        {catalog.clientOverrides.map((row) => (
          <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-[0.875rem]">
            <span>
              <b className="font-[550]">{row.name}</b>
              <span className="text-[hsl(var(--e-muted-foreground))]"> · {row.propertyCount} {row.propertyCount === 1 ? "property" : "properties"}</span>
            </span>
            <span className="flex items-center gap-3">
              {LINEN_METHOD_LABEL[row.method]}
              {canEdit ? (
                <EButton variant="ghost" size="sm" disabled={locked} onClick={async () => setError(await save({ action: "setClientMethod", clientId: row.id, method: null }))}>
                  Follow the default
                </EButton>
              ) : null}
            </span>
          </li>
        ))}
      </ul>
      {canEdit ? (
        <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-end">
          <label className="space-y-1.5">
            <span className={linenLabelClass}>Set a client&apos;s method</span>
            <select className={linenFieldClass} value={clientId} disabled={locked} onChange={(event) => setClientId(event.target.value)}>
              <option value="">Choose a client</option>
              {catalog.clients.filter((client) => !overridden.has(client.id)).map((client) => (
                <option key={client.id} value={client.id}>{client.name}</option>
              ))}
            </select>
          </label>
          <label className="space-y-1.5">
            <span className="sr-only">Method for this client</span>
            <select className={linenFieldClass} value={clientMethod} disabled={locked} onChange={(event) => setClientMethod(event.target.value as LinenMethod)}>
              {METHOD_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
          <EButton
            variant="outline"
            disabled={locked || !clientId}
            onClick={async () => {
              const failed = await save({ action: "setClientMethod", clientId, method: clientMethod });
              setError(failed);
              if (!failed) setClientId("");
            }}
          >
            Set
          </EButton>
        </div>
      ) : null}
      <p className={linenHintClass}>A property can also be set on its own Laundry tab. Property beats client; client beats the default.</p>
      <h4 className={subheading}>Who may write linen off</h4>
      <p className="text-[0.875rem]">Administrators and operations managers. Cleaners and the laundry team report; the office decides.</p>
    </ECard>
  );
}

type KitDraft = { id: string | null; name: string; isActive: boolean; quantities: Record<string, number> };

function kitDraft(kit: KitRow | null): KitDraft {
  return {
    id: kit?.id ?? null,
    name: kit?.name ?? "",
    isActive: kit?.isActive ?? true,
    quantities: Object.fromEntries((kit?.items ?? []).map((item) => [item.pieceTypeId, item.quantity])),
  };
}

function KitsCard({ catalog, locked, canEdit, save }: CardProps & { catalog: LinenCatalog }) {
  const [draft, setDraft] = React.useState<KitDraft | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const pieces = catalog.pieces.filter((piece) => piece.isActive || (draft?.quantities[piece.id] ?? 0) > 0);

  const submit = async () => {
    if (!draft) return;
    const items = Object.entries(draft.quantities).filter(([, quantity]) => quantity > 0).map(([pieceTypeId, quantity]) => ({ pieceTypeId, quantity }));
    if (!draft.name.trim()) return setError("Give the kit a name.");
    if (!items.length) return setError("A kit needs at least one piece.");
    const failed = await save({ action: "saveKit", id: draft.id, name: draft.name, isActive: draft.isActive, items });
    setError(failed);
    if (!failed) setDraft(null);
  };

  return (
    <ECard className="space-y-4 p-6">
      <div className="flex items-center justify-between gap-3">
        <h3 className={heading}>Kits</h3>
        {canEdit && !draft ? <EButton variant="outline" size="sm" disabled={locked || catalog.pieces.length === 0} onClick={() => { setError(null); setDraft(kitDraft(null)); }}>Add a kit</EButton> : null}
      </div>
      <p className={linenHintClass}>A kit is the set of linen for one bed. One bag holds one kit.</p>
      {catalog.kits.length === 0 && !draft ? <p className="text-[0.875rem]">No kits yet. {catalog.pieces.length === 0 ? "Add the pieces first, then build kits from them." : "Add the first kit."}</p> : null}
      <ul className="divide-y divide-[hsl(var(--e-border))]">
        {catalog.kits.map((kit) => (
          <li key={kit.id} className="grid gap-1 py-2.5 text-[0.875rem] sm:grid-cols-[8rem_minmax(0,1fr)_auto] sm:items-baseline sm:gap-3">
            <b className="font-[550]">{kit.name}{kit.isActive ? "" : " (not offered)"}</b>
            <span className="text-[hsl(var(--e-text-secondary))]">{kit.items.map((item) => `${item.quantity} ${item.pieceName}`).join(", ")}</span>
            <span className="flex items-center gap-2 text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">
              {kit.bedCount === 0 ? "Not used yet" : `${kit.bedCount} ${kit.bedCount === 1 ? "bed" : "beds"}`}
              {canEdit ? <EButton variant="ghost" size="sm" disabled={locked || Boolean(draft)} onClick={() => { setError(null); setDraft(kitDraft(kit)); }}>Edit</EButton> : null}
            </span>
          </li>
        ))}
      </ul>
      {draft ? (
        <div className="space-y-3 rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] p-4">
          <label className="block space-y-1.5">
            <span className={linenLabelClass}>Kit name</span>
            <input className={linenFieldClass} value={draft.name} maxLength={80} disabled={locked} onChange={(event) => setDraft({ ...draft, name: event.target.value })} placeholder="Queen kit" />
          </label>
          <p className={linenLabelClass}>Pieces in one kit</p>
          <ul className="divide-y divide-[hsl(var(--e-border))]">
            {pieces.map((piece) => (
              <li key={piece.id} className="flex items-center justify-between gap-3 py-2 text-[0.875rem]">
                <span>{piece.name}</span>
                <LinenStepper compact value={draft.quantities[piece.id] ?? 0} max={50} label={piece.name} disabled={locked} onChange={(quantity) => setDraft({ ...draft, quantities: { ...draft.quantities, [piece.id]: quantity } })} />
              </li>
            ))}
          </ul>
          {draft.id ? (
            <label className="flex items-center gap-2 text-[0.875rem]">
              <input type="checkbox" className="h-4 w-4" checked={draft.isActive} disabled={locked} onChange={(event) => setDraft({ ...draft, isActive: event.target.checked })} />
              Offer this kit for new beds
            </label>
          ) : null}
          <SaveError message={error} />
          <div className="flex flex-wrap gap-2">
            <EButton disabled={locked} onClick={submit}>{locked ? "Saving…" : "Save kit"}</EButton>
            <EButton variant="ghost" disabled={locked} onClick={() => { setDraft(null); setError(null); }}>Cancel</EButton>
          </div>
        </div>
      ) : null}
    </ECard>
  );
}

type PieceDraft = { id: string | null; name: string; sizes: string; price: string; isActive: boolean };

function pieceDraft(piece: PieceTypeRow | null): PieceDraft {
  return {
    id: piece?.id ?? null,
    name: piece?.name ?? "",
    sizes: piece?.sizes ?? "",
    price: piece?.replacementCostCents == null ? "" : (piece.replacementCostCents / 100).toFixed(2),
    isActive: piece?.isActive ?? true,
  };
}

function PiecesCard({ pieces, locked, canEdit, save }: CardProps & { pieces: PieceTypeRow[] }) {
  const [draft, setDraft] = React.useState<PieceDraft | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  const submit = async () => {
    if (!draft) return;
    const cents = parsePriceToCents(draft.price);
    if (!draft.name.trim()) return setError("Give the piece a name.");
    if (cents === undefined) return setError("Price is dollars and cents, like 12.50. Leave it empty if you do not know it yet.");
    const failed = await save({ action: "savePiece", id: draft.id, name: draft.name, sizes: draft.sizes.trim() || null, replacementCostCents: cents, isActive: draft.isActive });
    setError(failed);
    if (!failed) setDraft(null);
  };

  return (
    <ECard className="space-y-4 p-6">
      <div className="flex items-center justify-between gap-3">
        <h3 className={heading}>Pieces and replacement price</h3>
        {canEdit && !draft ? <EButton variant="outline" size="sm" disabled={locked} onClick={() => { setError(null); setDraft(pieceDraft(null)); }}>Add a piece</EButton> : null}
      </div>
      {pieces.length === 0 && !draft ? <p className="text-[0.875rem]">No pieces yet. Add each piece of linen you own, such as a fitted sheet or a pillowcase.</p> : null}
      {pieces.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-[0.875rem]">
            <thead>
              <tr className={subheading}>
                <th scope="col" className="py-2 pr-2 font-semibold">Piece</th>
                <th scope="col" className="px-2 py-2 font-semibold">Sizes</th>
                <th scope="col" className="px-2 py-2 text-right font-semibold">Price each</th>
                <th scope="col" className="py-2 pl-2"><span className="sr-only">Change</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[hsl(var(--e-border))]">
              {pieces.map((piece) => (
                <tr key={piece.id}>
                  <th scope="row" className="py-2.5 pr-2 font-[550]">{piece.name}{piece.isActive ? "" : " (not offered)"}</th>
                  <td className="px-2 py-2.5 text-[hsl(var(--e-text-secondary))]">{piece.sizes || "—"}</td>
                  <td className="px-2 py-2.5 text-right tabular-nums">
                    {piece.replacementCostCents == null ? <span className="rounded-[var(--e-radius-sm)] whitespace-nowrap border border-dashed border-[hsl(var(--e-input))] px-2 py-1 text-[hsl(var(--e-muted-foreground))]">Not set</span> : formatCents(piece.replacementCostCents)}
                  </td>
                  <td className="py-2.5 pl-2 text-right">
                    {canEdit ? <EButton variant="ghost" size="sm" disabled={locked || Boolean(draft)} onClick={() => { setError(null); setDraft(pieceDraft(piece)); }}>Edit</EButton> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {draft ? (
        <div className="space-y-3 rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] p-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1.5">
              <span className={linenLabelClass}>Piece</span>
              <input className={linenFieldClass} value={draft.name} maxLength={80} disabled={locked} onChange={(event) => setDraft({ ...draft, name: event.target.value })} placeholder="Pillowcase" />
            </label>
            <label className="block space-y-1.5">
              <span className={linenLabelClass}>Price each, in dollars</span>
              <input className={linenFieldClass} inputMode="decimal" value={draft.price} disabled={locked} onChange={(event) => setDraft({ ...draft, price: event.target.value })} placeholder="Not set" />
            </label>
          </div>
          <label className="block space-y-1.5">
            <span className={linenLabelClass}>Sizes (optional)</span>
            <input className={linenFieldClass} value={draft.sizes} maxLength={200} disabled={locked} onChange={(event) => setDraft({ ...draft, sizes: event.target.value })} placeholder="King, Queen, Double, Single" />
          </label>
          {draft.id ? (
            <label className="flex items-center gap-2 text-[0.875rem]">
              <input type="checkbox" className="h-4 w-4" checked={draft.isActive} disabled={locked} onChange={(event) => setDraft({ ...draft, isActive: event.target.checked })} />
              Offer this piece in counts and reports
            </label>
          ) : null}
          <SaveError message={error} />
          <div className="flex flex-wrap gap-2">
            <EButton disabled={locked} onClick={submit}>{locked ? "Saving…" : "Save piece"}</EButton>
            <EButton variant="ghost" disabled={locked} onClick={() => { setDraft(null); setError(null); }}>Cancel</EButton>
          </div>
        </div>
      ) : null}
      <p className={linenHintClass}>A price change applies to write-offs from then on. Earlier write-offs keep the price they were saved with. A piece with no price is recorded as not known, never as zero.</p>
    </ECard>
  );
}

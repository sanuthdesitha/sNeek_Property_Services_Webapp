"use client";

/**
 * Property › Laundry › Linen (pilot "linen-tracking"): the tracking method,
 * beds with their target sets and standing, cleaner reports waiting for the
 * office, the write-off form and this property's losses. Renders nothing
 * while the pilot is Off for the property.
 */
import * as React from "react";
import { MediaCapture, type CapturedMedia } from "@/components/v2/cleaner/media-capture";
import {
  LinenChoices,
  LinenStepper,
  linenFieldClass,
  linenHintClass,
  linenLabelClass,
  newRequestId,
  postLinen,
  useLinenResource,
} from "@/components/v2/linen/linen-client";
import { EButton, ECard } from "@/components/v2/ui/primitives";
import { EToneNotice, ETonePill, type ETone } from "@/components/v2/ui/tone-band";
import {
  BED_LEVEL_LABEL,
  LINEN_METHOD_HINT,
  LINEN_METHOD_LABEL,
  LINEN_REPORT_REASON_LABEL,
  LINEN_WRITE_OFF_REASONS,
  LINEN_WRITE_OFF_REASON_LABEL,
  costInWords,
  formatCents,
  writeOffReasonForReport,
  type BedLevel,
  type LinenMethod,
  type LinenReportReason,
  type LinenWriteOffReason,
} from "@/lib/linen/model";
import type { BedRow, PropertyLinenView, ReportRow } from "@/lib/linen/property";

type Payload = { pilotOn: false } | { pilotOn: true; canEdit: boolean; view: PropertyLinenView };
type Saved = { view: PropertyLinenView };
type Save = (body: Record<string, unknown>) => Promise<string | null>;

export const LINEN_PHOTO_FOLDER = "laundry/linen";

export const BED_LEVEL_TONE: Record<BedLevel, ETone | null> = {
  NOT_COUNTED: null,
  SHORT: "problem",
  LOW: "attention",
  ENOUGH: "good",
};

const heading = "text-[0.9375rem] font-semibold text-[hsl(var(--e-foreground))]";
const columnHead = "text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-[hsl(var(--e-muted-foreground))]";

export function BedLevelPill({ level }: { level: BedLevel }) {
  const tone = BED_LEVEL_TONE[level];
  if (!tone) {
    return <span className="inline-block whitespace-nowrap rounded-full border border-[hsl(var(--e-border))] px-2.5 py-0.5 text-[0.75rem] font-semibold text-[hsl(var(--e-muted-foreground))]">{BED_LEVEL_LABEL[level]}</span>;
  }
  return <ETonePill tone={tone}>{BED_LEVEL_LABEL[level]}</ETonePill>;
}

function SaveError({ message }: { message: string | null }) {
  return message ? <p role="alert" className="text-[0.8125rem] font-medium text-[hsl(var(--e-danger))]">{message}</p> : null;
}

export function PropertyLinenCard({ propertyId, timeZone }: { propertyId: string; timeZone: string }) {
  const url = `/api/admin/linen/properties/${encodeURIComponent(propertyId)}`;
  const { resource, reload, setData } = useLinenResource<Payload>(url);
  const [saving, setSaving] = React.useState(false);

  if (resource.status === "loading") return <p className={linenHintClass}>Loading linen…</p>;
  if (resource.status === "failed") {
    return (
      <EToneNotice tone="problem" title="Linen could not be loaded">
        <p>{resource.error}</p>
        <EButton variant="outline" size="sm" className="mt-2" onClick={reload}>Try again</EButton>
      </EToneNotice>
    );
  }
  if (!resource.data.pilotOn) return null;
  const { view, canEdit } = resource.data;

  const save: Save = async (body) => {
    setSaving(true);
    const result = await postLinen<Saved>(url, body);
    setSaving(false);
    if (!result.ok) return result.error;
    setData({ pilotOn: true, canEdit, view: result.data.view });
    return null;
  };
  const locked = !canEdit || saving;
  const day = new Intl.DateTimeFormat("en-AU", { timeZone, day: "numeric", month: "short" });

  return (
    <section aria-label="Linen" className="space-y-6">
      <MethodCard view={view} locked={locked} save={save} />
      <BedsCard view={view} locked={locked} canEdit={canEdit} save={save} />
      <ReportsCard view={view} locked={locked} canEdit={canEdit} save={save} formatDay={(iso) => day.format(new Date(iso))} />
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <KitContentsCard view={view} />
        {canEdit ? <WriteOffCard key={propertyId} view={view} locked={locked} save={save} /> : null}
      </div>
      <LossesCard view={view} formatDay={(iso) => day.format(new Date(iso))} />
    </section>
  );
}

function BedFigure({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="w-16">
      <dt className="text-[0.6875rem] font-semibold uppercase tracking-[0.04em] text-[hsl(var(--e-muted-foreground))]">{label}</dt>
      <dd className={typeof value === "number" ? "text-[1rem] font-semibold tabular-nums" : "text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]"}>{value}</dd>
    </div>
  );
}

type CardProps = { view: PropertyLinenView; locked: boolean; save: Save };

function MethodCard({ view, locked, save }: CardProps) {
  const [error, setError] = React.useState<string | null>(null);
  const inherited = view.clientMethod ?? view.settings.defaultMethod;
  const from = view.clientMethod ? `${view.property.clientName ?? "The client"} uses` : "The default in settings is";
  const options = [
    { value: "FOLLOW" as const, label: view.clientMethod ? "Follow the client" : "Follow the default", hint: `${from} ${LINEN_METHOD_LABEL[inherited].toLowerCase()}.` },
    { value: "KIT" as const, label: LINEN_METHOD_LABEL.KIT, hint: LINEN_METHOD_HINT.KIT },
    { value: "PIECE_COUNT" as const, label: LINEN_METHOD_LABEL.PIECE_COUNT, hint: LINEN_METHOD_HINT.PIECE_COUNT },
  ];
  return (
    <ECard className="space-y-3 p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className={heading}>Linen</h3>
        {view.property.bagLabel ? <span className={linenHintClass}>Bag {view.property.bagLabel}{view.property.bagColor ? ` · ${view.property.bagColor}` : ""}</span> : null}
      </div>
      <p className={linenLabelClass}>How linen is tracked here</p>
      <LinenChoices
        label="How linen is tracked here"
        className="sm:[&>button]:basis-0"
        value={view.storedMethod ?? "FOLLOW"}
        options={options}
        disabled={locked}
        onChange={async (value) => setError(await save({ action: "setMethod", method: value === "FOLLOW" ? null : (value as LinenMethod) }))}
      />
      <SaveError message={error} />
    </ECard>
  );
}

type BedDraft = { id: string | null; name: string; kitId: string; targetSets: number; counted: string; isActive: boolean };

function bedDraft(bed: BedRow | null, defaultTarget: number): BedDraft {
  return {
    id: bed?.id ?? null,
    name: bed?.name ?? "",
    kitId: bed?.kitId ?? "",
    targetSets: bed?.targetSets ?? defaultTarget,
    counted: bed?.setsHeld == null ? "" : String(bed.setsHeld),
    isActive: bed?.isActive ?? true,
  };
}

function BedsCard({ view, locked, canEdit, save }: CardProps & { canEdit: boolean }) {
  const [draft, setDraft] = React.useState<BedDraft | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const beds = view.beds.filter((bed) => bed.isActive);
  const retired = view.beds.filter((bed) => !bed.isActive);
  const warnings = beds.filter((bed) => bed.standing.level === "SHORT" || bed.standing.level === "LOW");
  const kits = view.kits.filter((kit) => kit.isActive || kit.id === draft?.kitId);

  const submit = async () => {
    if (!draft) return;
    const counted = draft.counted.trim();
    if (!draft.name.trim()) return setError("Give the bed a name.");
    if (counted && !/^\d{1,2}$/.test(counted)) return setError("Sets counted is a whole number. Leave it empty if nobody has counted yet.");
    const original = view.beds.find((bed) => bed.id === draft.id);
    const setsHeld = counted ? Number(counted) : null;
    const failed = await save({
      action: "saveBed",
      id: draft.id,
      name: draft.name,
      kitId: draft.kitId || null,
      targetSets: draft.targetSets,
      setsHeld,
      recount: !original || setsHeld !== original.setsHeld,
      isActive: draft.isActive,
    });
    setError(failed);
    if (!failed) setDraft(null);
  };

  return (
    <ECard className="space-y-3 p-5">
      <div className="flex items-center justify-between gap-3">
        <h3 className={heading}>Beds and sets</h3>
        {canEdit && !draft ? <EButton variant="outline" size="sm" disabled={locked} onClick={() => { setError(null); setDraft(bedDraft(null, view.settings.defaultTargetSets)); }}>Add a bed</EButton> : null}
      </div>
      {warnings.map((bed) => (
        <EToneNotice key={bed.id} tone={bed.standing.level === "SHORT" ? "problem" : "attention"} title={`${bed.name}: ${bed.standing.level === "SHORT" ? "no clean set on site" : "below target"}`}>
          {bed.standing.setsNow} {bed.standing.setsNow === 1 ? "set" : "sets"} held, target {bed.targetSets}
          {bed.standing.atLaundry ? `, ${bed.standing.atLaundry} at the laundry` : ""}.
          {bed.standing.level === "SHORT" ? " The next clean has nothing clean to put on this bed unless a bag comes back first." : ""}
        </EToneNotice>
      ))}
      {beds.length === 0 && !draft ? (
        <p className="text-[0.875rem]">No beds set up yet. Add each bed, choose its kit and say how many sets it should have.</p>
      ) : null}
      {beds.length > 0 ? (
        <ul className="divide-y divide-[hsl(var(--e-border))]">
          {beds.map((bed) => (
            <li key={bed.id} className="flex flex-wrap items-center gap-x-5 gap-y-2 py-3 text-[0.875rem]">
              <div className="min-w-0 flex-1 basis-40">
                <p className="font-[550]">{bed.name}</p>
                <p className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">{bed.kitName ?? "No kit chosen"}</p>
              </div>
              <dl className="grid grid-cols-4 gap-x-4 text-center">
                <BedFigure label="Target" value={bed.targetSets} />
                <BedFigure label="Held" value={bed.standing.setsNow ?? "Not counted"} />
                <BedFigure label="Clean on site" value={bed.standing.cleanOnSite ?? "Not known"} />
                <BedFigure label="At laundry" value={bed.standing.atLaundry} />
              </dl>
              <div className="flex items-center gap-2">
                <BedLevelPill level={bed.standing.level} />
                {canEdit ? <EButton variant="ghost" size="sm" disabled={locked || Boolean(draft)} aria-label={`Edit ${bed.name}`} onClick={() => { setError(null); setDraft(bedDraft(bed, view.settings.defaultTargetSets)); }}>Edit</EButton> : null}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      {retired.length > 0 ? (
        <p className={linenHintClass}>
          No longer used: {retired.map((bed) => bed.name).join(", ")}.
          {canEdit && !draft ? retired.map((bed) => (
            <EButton key={bed.id} variant="ghost" size="sm" disabled={locked} onClick={() => { setError(null); setDraft(bedDraft(bed, view.settings.defaultTargetSets)); }}>Edit {bed.name}</EButton>
          )) : null}
        </p>
      ) : null}
      {draft ? (
        <div className="space-y-3 rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] p-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1.5">
              <span className={linenLabelClass}>Bed</span>
              <input className={linenFieldClass} value={draft.name} maxLength={80} disabled={locked} placeholder="Bed 1" onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
            </label>
            <label className="block space-y-1.5">
              <span className={linenLabelClass}>Kit</span>
              <select className={linenFieldClass} value={draft.kitId} disabled={locked} onChange={(event) => setDraft({ ...draft, kitId: event.target.value })}>
                <option value="">No kit chosen</option>
                {kits.map((kit) => <option key={kit.id} value={kit.id}>{kit.name}</option>)}
              </select>
            </label>
          </div>
          <div className="flex flex-wrap items-end gap-x-8 gap-y-3">
            <div className="space-y-1.5">
              <p className={linenLabelClass}>Target sets</p>
              <LinenStepper value={draft.targetSets} min={1} max={20} label={`target sets for ${draft.name || "this bed"}`} disabled={locked} onChange={(targetSets) => setDraft({ ...draft, targetSets })} />
            </div>
            <label className="block space-y-1.5">
              <span className={linenLabelClass}>Complete sets counted now</span>
              <input className={`${linenFieldClass} w-28`} inputMode="numeric" value={draft.counted} disabled={locked} placeholder="Not counted" onChange={(event) => setDraft({ ...draft, counted: event.target.value })} />
            </label>
          </div>
          <p className={linenHintClass}>Count every complete set for this bed, wherever it is: on the bed, in the cupboard and at the laundry. A new count replaces the old one; write-offs after it reduce it.</p>
          {view.kits.length === 0 ? <p className={linenHintClass}>There are no kits yet. Add them in Settings › Laundry &amp; locations › Linen.</p> : null}
          {draft.id ? (
            <label className="flex items-center gap-2 text-[0.875rem]">
              <input type="checkbox" className="h-4 w-4" checked={draft.isActive} disabled={locked} onChange={(event) => setDraft({ ...draft, isActive: event.target.checked })} />
              This bed is in use
            </label>
          ) : null}
          <SaveError message={error} />
          <div className="flex flex-wrap gap-2">
            <EButton disabled={locked} onClick={submit}>{locked ? "Saving…" : "Save bed"}</EButton>
            <EButton variant="ghost" disabled={locked} onClick={() => { setDraft(null); setError(null); }}>Cancel</EButton>
          </div>
        </div>
      ) : null}
      <p className={linenHintClass}>One set is on the bed and sets in bags that are out are at the laundry; the rest are clean on site. With none clean on site the bed shows “{BED_LEVEL_LABEL.SHORT}”; under target it shows “{BED_LEVEL_LABEL.LOW}”.</p>
    </ECard>
  );
}

function KitContentsCard({ view }: { view: PropertyLinenView }) {
  const used = view.kits.filter((kit) => view.beds.some((bed) => bed.isActive && bed.kitId === kit.id));
  if (used.length === 0) return null;
  return (
    <ECard className="space-y-4 p-5">
      {used.map((kit) => (
        <div key={kit.id} className="space-y-2">
          <h3 className={heading}>{kit.name}</h3>
          <p className={linenHintClass}>One bag holds one bed&apos;s set. Change it in Settings › Laundry &amp; locations › Linen.</p>
          <ul className="divide-y divide-[hsl(var(--e-border))] text-[0.875rem]">
            {kit.items.map((item) => (
              <li key={item.pieceTypeId} className="flex justify-between py-2"><span>{item.pieceName}</span><b className="tabular-nums">{item.quantity}</b></li>
            ))}
          </ul>
        </div>
      ))}
    </ECard>
  );
}

function ReportsCard({ view, locked, canEdit, save, formatDay }: CardProps & { canEdit: boolean; formatDay: (iso: string) => string }) {
  const [openId, setOpenId] = React.useState<string | null>(null);
  const [note, setNote] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  if (view.reports.length === 0) return null;

  const writeOff = async (report: ReportRow) => {
    setError(
      await save({
        action: "writeOff",
        requestId: newRequestId(),
        bedId: report.bedId,
        pieceTypeId: report.pieceTypeId,
        quantity: report.quantity,
        reason: writeOffReasonForReport(report.reason as LinenReportReason),
        photoKey: null,
        note: null,
        sourceReportId: report.id,
        sourceExceptionId: null,
      }),
    );
  };

  return (
    <ECard className="space-y-3 p-5">
      <h3 className={heading}>Cleaner reports waiting</h3>
      <p className={linenHintClass}>A report is the cleaner&apos;s claim. Nothing is written off until you decide.</p>
      <ul className="divide-y divide-[hsl(var(--e-border))]">
        {view.reports.map((report) => (
          <li key={report.id} className="space-y-2 py-3 text-[0.875rem]">
            <p>
              <b className="font-[550]">{report.quantity} × {report.pieceName}</b> · {LINEN_REPORT_REASON_LABEL[report.reason as LinenReportReason] ?? report.reason}
              {report.bedName ? ` · ${report.bedName}` : ""}
            </p>
            <p className={linenHintClass}>
              {formatDay(report.createdAt)}{report.byName ? ` · ${report.byName}` : ""}
              {report.photoUrl ? <> · <a className="underline" href={report.photoUrl} target="_blank" rel="noreferrer">View photo</a></> : " · no photo"}
            </p>
            {report.note ? <p>{report.note}</p> : null}
            {canEdit ? (
              openId === report.id ? (
                <div className="space-y-2">
                  <label className="block space-y-1.5">
                    <span className={linenLabelClass}>Why nothing is written off</span>
                    <input className={linenFieldClass} value={note} maxLength={1000} disabled={locked} onChange={(event) => setNote(event.target.value)} placeholder="Found in the cupboard" />
                  </label>
                  <div className="flex flex-wrap gap-2">
                    <EButton size="sm" disabled={locked || note.trim().length < 3} onClick={async () => { const failed = await save({ action: "dismissReport", reportId: report.id, note }); setError(failed); if (!failed) { setOpenId(null); setNote(""); } }}>Save</EButton>
                    <EButton size="sm" variant="ghost" disabled={locked} onClick={() => setOpenId(null)}>Cancel</EButton>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {report.photoUrl ? (
                    <EButton size="sm" disabled={locked} onClick={() => writeOff(report)}>Write off {report.quantity}</EButton>
                  ) : (
                    <span className={linenHintClass}>To write this off, use the form with your own photo.</span>
                  )}
                  <EButton size="sm" variant="outline" disabled={locked} onClick={() => { setOpenId(report.id); setNote(""); setError(null); }}>Nothing lost</EButton>
                </div>
              )
            ) : null}
          </li>
        ))}
      </ul>
      <SaveError message={error} />
    </ECard>
  );
}

function WriteOffCard({ view, locked, save }: CardProps) {
  const pieces = view.pieces.filter((piece) => piece.isActive);
  const beds = view.beds.filter((bed) => bed.isActive);
  const [reason, setReason] = React.useState<LinenWriteOffReason>("STAINED");
  const [pieceTypeId, setPieceTypeId] = React.useState(pieces[0]?.id ?? "");
  const [bedId, setBedId] = React.useState("");
  const [quantity, setQuantity] = React.useState(1);
  const [note, setNote] = React.useState("");
  const [photos, setPhotos] = React.useState<CapturedMedia[]>([]);
  const [photoBusy, setPhotoBusy] = React.useState(false);
  const [requestId, setRequestId] = React.useState(newRequestId);
  const [message, setMessage] = React.useState<{ ok: boolean; text: string } | null>(null);
  const piece = pieces.find((row) => row.id === pieceTypeId) ?? null;

  if (pieces.length === 0) {
    return (
      <ECard className="space-y-2 p-5">
        <h3 className={heading}>Write off linen</h3>
        <p className="text-[0.875rem]">Add the pieces of linen in Settings › Laundry &amp; locations › Linen first.</p>
      </ECard>
    );
  }

  const submit = async () => {
    if (photoBusy) return setMessage({ ok: false, text: "Wait for the photo to finish uploading." });
    if (!photos[0]?.key) return setMessage({ ok: false, text: "Add a photo of the piece." });
    const failed = await save({
      action: "writeOff",
      requestId,
      bedId: bedId || null,
      pieceTypeId,
      quantity,
      reason,
      photoKey: photos[0].key,
      note: note.trim() || null,
      sourceReportId: null,
      sourceExceptionId: null,
    });
    if (failed) return setMessage({ ok: false, text: failed });
    setMessage({ ok: true, text: `Written off: ${quantity} × ${piece?.name ?? "piece"}.` });
    setPhotos([]);
    setNote("");
    setQuantity(1);
    setRequestId(newRequestId());
  };

  return (
    <ECard className="space-y-3 p-5">
      <h3 className={heading}>Write off linen</h3>
      <p className={linenHintClass}>Takes the piece out of this property&apos;s sets and records the cost. It does not order a replacement.</p>
      <LinenChoices label="Why" value={reason} disabled={locked} onChange={setReason} options={LINEN_WRITE_OFF_REASONS.map((value) => ({ value, label: LINEN_WRITE_OFF_REASON_LABEL[value] }))} />
      <label className="block space-y-1.5">
        <span className={linenLabelClass}>Piece</span>
        <select className={linenFieldClass} value={pieceTypeId} disabled={locked} onChange={(event) => setPieceTypeId(event.target.value)}>
          {pieces.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
        </select>
      </label>
      <div className="flex items-center justify-between gap-3">
        <p className={linenLabelClass}>How many</p>
        <LinenStepper value={quantity} min={1} max={200} label={piece?.name ?? "pieces"} disabled={locked} onChange={setQuantity} />
      </div>
      <label className="block space-y-1.5">
        <span className={linenLabelClass}>From</span>
        <select className={linenFieldClass} value={bedId} disabled={locked} onChange={(event) => setBedId(event.target.value)}>
          <option value="">Not from one bed</option>
          {beds.map((bed) => <option key={bed.id} value={bed.id}>{bed.name}{bed.kitName ? ` · ${bed.kitName}` : ""}</option>)}
        </select>
      </label>
      <div className="space-y-1.5">
        <p className={linenLabelClass}>Photo (required)</p>
        <MediaCapture value={photos} onChange={setPhotos} onBusyChange={setPhotoBusy} disabled={locked} mode="photo" folder={LINEN_PHOTO_FOLDER} multiple={false} stamp={{ tag: "laundry", reference: view.property.name, contextLabel: "Linen write-off" }} />
      </div>
      <label className="block space-y-1.5">
        <span className={linenLabelClass}>Note (optional)</span>
        <input className={linenFieldClass} value={note} maxLength={1000} disabled={locked} onChange={(event) => setNote(event.target.value)} />
      </label>
      <p className="flex justify-between gap-3 text-[0.875rem]">
        <span>Cost recorded</span>
        <b>{piece?.replacementCostCents == null ? "Not known (no price set)" : `${formatCents(piece.replacementCostCents * quantity)}`}</b>
      </p>
      {message ? <p role={message.ok ? "status" : "alert"} className={`text-[0.8125rem] font-medium ${message.ok ? "text-[hsl(var(--e-foreground))]" : "text-[hsl(var(--e-danger))]"}`}>{message.text}</p> : null}
      <EButton className="w-full" disabled={locked} onClick={submit}>{locked ? "Saving…" : "Write off"}</EButton>
    </ECard>
  );
}

function LossesCard({ view, formatDay }: { view: PropertyLinenView; formatDay: (iso: string) => string }) {
  return (
    <ECard className="space-y-3 p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className={heading}>Losses here</h3>
        <span className={linenHintClass}>Last {view.lossDays} days · {view.lossTotal.pieces} {view.lossTotal.pieces === 1 ? "piece" : "pieces"} · {costInWords(view.lossTotal)}</span>
      </div>
      {view.writeOffs.length === 0 ? (
        <p className="text-[0.875rem]">Nothing written off in the last {view.lossDays} days.</p>
      ) : (
        <>
        <ul className="divide-y divide-[hsl(var(--e-border))] text-[0.875rem] sm:hidden">
          {view.writeOffs.map((row) => (
            <li key={row.id} className="flex items-start justify-between gap-3 py-2.5">
              <div className="min-w-0">
                <p className="font-[550]">{row.quantity} × {row.pieceName}{row.bedName ? ` · ${row.bedName}` : ""}</p>
                <p className={linenHintClass}>
                  {formatDay(row.createdAt)} · {LINEN_WRITE_OFF_REASON_LABEL[row.reason as LinenWriteOffReason] ?? row.reason} · {row.byName ?? "Office"} · <a className="underline" href={row.photoUrl} target="_blank" rel="noreferrer">Photo</a>
                </p>
              </div>
              <span className="shrink-0 font-semibold tabular-nums">{row.unitCostCents == null ? "Not known" : formatCents(row.unitCostCents * row.quantity)}</span>
            </li>
          ))}
        </ul>
        <div className="hidden overflow-x-auto sm:block">
          <table className="w-full min-w-[30rem] text-left text-[0.875rem]">
            <thead>
              <tr className={columnHead}>
                <th scope="col" className="py-2 pr-2 font-semibold">Date</th>
                <th scope="col" className="px-2 py-2 font-semibold">Piece</th>
                <th scope="col" className="px-2 py-2 font-semibold">Why</th>
                <th scope="col" className="px-2 py-2 font-semibold">By</th>
                <th scope="col" className="px-2 py-2 font-semibold">Photo</th>
                <th scope="col" className="py-2 pl-2 text-right font-semibold">Cost</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[hsl(var(--e-border))]">
              {view.writeOffs.map((row) => (
                <tr key={row.id}>
                  <td className="py-2.5 pr-2 whitespace-nowrap">{formatDay(row.createdAt)}</td>
                  <td className="px-2 py-2.5">{row.quantity} × {row.pieceName}{row.bedName ? ` · ${row.bedName}` : ""}</td>
                  <td className="px-2 py-2.5">{LINEN_WRITE_OFF_REASON_LABEL[row.reason as LinenWriteOffReason] ?? row.reason}</td>
                  <td className="px-2 py-2.5">{row.byName ?? "Office"}{row.fromReport ? ", from a cleaner report" : row.fromException ? ", from a count that differed" : ""}</td>
                  <td className="px-2 py-2.5"><a className="underline" href={row.photoUrl} target="_blank" rel="noreferrer">View</a></td>
                  <td className="py-2.5 pl-2 text-right tabular-nums">{row.unitCostCents == null ? "Not known" : formatCents(row.unitCostCents * row.quantity)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
      )}
    </ECard>
  );
}

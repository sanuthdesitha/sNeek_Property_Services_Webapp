"use client";

/**
 * Linen on one laundry run (pilot "linen-tracking"), shown under the
 * cleaner's laundry handoff and on the laundry team's stop screen. It adds
 * to the existing run: bags go through bag custody, and a piece count that
 * differs opens the existing bag exception. Renders nothing while the pilot
 * is Off for the property or the job has no laundry run.
 */
import * as React from "react";
import { QrCode } from "lucide-react";
import { MediaCapture, type CapturedMedia } from "@/components/v2/cleaner/media-capture";
import { EButton, ECard, ECardBody } from "@/components/v2/ui/primitives";
import { EToneNotice } from "@/components/v2/ui/tone-band";
import {
  LINEN_COUNT_STAGE_LABEL,
  LINEN_REPORT_REASONS,
  LINEN_REPORT_REASON_LABEL,
  pieceDifferences,
  stageComparedWith,
  totalPieces,
  type LinenCountStage,
  type LinenReportReason,
  type PieceCountLine,
} from "@/lib/linen/model";
import type { PieceCountResult, RunBag, RunLinenView } from "@/lib/linen/run";
import { LinenChoices, LinenStepper, linenFieldClass, linenHintClass, linenLabelClass, newRequestId, postLinen, useLinenResource, LinenStaleNotice } from "./linen-client";

const PHOTO_FOLDER = "laundry/linen";
const RUN_URL = "/api/linen/run";

type ReadyView = Extract<RunLinenView, { pilotOn: true }>;
export type RunLinenSide = "CLEANER" | "LAUNDRY_PICKUP" | "LAUNDRY_DROP";

const heading = "text-[0.9375rem] font-semibold text-[hsl(var(--e-foreground))]";

function Failure({ message }: { message: string | null }) {
  return message ? <p role="alert" className="text-[0.8125rem] font-medium text-[hsl(var(--e-danger))]">{message}</p> : null;
}

export function RunLinen({ query, side, disabled = false }: { query: { jobId: string } | { taskId: string }; side: RunLinenSide; disabled?: boolean }) {
  const search = "jobId" in query ? `jobId=${encodeURIComponent(query.jobId)}` : `taskId=${encodeURIComponent(query.taskId)}`;
  const { resource, reload } = useLinenResource<RunLinenView>(`${RUN_URL}?${search}`);

  if (resource.status === "loading") return null;
  if (resource.status === "failed") {
    return (
      <EToneNotice tone="attention" title="Linen could not be loaded">
        <p>{resource.error}</p>
        <EButton variant="outline" size="sm" className="mt-2" onClick={reload}>Try again</EButton>
      </EToneNotice>
    );
  }
  if (!resource.data.pilotOn) return null;
  const view = resource.data;
  const key = `${view.taskId}:${side}`;

  if (side === "CLEANER") {
    return (
      <div className="space-y-3">
        <LinenStaleNotice stale={resource.stale} reload={reload} />
        <LowSets view={view} />
        {view.method === "KIT" ? <BagsOut key={`bags:${key}`} view={view} disabled={disabled} onSaved={reload} /> : <PieceCount key={`count:${key}`} view={view} stage="CLEANER_PACKED" disabled={disabled} onSaved={reload} />}
        <ReportForm key={`report:${key}`} view={view} disabled={disabled} onSaved={reload} />
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <LinenStaleNotice stale={resource.stale} reload={reload} />
      {view.method === "KIT" ? (
        <BagsAtStop key={`bags:${key}`} view={view} side={side} disabled={disabled} onSaved={reload} />
      ) : (
        <PieceCount key={`count:${key}`} view={view} stage={side === "LAUNDRY_PICKUP" ? "LAUNDRY_RECEIVED" : "LAUNDRY_RETURNED"} disabled={disabled} onSaved={reload} />
      )}
    </div>
  );
}

function LowSets({ view }: { view: ReadyView }) {
  const short = view.beds.filter((bed) => bed.level === "SHORT");
  if (short.length === 0) return null;
  return (
    <EToneNotice tone="attention" title={`${short.map((bed) => bed.name).join(", ")}: no clean set on site`}>
      If there is nothing clean to put on the bed, tell the office now. The office already sees this warning.
    </EToneNotice>
  );
}

type BagPost = { error?: string };

async function postBagEvent(view: ReadyView, bag: { bagId: string; version: number; bedId: string | null }, status: "REGISTERED" | "PICKED_UP" | "RETURNED", location: string, note: string): Promise<string | null> {
  const result = await postLinen<BagPost>("/api/laundry/bag-custody", {
    requestId: newRequestId(),
    taskId: view.taskId,
    bagId: bag.bagId,
    expectedVersion: bag.version,
    status,
    observedAt: new Date().toISOString(),
    location,
    contents: null,
    itemCount: null,
    note,
    ...(bag.bedId ? { bedId: bag.bedId } : {}),
  });
  if (result.ok) return null;
  return result.error.replace(/^CONFLICT:\s*/, "");
}

const BAG_STATUS_WORDS: Record<string, string> = {
  REGISTERED: "Packed, waiting for pickup",
  PICKED_UP: "With the laundry",
  RETURNED: "Back at the property",
  UNKNOWN: "Not known",
};

/** Kit method, cleaner: say which bag holds each bed's set. */
function BagsOut({ view, disabled, onSaved }: { view: ReadyView; disabled: boolean; onSaved: () => void }) {
  const [typed, setTyped] = React.useState<Record<string, string>>({});
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const locked = disabled || saving;

  if (view.beds.length === 0) return null;

  const add = async (bedId: string, bedName: string) => {
    const bagId = (typed[bedId] ?? "").trim().toUpperCase();
    if (!/^[A-Z0-9 _.-]{1,80}$/.test(bagId)) return setError("Type the bag's number as printed on it: letters, numbers, spaces, dots and dashes.");
    setSaving(true);
    const failed = await postBagEvent(view, { bagId, version: 0, bedId }, "REGISTERED", "At the property", `Packed for ${bedName}`);
    setSaving(false);
    setError(failed);
    if (failed) return;
    setTyped((current) => ({ ...current, [bedId]: "" }));
    onSaved();
  };

  const scan = async (bedId: string, file: File | undefined) => {
    if (!file) return;
    setError(null);
    // The decoder lives with the laundry board; load it only when a photo is scanned.
    const text = await import("@/components/v2/laundry/laundry-board").then((module) => module.decodeQrFromFile(file)).catch(() => null);
    if (!text) return setError("No QR code was found in that photo. Type the bag's number instead.");
    setTyped((current) => ({ ...current, [bedId]: text.trim().slice(0, 80) }));
  };

  return (
    <ECard>
      <ECardBody className="space-y-3 pt-6">
        <h3 className={heading}>Bags going out</h3>
        <p className={linenHintClass}>One bag holds one bed&apos;s set. Scan or type each bag&apos;s number so the office knows which set is at the laundry.</p>
        <ul className="space-y-3">
          {view.beds.map((bed) => {
            const packed = view.bags.filter((bag) => bag.thisRun && bag.bedId === bed.id);
            return (
              <li key={bed.id} className="space-y-2 rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] p-3">
                <p className="text-[0.875rem]"><b className="font-[600]">{bed.name}</b>{bed.kitName ? <span className="text-[hsl(var(--e-muted-foreground))]"> · {bed.kitName}</span> : null}</p>
                {packed.map((bag) => (
                  <p key={bag.bagId} role="status" className="text-[0.8125rem] font-[550] text-[hsl(var(--e-success))]">Bag {bag.bagId} · {BAG_STATUS_WORDS[bag.status] ?? bag.status}</p>
                ))}
                <div className="flex gap-2">
                  <label className="min-w-0 flex-1">
                    <span className="sr-only">Bag number for {bed.name}</span>
                    <input className={linenFieldClass} value={typed[bed.id] ?? ""} disabled={locked} maxLength={80} placeholder="Bag number" autoCapitalize="characters" onChange={(event) => setTyped((current) => ({ ...current, [bed.id]: event.target.value }))} />
                  </label>
                  <label className={`inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-[var(--e-radius-sm)] border border-[hsl(var(--e-input))] focus-within:ring-2 focus-within:ring-[hsl(var(--e-ring))] ${locked ? "opacity-50" : ""}`}>
                    <QrCode className="h-5 w-5" aria-hidden />
                    <span className="sr-only">Scan the bag&apos;s QR code for {bed.name}</span>
                    <input type="file" accept="image/*" capture="environment" className="sr-only" disabled={locked} onChange={(event) => { void scan(bed.id, event.target.files?.[0]); event.target.value = ""; }} />
                  </label>
                  <EButton variant="outline" disabled={locked || !(typed[bed.id] ?? "").trim()} onClick={() => add(bed.id, bed.name)}>{packed.length ? "Add bag" : "Bag packed"}</EButton>
                </div>
              </li>
            );
          })}
        </ul>
        <Failure message={error} />
      </ECardBody>
    </ECard>
  );
}

/** Kit method, laundry team: scan each bag out at pickup and back at the drop. */
function BagsAtStop({ view, side, disabled, onSaved }: { view: ReadyView; side: RunLinenSide; disabled: boolean; onSaved: () => void }) {
  const [saving, setSaving] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const bags = view.bags.filter((bag) => bag.thisRun);
  const pickup = side === "LAUNDRY_PICKUP";
  const next = pickup ? "PICKED_UP" : "RETURNED";
  const ready = (bag: RunBag) => (pickup ? bag.status === "REGISTERED" : bag.status === "PICKED_UP");

  const record = async (bag: RunBag) => {
    setSaving(bag.bagId);
    const failed = await postBagEvent(view, bag, next, pickup ? "Collected from the property" : "Returned to the property", pickup ? "Scanned out at pickup" : "Scanned back at drop-off");
    setSaving(null);
    setError(failed);
    if (!failed) onSaved();
  };

  return (
    <ECard className="space-y-3 p-3">
      <h2 className="text-[0.875rem] font-[600]">Linen bags · {pickup ? "scan out" : "scan back"}</h2>
      {bags.length === 0 ? (
        <p className={linenHintClass}>The cleaner did not record a bag number for this run, so there is no bag to scan. The bag count above still applies.</p>
      ) : (
        <ul className="divide-y divide-[hsl(var(--e-border))]">
          {bags.map((bag) => (
            <li key={bag.bagId} className="flex items-center justify-between gap-3 py-2.5 text-[0.875rem]">
              <div className="min-w-0">
                <b className="font-[600]">Bag {bag.bagId}</b>
                <p className={linenHintClass}>{view.beds.find((bed) => bed.id === bag.bedId)?.name ?? "Bed not given"} · {BAG_STATUS_WORDS[bag.status] ?? bag.status}</p>
              </div>
              {ready(bag) ? (
                <EButton size="sm" className="min-h-11" disabled={disabled || saving !== null} onClick={() => record(bag)}>{saving === bag.bagId ? "Saving…" : pickup ? "Picked up" : "Returned"}</EButton>
              ) : (
                <span className="text-[0.8125rem] font-[550] text-[hsl(var(--e-success))]">{bag.status === next ? "Done" : ""}</span>
              )}
            </li>
          ))}
        </ul>
      )}
      <Failure message={error} />
    </ECard>
  );
}

function startingCounts(view: ReadyView, stage: LinenCountStage): Record<string, number> {
  const saved = view.counts.find((count) => count.stage === stage)?.lines;
  const before = stageComparedWith(stage);
  const earlier = before ? view.counts.find((count) => count.stage === before)?.lines : null;
  const source = saved ?? earlier ?? [];
  return Object.fromEntries(view.pieces.map((piece) => [piece.id, source.find((line) => line.pieceTypeId === piece.id)?.count ?? 0]));
}

/** Piece-count method: one count of the pieces in the bag at this stage. */
function PieceCount({ view, stage, disabled, onSaved }: { view: ReadyView; stage: LinenCountStage; disabled: boolean; onSaved: () => void }) {
  const [counts, setCounts] = React.useState<Record<string, number>>(() => startingCounts(view, stage));
  const [reason, setReason] = React.useState("");
  const [photos, setPhotos] = React.useState<CapturedMedia[]>([]);
  const [photoBusy, setPhotoBusy] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [requestId, setRequestId] = React.useState(newRequestId);
  const [message, setMessage] = React.useState<{ ok: boolean; text: string } | null>(null);
  const locked = disabled || saving;

  const cleaner = stage === "CLEANER_PACKED";
  const beforeStage = stageComparedWith(stage);
  const before = beforeStage ? view.counts.find((count) => count.stage === beforeStage) ?? null : null;
  const saved = view.counts.find((count) => count.stage === stage) ?? null;
  const lines: PieceCountLine[] = view.pieces.map((piece) => ({ pieceTypeId: piece.id, name: piece.name, count: counts[piece.id] ?? 0 }));
  const differences = before ? pieceDifferences(before.lines, lines) : [];
  const differs = (pieceTypeId: string) => differences.some((difference) => difference.pieceTypeId === pieceTypeId);

  if (view.pieces.length === 0) {
    return <EToneNotice tone="info" title="Pieces are not set up yet">The office has not listed the linen pieces, so there is nothing to count.</EToneNotice>;
  }

  const submit = async () => {
    if (photoBusy) return setMessage({ ok: false, text: "Wait for the photo to finish uploading." });
    if (differences.length === 0 && totalPieces(lines) === 0) return setMessage({ ok: false, text: "Count the pieces before saving. Nothing was counted." });
    if (differences.length && reason.trim().length < 3) return setMessage({ ok: false, text: "Say why the count is different." });
    if (differences.length && !photos[0]?.key) return setMessage({ ok: false, text: "Add a photo of the pieces." });
    setSaving(true);
    const result = await postLinen<{ count: PieceCountResult }>(RUN_URL, {
      action: "pieceCount",
      requestId,
      taskId: view.taskId,
      stage,
      lines: lines.map((line) => ({ pieceTypeId: line.pieceTypeId, count: line.count })),
      reason: differences.length ? reason.trim() : null,
      photoKey: differences.length ? photos[0]?.key ?? null : null,
    });
    setSaving(false);
    if (!result.ok) return setMessage({ ok: false, text: result.error });
    const outcome = result.data.count;
    setMessage({
      ok: true,
      text: outcome.exceptionId
        ? "Count saved. The office has been told it differs."
        : outcome.compared || cleaner
          ? "Count saved."
          : "Count saved. There was no earlier count to compare it with.",
    });
    setRequestId(newRequestId());
    setPhotos([]);
    setReason("");
    onSaved();
  };

  return (
    <ECard>
      <ECardBody className="space-y-3 pt-6">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className={heading}>{cleaner ? "Into the bag" : `Piece count · ${view.propertyName}`}</h3>
          <span className={linenHintClass}>{LINEN_COUNT_STAGE_LABEL[stage]}</span>
        </div>
        <p className={linenHintClass}>
          {cleaner
            ? "This client counts every piece. Count what goes into the bag; the laundry counts it again."
            : before
              ? "Count what is in the bag. A row that differs from the earlier count is marked."
              : "Count what is in the bag. Nobody counted it before you, so there is nothing to compare with."}
        </p>
        <ul className="divide-y divide-[hsl(var(--e-border))]">
          {view.pieces.map((piece) => {
            const usual = view.usual?.find((line) => line.pieceTypeId === piece.id)?.count;
            const earlier = before?.lines.find((line) => line.pieceTypeId === piece.id)?.count ?? (before ? 0 : null);
            const marked = differs(piece.id);
            return (
              <li key={piece.id} className={`-mx-2 flex items-center justify-between gap-3 rounded-[var(--e-radius-sm)] px-2 py-2 ${marked ? "bg-[hsl(var(--e-danger)/0.08)]" : ""}`}>
                <div className="min-w-0">
                  <b className="text-[0.875rem] font-[550]">{piece.name}</b>
                  <p className={linenHintClass}>
                    {cleaner ? (usual === undefined ? "No earlier count here" : `Usually ${usual} here`) : earlier === null ? "Not counted before" : `Earlier count ${earlier}${marked ? " · differs" : ""}`}
                  </p>
                </div>
                <LinenStepper value={counts[piece.id] ?? 0} label={piece.name} disabled={locked} onChange={(value) => { setMessage(null); setCounts((current) => ({ ...current, [piece.id]: value })); }} />
              </li>
            );
          })}
        </ul>
        <p className="flex justify-between border-t-2 border-[hsl(var(--e-foreground))] pt-2 text-[0.9375rem]"><span>Pieces in the bag</span><b className="tabular-nums">{totalPieces(lines)}</b></p>
        {differences.length ? (
          <div className="space-y-3">
            <label className="block space-y-1.5">
              <span className={linenLabelClass}>Why is it different? (required)</span>
              <input className={linenFieldClass} value={reason} maxLength={1000} disabled={locked} onChange={(event) => setReason(event.target.value)} placeholder="One fewer in the bag than counted" />
            </label>
            <div className="space-y-1.5">
              <p className={linenLabelClass}>Photo of the pieces (required)</p>
              <MediaCapture value={photos} onChange={setPhotos} onBusyChange={setPhotoBusy} disabled={locked} mode="photo" folder={PHOTO_FOLDER} multiple={false} stamp={{ tag: "laundry", reference: view.propertyName, contextLabel: "Linen piece count" }} />
            </div>
            <p className={linenHintClass}>Saved as a bag exception for the office today. You can still complete the {stage === "LAUNDRY_RETURNED" ? "drop-off" : "pickup"}.</p>
          </div>
        ) : null}
        {saved && !message ? <p role="status" className={linenHintClass}>A count of {saved.total} is already saved for this stage. Saving again adds a newer count.</p> : null}
        {message ? <p role={message.ok ? "status" : "alert"} className={`text-[0.8125rem] font-medium ${message.ok ? "text-[hsl(var(--e-success))]" : "text-[hsl(var(--e-danger))]"}`}>{message.text}</p> : null}
        <EButton className="min-h-12 w-full justify-center" variant={cleaner ? "outline" : "primary"} disabled={locked} onClick={submit}>{saving ? "Saving…" : "Save piece count"}</EButton>
      </ECardBody>
    </ECard>
  );
}

/** Cleaner: a kit was short, or a piece is stained or torn. A claim for the office, with a photo. */
function ReportForm({ view, disabled, onSaved }: { view: ReadyView; disabled: boolean; onSaved: () => void }) {
  const kit = view.method === "KIT";
  const [open, setOpen] = React.useState(false);
  const [bedId, setBedId] = React.useState(view.beds[0]?.id ?? "");
  const [pieceTypeId, setPieceTypeId] = React.useState("");
  const [quantity, setQuantity] = React.useState(1);
  const [reason, setReason] = React.useState<LinenReportReason>(kit ? "NOT_THERE" : "STAINED");
  const [photos, setPhotos] = React.useState<CapturedMedia[]>([]);
  const [photoBusy, setPhotoBusy] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [requestId, setRequestId] = React.useState(newRequestId);
  const [message, setMessage] = React.useState<{ ok: boolean; text: string } | null>(null);
  const locked = disabled || saving;

  const bed = view.beds.find((row) => row.id === bedId) ?? null;
  const offered = kit && bed?.kitItems.length ? bed.kitItems.map((item) => ({ id: item.pieceTypeId, name: item.pieceName })) : view.pieces;
  const piece = offered.find((row) => row.id === pieceTypeId) ?? null;
  const photoRequired = reason !== "NOT_THERE";

  if (view.pieces.length === 0) return null;

  const submit = async () => {
    if (!piece) return setMessage({ ok: false, text: "Choose the piece." });
    if (photoBusy) return setMessage({ ok: false, text: "Wait for the photo to finish uploading." });
    if (photoRequired && !photos[0]?.key) return setMessage({ ok: false, text: "Add a photo of the piece." });
    setSaving(true);
    const result = await postLinen<{ report: { id: string } }>(RUN_URL, {
      action: "report",
      requestId,
      jobId: view.jobId,
      bedId: bedId || null,
      pieceTypeId: piece.id,
      quantity,
      reason,
      photoKey: photos[0]?.key ?? null,
      note: null,
    });
    setSaving(false);
    if (!result.ok) return setMessage({ ok: false, text: result.error });
    setMessage({ ok: true, text: `Sent to the office: ${quantity} × ${piece.name}, ${LINEN_REPORT_REASON_LABEL[reason].toLowerCase()}.` });
    setRequestId(newRequestId());
    setPhotos([]);
    setQuantity(1);
    setPieceTypeId("");
    onSaved();
  };

  return (
    <ECard>
      <ECardBody className="space-y-3 pt-6">
        <h3 className={heading}>{kit ? "A kit is short?" : "Stained or torn?"}</h3>
        <p className={linenHintClass}>
          {kit ? "Only tell us when something is missing or damaged. A complete kit needs no report." : "Still put the piece in the bag and count it. Tell the office with a photo."}
        </p>
        {view.reports.length > 0 ? (
          <ul className="space-y-1 text-[0.8125rem]">
            {view.reports.map((report) => (
              <li key={report.id}>Sent: {report.quantity} × {report.pieceName}, {(LINEN_REPORT_REASON_LABEL[report.reason as LinenReportReason] ?? report.reason).toLowerCase()}{report.bedName ? `, ${report.bedName}` : ""}</li>
            ))}
          </ul>
        ) : null}
        {!open ? (
          <>
            {message ? <p role="status" className="text-[0.8125rem] font-medium text-[hsl(var(--e-success))]">{message.text}</p> : null}
            <EButton variant="outline" className="min-h-11 w-full justify-center" disabled={disabled} onClick={() => { setOpen(true); setMessage(null); }}>{kit ? "Report a short kit" : "Report a damaged piece"}</EButton>
          </>
        ) : (
          <div className="space-y-3">
            {view.beds.length > 0 ? (
              <label className="block space-y-1.5">
                <span className={linenLabelClass}>Which bed</span>
                <select className={linenFieldClass} value={bedId} disabled={locked} onChange={(event) => { setBedId(event.target.value); setPieceTypeId(""); }}>
                  {view.beds.map((row) => <option key={row.id} value={row.id}>{row.name}{row.kitName ? ` · ${row.kitName}` : ""}</option>)}
                  <option value="">Not one bed</option>
                </select>
              </label>
            ) : null}
            <div className="space-y-1.5">
              <p className={linenLabelClass}>Which piece</p>
              <LinenChoices label="Which piece" value={pieceTypeId || null} disabled={locked} onChange={setPieceTypeId} className="[&>button]:flex-none" options={offered.map((row) => ({ value: row.id, label: row.name }))} />
            </div>
            <div className="flex items-center justify-between gap-3">
              <p className={linenLabelClass}>How many</p>
              <LinenStepper value={quantity} min={1} max={50} label={piece?.name ?? "pieces"} disabled={locked} onChange={setQuantity} />
            </div>
            <div className="space-y-1.5">
              <p className={linenLabelClass}>What is wrong</p>
              <LinenChoices label="What is wrong" value={reason} disabled={locked} onChange={setReason} options={LINEN_REPORT_REASONS.map((value) => ({ value, label: LINEN_REPORT_REASON_LABEL[value] }))} />
            </div>
            <div className="space-y-1.5">
              <p className={linenLabelClass}>Photo {photoRequired ? "(required)" : "(optional: of the open kit)"}</p>
              <MediaCapture value={photos} onChange={setPhotos} onBusyChange={setPhotoBusy} disabled={locked} mode="photo" folder={PHOTO_FOLDER} multiple={false} stamp={{ tag: "laundry", reference: view.propertyName, contextLabel: "Linen report" }} />
            </div>
            {message && !message.ok ? <p role="alert" className="text-[0.8125rem] font-medium text-[hsl(var(--e-danger))]">{message.text}</p> : null}
            {message?.ok ? <p role="status" className="text-[0.8125rem] font-medium text-[hsl(var(--e-success))]">{message.text}</p> : null}
            <div className="flex flex-wrap gap-2">
              <EButton className="min-h-11 flex-1 justify-center" disabled={locked} onClick={submit}>{saving ? "Sending…" : "Send to the office"}</EButton>
              <EButton variant="ghost" className="min-h-11" disabled={locked} onClick={() => setOpen(false)}>Close</EButton>
            </div>
          </div>
        )}
      </ECardBody>
    </ECard>
  );
}

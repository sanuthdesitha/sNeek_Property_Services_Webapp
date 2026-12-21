"use client";
import { PHOTO_ASSIGNMENT_REQUEST_TIMEOUT_MS } from "@/lib/ai/runtime-limits";

/**
 * Bulk photo upload + categorise sheet (cleaner job form).
 *
 * The problem it solves: filing photos field-by-field means opening the phone
 * gallery once per upload section and hunting for the right shots each time. A
 * cleaner shooting 60 photos on a turnover did that 15+ times.
 *
 * Here the cleaner uploads the WHOLE batch once (same stamp → compress → POST
 * /api/uploads/direct pipeline `MediaCapture` uses — `prepareAndUploadFiles`,
 * never a second uploader), the results land in an unassigned `pool`, and then
 * they file them: multi-select photos → tap a destination field → assigned.
 * Assigned shots grey out (or hide) so only the unfiled ones remain in view,
 * and past decisions can be moved or returned to the pool at any time.
 *
 * All mutation rules live in `lib/cleaner/bulk-assign.ts` (pure + unit tested):
 * one media key is only ever in ONE place — the pool or exactly one field.
 * Assignment writes straight into the workspace's existing `UploadMap`, so
 * validation, autosave/draft and submit need no knowledge of this component.
 */
import * as React from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { z } from "zod";
import {
  AlertTriangle,
  Camera,
  Check,
  CheckCircle2,
  ImagePlus,
  Loader2,
  Square,
  Undo2,
  Trash2,
  X,
} from "lucide-react";
import { EBadge, EButton } from "@/components/v2/ui/primitives";
import { cn } from "@/lib/utils";
import type { StampOptions } from "@/lib/uploads/stamp";
import {
  prepareAndUploadFiles,
  type CaptureSource,
  type CapturedMedia,
} from "@/components/v2/cleaner/media-capture";
import type { UploadMap } from "@/components/v2/cleaner/form-renderer";
import { useEvidenceScope } from "./evidence-context";
import { cancelPendingEvidence, moveEvidence, moveEvidenceBatch, removeEvidence } from "@/lib/cleaner/evidence-client";
import { getEvidence } from "@/lib/cleaner/evidence-store";
import { releaseVolatileEvidence } from "@/lib/cleaner/evidence-volatile";
import { failureKindLabel } from "@/lib/uploads/upload-errors";
import { clearFailedUploadGroup, reportFailedUploads } from "@/lib/uploads/failed-uploads";
import { destinationOf, isLegacyEvidenceKey, type EvidenceDestination } from "@/lib/cleaner/evidence-destination";
import {
  addToPool,
  assignToField,
  assignmentIndex,
  nextUnmetField,
  shortfall,
  unassignKeys,
  type AssignField,
} from "@/lib/cleaner/bulk-assign";

export type BulkAssignField = AssignField;

/**
 * One picked file until it reaches the pool (2026-12-21). A file that fails
 * keeps its tile with the reason and a Remove button, instead of a spinner
 * that lasted until the whole batch finished.
 */
interface PendingUpload {
  id: string;
  name: string;
  file: File;
  source: CaptureSource;
  status: "uploading" | "failed" | "stopped" | "removing";
  /** Plain-words category, e.g. "Server needs fixing — tell the office". */
  label?: string;
  /** The actual reason from the phone or the server. */
  reason?: string;
  /** Device recovery record (durable original) for Remove. */
  captureId?: string;
  /** In-memory original that could not be saved on the phone. */
  volatileId?: string;
}

const proposalSchema = z.object({ captureId: z.string().min(1), key: z.string().min(1), version: z.number().int().nonnegative(), fieldId: z.string().min(1).nullable(), confidence: z.number().min(0).max(1), reason: z.string().max(2000) });
const proposalResponseSchema = z.object({ templateId: z.string(), formRevision: z.string(), draftIdentity: z.string(), minConfidence: z.number().min(0).max(1), proposals: z.array(proposalSchema).max(8) });
type PhotoProposal = z.infer<typeof proposalSchema>;

export function BulkPhotoAssign({
  open,
  onClose,
  pool,
  setPool,
  uploads,
  setUploads,
  fields,
  folder = "evidence",
  stamp,
  prepareAutoAssign,
}: {
  open: boolean;
  onClose: () => void;
  /** Uploaded-but-unfiled media. */
  pool: CapturedMedia[];
  setPool: (next: CapturedMedia[]) => void;
  /** The form's live upload map — assignment writes directly into it. */
  uploads: UploadMap;
  setUploads: (next: UploadMap) => void;
  /** Flat list of the form's upload fields, in form order. */
  fields: BulkAssignField[];
  folder?: string;
  /** Evidence-stamp context (address/reference) — same shape MediaCapture takes. */
  stamp?: StampOptions | null;
  /** Confirm the current answers are saved before the server derives destinations. */
  prepareAutoAssign?: () => Promise<void>;
}) {
  const evidenceScope = useEvidenceScope();
  const [preview, setPreview] = React.useState<CapturedMedia | null>(null);
  const [moving, setMoving] = React.useState(false);
  const [blockedRemoval, setBlockedRemoval] = React.useState<{ key: string; scope: string } | null>(null);
  const [selected, setSelected] = React.useState<string[]>([]);
  const [activeFieldId, setActiveFieldId] = React.useState<string | null>(null);
  const [hideAssigned, setHideAssigned] = React.useState(false);
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const [pending, setPending] = React.useState<PendingUpload[]>([]);
  /** Running batches; Stop uploads aborts them all. */
  const uploadControllers = React.useRef(new Set<AbortController>());
  // Failures of uploads outside job evidence are listed in the activity bar;
  // they belong to this panel and leave the list when it goes away.
  const failureGroup = `bulk:${React.useId()}`;
  React.useEffect(() => () => clearFailedUploadGroup(failureGroup), [failureGroup]);
  const [uploadNote, setUploadNote] = React.useState<string | null>(null);
  const [proposals, setProposals] = React.useState<PhotoProposal[]>([]);
  const [proposalScope, setProposalScope] = React.useState<string | null>(null);
  const [analysing, setAnalysing] = React.useState(false);
  const [aiNote, setAiNote] = React.useState<string | null>(null);
  const [minConfidence, setMinConfidence] = React.useState(0.8);
  const [batchSize, setBatchSize] = React.useState(4);
  const [analysisProgress, setAnalysisProgress] = React.useState({ completed: 0, total: 0 });
  const [applying, setApplying] = React.useState(false);
  const requestRef = React.useRef<{ id: number; controller?: AbortController }>({ id: 0 });
  const movingRef = React.useRef(false);
  const stopApplyingRef = React.useRef(false);
  const scopeKey = JSON.stringify([open, evidenceScope, fields.map(field => field.id)]);
  const scopeKeyRef = React.useRef(scopeKey); scopeKeyRef.current = scopeKey;
  const fieldsRef = React.useRef(fields); fieldsRef.current = fields;
  const uploadScopeKey = JSON.stringify(evidenceScope);
  const uploadScopeRef = React.useRef(uploadScopeKey); uploadScopeRef.current = uploadScopeKey;
  React.useEffect(() => { setPending([]); setBlockedRemoval(null); setSelected([]); setPreview(null); }, [uploadScopeKey]);
  const uploading = pending.some(item => item.status === "uploading");
  React.useEffect(() => {
    ++requestRef.current.id; requestRef.current.controller?.abort();
    stopApplyingRef.current = true;
    setProposals([]); setProposalScope(null); setAnalysing(false); setAiNote(null); setBatchSize(4); setAnalysisProgress({ completed: 0, total: 0 });
    return () => { ++requestRef.current.id; requestRef.current.controller?.abort(); stopApplyingRef.current = true; };
  }, [scopeKey]);

  React.useEffect(() => {
    if (preview && !pool.some(media => media.key === preview.key) && !Object.values(uploads).some(items => items.some(media => media.key === preview.key))) setPreview(null);
  }, [pool, uploads, preview]);
  const state = React.useMemo(() => ({ pool, uploads }), [pool, uploads]);
  const assignedBy = React.useMemo(() => assignmentIndex(uploads), [uploads]);
  const fieldById = React.useMemo(() => {
    const map = new Map<string, BulkAssignField>();
    for (const f of fields) map.set(f.id, f);
    return map;
  }, [fields]);

  /** Everything the cleaner can act on: unfiled first (newest first), then filed. */
  const gallery = React.useMemo(() => {
    const seen = new Set<string>();
    const out: Array<{ media: CapturedMedia; fieldId: string | null }> = [];
    for (const m of [...pool].reverse()) {
      if (!m || seen.has(m.key)) continue;
      seen.add(m.key);
      out.push({ media: m, fieldId: null });
    }
    for (const f of fields) {
      const list = uploads[f.id];
      if (!Array.isArray(list)) continue;
      for (const m of [...list].reverse()) {
        if (!m || seen.has(m.key)) continue;
        seen.add(m.key);
        out.push({ media: m, fieldId: f.id });
      }
    }
    return out;
  }, [pool, uploads, fields]);

  const visible = hideAssigned ? gallery.filter((g) => g.fieldId === null) : gallery;
  React.useEffect(() => {
    const available = new Set(gallery.filter(item => !hideAssigned || !item.fieldId).map(item => item.media.key));
    setSelected(current => current.filter(key => available.has(key)));
    setBlockedRemoval(current => current && available.has(current.key) ? current : null);
  }, [gallery, hideAssigned]);
  const unassignedCount = pool.length;
  const selectedSet = React.useMemo(() => new Set(selected), [selected]);

  // Reset transient UI whenever the sheet is reopened, and point the cleaner at
  // the first field still short of its minimum.
  React.useEffect(() => {
    if (!open) return;
    setSelected([]);
    setPickerOpen(false);
    setUploadNote(null);
    setActiveFieldId((prev) => prev ?? nextUnmetField(fields, uploads)?.id ?? fields[0]?.id ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const commit = React.useCallback(
    (next: { pool: CapturedMedia[]; uploads: UploadMap }) => {
      if (next.pool !== pool) setPool(next.pool);
      if (next.uploads !== uploads) setUploads(next.uploads);
    },
    [pool, uploads, setPool, setUploads]
  );

  /* ── Upload ───────────────────────────────────────────────────────────── */

  // Latest-value refs: uploads resolve out of order, so the queue must append to
  // the CURRENT pool rather than the pool captured when the batch started.
  const poolRef = React.useRef(pool);
  poolRef.current = pool;
  const uploadsRef = React.useRef(uploads);
  uploadsRef.current = uploads;

  function cancelAnalysis() {
    ++requestRef.current.id; requestRef.current.controller?.abort();
    setAnalysing(false); setAiNote("Analysis cancelled. Completed suggestions are ready to review; remaining photos stay unassigned.");
  }

  async function autoAssign() {
    if (!evidenceScope || analysing || movingRef.current || uploading) return;
    const scope = evidenceScope, startedScope = scopeKey;
    const id = ++requestRef.current.id;
    const controller = new AbortController(); requestRef.current.controller?.abort(); requestRef.current.controller = controller;
    const current = () => requestRef.current.id === id && scopeKeyRef.current === startedScope;
    const requestJson = async (url: string, init: RequestInit) => {
      let timedOut = false;
      const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, url.endsWith("/auto-assign") ? PHOTO_ASSIGNMENT_REQUEST_TIMEOUT_MS : 60_000);
      try { const response = await fetch(url, { ...init, signal: controller.signal }); return { response, body: await response.json() }; }
      catch (error) { if (timedOut) throw new Error("Analysis request timed out. Retry remaining photos or assign manually."); throw error; }
      finally { clearTimeout(timeout); }
    };
    setAnalysing(true); setAiNote(null); setAnalysisProgress({ completed: 0, total: 0 });
    try {
      if (!prepareAutoAssign) throw new Error("Save the current form and reopen bulk photos before auto assigning.");
      await prepareAutoAssign(); if (!current()) return;
      const headers = { "Content-Type": "application/json", "X-Cleaner-Draft-Identity": scope.draftIdentity };
      let { response: read, body: draft } = await requestJson(`/api/cleaner/jobs/${encodeURIComponent(scope.jobId)}/draft`, { headers, cache: "no-store" });
      if (!current()) return;
      if (!read.ok) throw new Error(draft.error || "Could not check saved photos. Try again.");
      const unassigned = new Set(poolRef.current.filter(media => media.kind === "image" && !assignmentIndex(uploadsRef.current)[media.key]).map(media => media.key));
      // Older saved pool uploads predate receipts. The server verifies ownership,
      // saved location and the exact stored image before acknowledging them.
      const receiptedKeys = new Set(Object.values(draft.draft?.evidenceReceipts ?? {}).map(value => (value as any)?.key));
      const legacyKeys = Array.from(unassigned).filter(key => !receiptedKeys.has(key) && isLegacyEvidenceKey(key));
      for (const key of legacyKeys) {
        if (!current()) return;
        if (!poolRef.current.some(media => media.key === key) || assignmentIndex(uploadsRef.current)[key]) continue;
        setAiNote("Verifying older uploaded photos. Originals stay in place; no files are uploaded again.");
        const captureId = crypto.randomUUID();
        const { response, body } = await requestJson(`/api/cleaner/jobs/${encodeURIComponent(scope.jobId)}/evidence`, {
          method: "POST", headers, body: JSON.stringify({ legacy: true, captureId, key,
            fieldId: "bulkPool", destination: { type: "bulkPool" }, templateId: scope.templateId, formRevision: scope.formRevision,
            name: (poolRef.current.find(media => media.key === key)?.name ?? "Photo").slice(0, 300) }),
        });
        if (!current()) return;
        if (!response.ok) throw new Error(body.error || "An older photo could not be verified. Originals are unchanged; retry or assign manually.");
        if (body.ok !== true || body.captureId !== captureId || body.key !== key || body.destination?.type !== "bulkPool" || body.version !== 0) throw new Error("Photo verification was not confirmed. Retry to check the saved receipt; no file was uploaded again.");
      }
      if (legacyKeys.length) {
        ({ response: read, body: draft } = await requestJson(`/api/cleaner/jobs/${encodeURIComponent(scope.jobId)}/draft`, { headers, cache: "no-store" }));
        if (!current()) return;
        if (!read.ok) throw new Error(draft.error || "Could not check verified photos. Try again.");
        setAiNote(null);
      }
      const photos = Object.entries(draft.draft?.evidenceReceipts ?? {}).flatMap(([captureId, value]) => {
        const receipt = value as any;
        return receipt && !receipt.detached && receipt.draftIdentity === scope.draftIdentity && receipt.formRevision === scope.formRevision && destinationOf(receipt).type === "bulkPool" && unassigned.has(receipt.key) && Number.isInteger(receipt.version ?? 0)
          ? [{ captureId, key: receipt.key as string, version: receipt.version ?? 0 }] : [];
      });
      if (!photos.length) throw new Error("No photos are eligible for auto assignment in this form. Photos from another cleaner, an older form version, or an unsupported upload need manual assignment or office review. Originals remain unchanged.");
      const held = proposalScope === startedScope ? proposals.filter(row => photos.some(photo => photo.captureId === row.captureId && photo.key === row.key && photo.version === row.version)) : [];
      setProposalScope(startedScope); setProposals(held);
      let remaining = photos.filter(photo => !held.some(row => row.captureId === photo.captureId));
      let completed = 0, total = remaining.length, limit = batchSize, adapted = false;
      setAnalysisProgress({ completed, total });
      while (remaining.length && current()) {
        const freshRemaining = remaining.filter(photo => poolRef.current.some(media => media.key === photo.key) && !assignmentIndex(uploadsRef.current)[photo.key]);
        total -= remaining.length - freshRemaining.length; remaining = freshRemaining;
        setAnalysisProgress({ completed, total });
        if (!remaining.length) break;
        const batch = remaining.slice(0, limit);
        const { response, body } = await requestJson(`/api/cleaner/jobs/${encodeURIComponent(scope.jobId)}/evidence/auto-assign`, { method: "POST", headers, body: JSON.stringify({ templateId: scope.templateId, formRevision: scope.formRevision, photos: batch }) });
        if (!current()) return;
        if (!response.ok) {
          // This validation failure occurs before provider work; only reduce once.
          if (response.status === 400 && !adapted && Number.isInteger(body.maxBatchSize) && body.maxBatchSize >= 1 && body.maxBatchSize < batch.length) {
            limit = body.maxBatchSize; adapted = true; setBatchSize(limit); continue;
          }
          throw new Error(body.error || "Auto assignment is unavailable. Retry remaining photos or assign manually.");
        }
        const result = proposalResponseSchema.safeParse(body);
        if (!result.success || result.data.templateId !== scope.templateId || result.data.formRevision !== scope.formRevision || result.data.draftIdentity !== scope.draftIdentity || result.data.proposals.length !== batch.length || new Set(result.data.proposals.map(row => row.captureId)).size !== batch.length || result.data.proposals.some(row => !batch.some(photo => photo.captureId === row.captureId && photo.key === row.key && photo.version === row.version) || (row.fieldId !== null && !fieldsRef.current.some(field => field.id === row.fieldId)))) throw new Error("Suggestions no longer match this form. Try again; no photos were assigned.");
        const fresh = result.data.proposals.filter(row => poolRef.current.some(media => media.key === row.key) && !assignmentIndex(uploadsRef.current)[row.key]);
        setMinConfidence(result.data.minConfidence); setProposals(previous => [...previous.filter(row => !fresh.some(next => next.captureId === row.captureId)), ...fresh]);
        completed += batch.length; remaining = remaining.slice(batch.length); setAnalysisProgress({ completed, total });
      }
      if (current()) setAiNote("Analysis complete. Review suggestions before filing; uncertain photos need a manual section choice.");
    } catch (error) {
      if (current()) setAiNote(error instanceof Error ? error.message : "Analysis failed. Try again or assign manually.");
    } finally { if (current()) setAnalysing(false); }
  }

  async function acceptProposals(rows: PhotoProposal[]) {
    if (!evidenceScope || movingRef.current) return;
    const scope = evidenceScope, startedScope = scopeKey;
    movingRef.current = true; stopApplyingRef.current = false; setMoving(true); setApplying(true); setAiNote(null);
    let count = 0;
    try {
      for (const row of rows) {
        if (stopApplyingRef.current || scopeKeyRef.current !== startedScope) break;
        const media = poolRef.current.find(media => media.key === row.key);
        if (!media || assignmentIndex(uploadsRef.current)[row.key] || !row.fieldId || !fieldsRef.current.some(field => field.id === row.fieldId)) continue;
        await moveEvidence(scope, media, { type: "bulkPool" }, { type: "formField", fieldId: row.fieldId }, { captureId: row.captureId, version: row.version });
        if (scopeKeyRef.current !== startedScope) break;
        // Another source may have updated the upload map while the receipt was saved.
        if (poolRef.current.some(item => item.key === row.key) && !assignmentIndex(uploadsRef.current)[row.key]) {
          const next = assignToField({ pool: poolRef.current, uploads: uploadsRef.current }, [row.key], row.fieldId);
          poolRef.current = next.pool; uploadsRef.current = next.uploads; commit(next); ++count;
        }
        setProposals(current => current.filter(item => item.captureId !== row.captureId));
      }
      if (scopeKeyRef.current === startedScope) setAiNote(`${count} photo${count === 1 ? "" : "s"} assigned. Select a filed photo to move it or undo with Unassign.`);
    } catch (error) {
      if (scopeKeyRef.current === startedScope) setAiNote(`${count} photo${count === 1 ? "" : "s"} assigned. ${error instanceof Error ? error.message : "Assignment was not confirmed. Refresh evidence before trying again."}`);
    } finally { movingRef.current = false; setMoving(false); setApplying(false); }
  }

  /** Adds finished media to the pool at once, against the latest pool. */
  const addFinished = React.useCallback((media: CapturedMedia[]) => {
    if (!media.length) return;
    const next = addToPool({ pool: poolRef.current, uploads: uploadsRef.current }, media).pool;
    poolRef.current = next;
    setPool(next);
  }, [setPool]);

  const runUpload = React.useCallback(
    async (items: PendingUpload[], signal: AbortSignal) => {
      if (evidenceScope === null) {
        setPending(prev => prev.filter(p => !items.some(item => item.id === p.id)));
        setUploadNote("Reload the current form before capturing evidence.");
        return;
      }
      const startedScope = JSON.stringify(evidenceScope);
      const updateItem = (id: string, patch: Partial<PendingUpload>) => setPending(prev => prev.map(p => (p.id === id ? { ...p, ...patch } : p)));
      if (evidenceScope) {
        const result = await prepareAndUploadFiles(items.map(item => item.file), { folder, stamp, source: items[0]?.source ?? "gallery",
          evidence: { ...evidenceScope, fieldId: "bulkPool", destination: { type: "bulkPool" } }, signal,
          // Each file reports as soon as it settles: finished photos join the
          // pool at once and a failed one shows why on its own tile.
          onFileSettled: event => {
            if (uploadScopeRef.current !== startedScope) return;
            const item = items[event.index];
            if (!item) return;
            if (event.status === "uploaded") {
              addFinished([event.media]);
              setPending(prev => prev.filter(p => p.id !== item.id));
            } else if (event.status === "not_started") {
              updateItem(item.id, { status: "stopped", label: "Stopped", reason: "Not uploaded. The original is kept on this phone.", captureId: event.captureId });
            } else {
              // A file cut off by Stop uploads is stopped, whatever error the abort produced.
              const stopped = event.failure.kind === "cancelled" || signal.aborted;
              updateItem(item.id, {
                status: stopped ? "stopped" : "failed",
                label: stopped ? "Stopped" : failureKindLabel(event.failure.kind),
                reason: stopped ? "Not uploaded. The original is kept on this phone." : event.failure.reason,
                captureId: event.failure.captureId,
                volatileId: event.failure.volatileId,
              });
            }
          } });
        if (uploadScopeRef.current !== startedScope) return;
        addFinished(result.results);
        // Anything left spinning (stopped before it was saved) is not uploading.
        setPending(prev => prev.map(p => (items.some(item => item.id === p.id) && p.status === "uploading"
          ? { ...p, status: "stopped", label: "Stopped", reason: "Not uploaded." } : p)));
        // Originals stay on the phone; the upload bar keeps a single Retry all.
        if (result.failedCount && !signal.aborted) setUploadNote(`${result.failedCount} ${result.failedCount === 1 ? "photo" : "photos"} did not upload. The reason is on each photo below. Use Retry all in the upload bar, or Remove.`);
        return;
      }
      const { results, failed } = await prepareAndUploadFiles(items.map(item => item.file), { folder, stamp, source: items[0]?.source ?? "gallery", signal });
      addFinished(results);
      setPending(prev => prev.flatMap(p => {
        const index = items.findIndex(item => item.id === p.id);
        if (index < 0) return [p];
        const failure = failed.find(f => f.file === items[index].file);
        if (failure) return [{ ...p, status: "failed" as const, label: failureKindLabel(failure.kind), reason: failure.reason }];
        return signal.aborted && !results.some(media => media.name === p.name) ? [{ ...p, status: "stopped" as const, label: "Stopped", reason: "Not uploaded." }] : [];
      }));
      if (failed.length) {
        setUploadNote(`${failed.length} ${failed.length === 1 ? "photo" : "photos"} did not upload. The reason is on each photo below. Use Retry all in the upload bar.`);
        reportFailedUploads(failed.map((failure, index) => ({
          id: `${failureGroup}:${Date.now().toString(36)}:${index}:${failure.name}`,
          group: failureGroup, name: failure.name, where: "Bulk photos",
          kind: failure.kind, retryable: failure.retryable, message: failure.reason,
          ...(items[0]?.source === "camera" ? { original: failure.file } : {}),
          retry: async () => {
            const again = await prepareAndUploadFiles([failure.file], { folder, stamp, source: items[0]?.source ?? "gallery" });
            if (again.results.length) {
              addFinished(again.results);
              setPending(prev => prev.filter(p => p.file !== failure.file));
              return { ok: true as const };
            }
            const next = again.failed[0];
            return { ok: false as const, kind: next?.kind ?? "needs_review", retryable: next?.retryable ?? true, message: next?.reason ?? "The upload was not confirmed." };
          },
        })));
      }
    },
    [folder, stamp, addFinished, evidenceScope, failureGroup]
  );

  function stopUploads() {
    uploadControllers.current.forEach(controller => controller.abort());
    setUploadNote("Stopping. Photos already uploaded stay; the rest keep their originals on this phone.");
  }

  /** Remove failed or stopped tiles; a saved original stays on the phone until cleared. */
  async function removePending(ids: string[]) {
    const targets = pending.filter(item => ids.includes(item.id) && (item.status === "failed" || item.status === "stopped"));
    if (!targets.length) return;
    if (targets.some(item => item.volatileId) && !window.confirm("Some of these photos were not saved on this phone. Remove them anyway? They will be lost unless they are still in your gallery.")) return;
    const startedScope = uploadScopeRef.current;
    setPending(prev => prev.map(p => (targets.some(t => t.id === p.id) ? { ...p, status: "removing" } : p)));
    const problems: string[] = [];
    for (const item of targets) {
      try {
        if (item.volatileId) releaseVolatileEvidence(item.volatileId);
        if (item.captureId && evidenceScope) {
          const record = await getEvidence(item.captureId);
          // Only a capture that never attached is cancelled; an attached one is in the pool already.
          if (record && !["attached", "detached"].includes(record.status)) await cancelPendingEvidence(record, evidenceScope);
        }
        if (uploadScopeRef.current !== startedScope) return;
        setPending(prev => prev.filter(p => p.id !== item.id));
      } catch (error) {
        if (uploadScopeRef.current !== startedScope) return;
        problems.push(`${item.name}: ${error instanceof Error ? error.message : "Removal was not confirmed."}`);
        setPending(prev => prev.map(p => (p.id === item.id ? { ...p, status: item.status } : p)));
      }
    }
    setUploadNote(problems.length ? `Not removed. ${problems.join(" ")} The original is kept.` : null);
  }

  function queueFiles(files: FileList | null, source: CaptureSource) {
    if (!files || files.length === 0 || movingRef.current) return;
    setUploadNote(null);
    const items: PendingUpload[] = Array.from(files).map((file, i) => ({
      id: `${Date.now().toString(36)}-${i}-${Math.random().toString(36).slice(2, 7)}`,
      name: file.name,
      file,
      source,
      status: "uploading",
    }));
    setPending((prev) => [...prev, ...items]);
    const controller = new AbortController();
    uploadControllers.current.add(controller);
    void runUpload(items, controller.signal).finally(() => uploadControllers.current.delete(controller));
  }


  /* ── Assignment ───────────────────────────────────────────────────────── */

  async function acknowledgeMoves(to: EvidenceDestination) {
    if (evidenceScope === null) throw new Error("Reload the current form before moving evidence.");
    if (!evidenceScope) return;
    const startedScope = scopeKey;
    const items = selected.flatMap(key => {
      const item = gallery.find(row => row.media.key === key);
      return item ? [{ media: item.media, from: item.fieldId ? { type: "formField" as const, fieldId: item.fieldId } : { type: "bulkPool" as const } }] : [];
    });
    await moveEvidenceBatch(evidenceScope, items, to, key => {
      const next = to.type === "formField" ? assignToField({ pool: poolRef.current, uploads: uploadsRef.current }, [key], to.fieldId) : unassignKeys({ pool: poolRef.current, uploads: uploadsRef.current }, [key]);
      poolRef.current = next.pool; uploadsRef.current = next.uploads; commit(next);
      setSelected(current => current.filter(item => item !== key));
    }, () => scopeKeyRef.current === startedScope);

  }
  async function assign(fieldId: string) {
    if (movingRef.current) return;
    if (selected.length === 0 || !fieldId) return;
    movingRef.current = true; setMoving(true);
    try {
    const startedScope = scopeKey;
    await acknowledgeMoves({ type: "formField", fieldId });
    if (scopeKeyRef.current !== startedScope) return;
    const next = assignToField({ pool: poolRef.current, uploads: uploadsRef.current }, selected, fieldId);
    commit(next);
    setSelected([]);
    setPickerOpen(false);
    // Assign-next loop: jump the highlight to the next field still short.
    setActiveFieldId(nextUnmetField(fields, next.uploads, fieldId)?.id ?? fieldId);
    } catch (error) { setUploadNote(error instanceof Error ? error.message : "Move failed. Reload evidence."); }
    finally { movingRef.current = false; setMoving(false); }
  }

  async function returnToPool() {
    if (movingRef.current) return;
    if (selected.length === 0) return;
    movingRef.current = true; setMoving(true);
    try {
    const startedScope = scopeKey;
    await acknowledgeMoves({ type: "bulkPool" });
    if (scopeKeyRef.current !== startedScope) return;
    commit(unassignKeys({ pool: poolRef.current, uploads: uploadsRef.current }, selected));
    setSelected([]);
    } catch (error) { setUploadNote(error instanceof Error ? error.message : "Move failed. Reload evidence."); }
    finally { movingRef.current = false; setMoving(false); }
  }

  function toggle(key: string) {
    setBlockedRemoval(current => current?.key === key ? null : current);
    setSelected((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  }

  const selectedAssignedCount = selected.filter((k) => assignedBy[k]).length;
  async function removePhotos(keys: string[], discardReference = false) {
    if (!evidenceScope || movingRef.current || analysing || uploading || !keys.length) return;
    keys = Array.from(new Set(keys)).filter(key => visible.some(item => item.media.key === key));
    if (!keys.length) return;
    if (!window.confirm(discardReference
      ? "Confirm this photo does not belong to this job. Discard only its reference from this draft? The original photo, its capture details and other jobs will stay unchanged. This does not approve it as evidence."
      : `Remove ${keys.length === 1 ? "this photo" : `${keys.length} photos`} from this draft? Original files will be kept.`)) return;
    const startedScope = scopeKey;
    setUploadNote(null);
    movingRef.current = true; setMoving(true);
    let completed = 0;
    try {
      for (const key of keys) {
        if (scopeKeyRef.current !== startedScope) break;
        if (!poolRef.current.some(item => item.key === key) && !Object.values(uploadsRef.current).some(items => items.some(item => item.key === key))) continue;
        await removeEvidence(evidenceScope, key, discardReference ? "Cleaner confirmed this photo does not belong to this job draft." : undefined);
        if (scopeKeyRef.current !== startedScope) break;
        const next = { pool: poolRef.current.filter(media => media.key !== key), uploads: Object.fromEntries(Object.entries(uploadsRef.current).map(([field, media]) => [field, media.filter(item => item.key !== key)])) };
        poolRef.current = next.pool; uploadsRef.current = next.uploads; commit(next);
        setSelected(current => current.filter(item => item !== key));
        setProposals(current => current.filter(item => item.key !== key));
        setBlockedRemoval(null);
        completed++;
      }
    } catch (error) {
      if (scopeKeyRef.current === startedScope) {
        setUploadNote(`${completed} of ${keys.length} removed. ${error instanceof Error ? error.message : "Removal failed."} Remaining photos were not processed.`);
        const mismatch = error as { key?: string; canDiscardReference?: boolean };
        setBlockedRemoval(mismatch.canDiscardReference && mismatch.key ? { key: mismatch.key, scope: startedScope } : null);
      }
    }
    finally { movingRef.current = false; setMoving(false); }
  }
  const sections = React.useMemo(() => {
    const order: string[] = [];
    const map = new Map<string, BulkAssignField[]>();
    for (const f of fields) {
      const title = f.sectionTitle || "Photos";
      if (!map.has(title)) {
        map.set(title, []);
        order.push(title);
      }
      map.get(title)!.push(f);
    }
    return order.map((title) => ({ title, fields: map.get(title)! }));
  }, [fields]);

  const reviewable = proposalScope === scopeKey ? proposals.filter(row => pool.some(media => media.key === row.key) && !assignedBy[row.key]) : [];
  const highConfidence = reviewable.filter(row => row.fieldId !== null && row.confidence >= minConfidence);
  if (!open) return null;

  return (
    <div role="dialog" aria-label="Bulk photos" aria-modal="true" className="fixed inset-0 z-[110] flex min-w-0 flex-col bg-[hsl(var(--e-background))] [overflow-wrap:anywhere]">
      <Dialog.Root open={Boolean(preview)} onOpenChange={open => { if (!open) setPreview(null); }}>
        <Dialog.Portal><Dialog.Overlay className="fixed inset-0 z-[120] bg-black/80" />
          <Dialog.Content data-skin="estate" data-portal-accent="cleaner" aria-describedby={undefined} className="fixed inset-4 z-[121] flex flex-col rounded-lg bg-[hsl(var(--e-surface))] p-4">
            <div className="flex items-center justify-between gap-3"><Dialog.Title className="truncate">{preview?.name || "Photo preview"}</Dialog.Title><Dialog.Close className="min-h-11 px-3">Close preview</Dialog.Close></div>
            {preview?.kind === "video" ? <video src={preview.url} controls playsInline className="min-h-0 flex-1 object-contain" /> : preview ? <img src={preview.url} alt={preview.name || "Photo preview"} className="min-h-0 flex-1 object-contain" /> : null}
            {preview ? <EButton disabled={moving} onClick={() => toggle(preview.key)}>{selectedSet.has(preview.key) ? "Deselect photo" : "Select photo"}</EButton> : null}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      {/* Header */}
      <div className="flex items-center justify-between gap-3 border-b border-[hsl(var(--e-border))] px-4 py-3">
        <div className="min-w-0">
          <p className="e-eyebrow">Bulk photos</p>
          <p className="truncate text-[0.9375rem] font-[600]">
            Unassigned: <span className="tabular-nums">{unassignedCount}</span>
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          disabled={moving}
          aria-label="Close bulk photos"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[hsl(var(--e-border))] text-[hsl(var(--e-muted-foreground))] hover:bg-[hsl(var(--e-muted))]"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex-1 space-y-5 overflow-y-auto px-4 pb-40 pt-4">
        {/* Step 1 — upload the whole batch in one go */}
        <section className="space-y-2">
          <p className="e-eyebrow">1 · Upload everything</p>
          <div className="flex flex-wrap gap-2">
            <PickerButton
              label="Choose photos"
              icon={<ImagePlus className="h-4 w-4" />}
              onFiles={(f) => queueFiles(f, "gallery")}
            />
            <PickerButton
              label="Take photos"
              icon={<Camera className="h-4 w-4" />}
              capture="environment"
              onFiles={(f) => queueFiles(f, "camera")}
            />
          </div>
          {pending.length > 0 ? (
            <PendingTiles
              items={pending}
              uploading={uploading}
              onStop={stopUploads}
              onRemove={ids => void removePending(ids)}
            />
          ) : null}
          {uploadNote ? (
            <p role="alert" className="text-[0.75rem] text-[hsl(var(--e-danger))]">{uploadNote}</p>
          ) : null}
        </section>

        <details aria-label="Auto assignment suggestions" className="min-w-0 space-y-3 rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] p-3">
          <summary className="cursor-pointer text-sm font-medium">Optional · Suggest photo sections</summary>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0"><p className="font-semibold">Auto assign photos</p><p className="text-xs text-[hsl(var(--e-muted-foreground))]">Analyse {pool.filter(media => media.kind === "image").length} unassigned photos in batches of up to {batchSize}. Existing suggestions are kept. Review before filing.</p></div>
            <EButton className="min-h-11" disabled={!evidenceScope || !prepareAutoAssign || analysing || moving || !pool.some(media => media.kind === "image") || uploading} onClick={() => void autoAssign()}>{analysing ? <><Loader2 className="h-4 w-4 animate-spin" />Analysing…</> : "Auto assign"}</EButton>
          </div>
          <p className="text-xs text-[hsl(var(--e-muted-foreground))]">Uses this property&apos;s reference photos and previous labelled submissions when available.</p>
          {analysing ? <EButton variant="outline" className="min-h-11" onClick={cancelAnalysis}>Cancel analysis</EButton> : null}
          {analysisProgress.total > 0 ? <p role="status" className="text-sm">Analysed {analysisProgress.completed} of {analysisProgress.total} photos.</p> : null}
          {aiNote ? <p role="status" className="text-sm">{aiNote}</p> : null}
          {highConfidence.length > 0 ? <EButton className="h-auto min-h-11 w-full whitespace-normal py-2" disabled={moving || analysing} onClick={() => void acceptProposals(highConfidence)}>Accept {highConfidence.length} high-confidence suggestion{highConfidence.length === 1 ? "" : "s"}</EButton> : null}
          {applying ? <EButton variant="outline" className="min-h-11 whitespace-normal" onClick={() => { stopApplyingRef.current = true; setAiNote("Stopping after the current photo is confirmed."); }}>Stop after current photo</EButton> : null}
          {reviewable.map(row => {
            const media = pool.find(media => media.key === row.key)!;
            const field = row.fieldId ? fieldById.get(row.fieldId) : undefined;
            return <article key={row.captureId} className="min-w-0 space-y-2 border-t border-[hsl(var(--e-border))] pt-3">
              <div className="flex min-w-0 items-start gap-3">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={media.url} alt={media.name || "Photo suggestion"} loading="lazy" decoding="async" className="h-16 w-16 shrink-0 rounded object-cover" />
                <div className="min-w-0"><p className="text-sm font-semibold">{field ? `${field.sectionTitle} · ${field.label}` : "Choose a section manually"}</p><p className="text-xs">{Math.round(row.confidence * 100)}% confidence{row.confidence < minConfidence ? " · Review needed" : ""}</p><p className="mt-1 text-sm">{row.reason}</p></div>
              </div>
              <div className="flex flex-wrap gap-2">
                {field ? <EButton className="min-h-11" variant="outline" disabled={moving || analysing} onClick={() => void acceptProposals([row])}>Accept suggestion</EButton> : <EButton className="min-h-11" variant="outline" disabled={moving} onClick={() => { setSelected([row.key]); setPickerOpen(true); }}>Choose section</EButton>}
                <EButton className="min-h-11" variant="ghost" disabled={moving} onClick={() => setProposals(current => current.filter(item => item.captureId !== row.captureId))}>Dismiss suggestion</EButton>
              </div>
            </article>;
          })}
        </details>

        {/* Step 2 — categorise */}
        <section className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <p className="e-eyebrow">2 · Categorise</p>
            <label className="inline-flex items-center gap-1.5 text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
              <input
                type="checkbox"
                checked={hideAssigned}
                disabled={moving}
                onChange={(e) => { setHideAssigned(e.target.checked); setSelected([]); setBlockedRemoval(null); }}
                className="h-3.5 w-3.5"
              />
              Hide assigned
            </label>
          </div>

          {visible.length === 0 ? (
            <p className="rounded-[var(--e-radius)] border border-dashed border-[hsl(var(--e-border))] px-3 py-6 text-center text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">
              {gallery.length === 0
                ? "Upload photos above, then tap them to file into sections."
                : "Everything is filed. Untick “Hide assigned” to review."}
            </p>
          ) : (
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6">
              {visible.map(({ media, fieldId }) => {
                const isSelected = selectedSet.has(media.key);
                const label = fieldId ? fieldById.get(fieldId)?.label ?? fieldId : null;
                return (
                  <div key={media.key} className="min-w-0 space-y-1">
                    <button
                      type="button"
                      disabled={moving}
                      role="checkbox"
                      aria-checked={isSelected}
                      onClick={() => toggle(media.key)}
                      aria-label={`Select ${media.name || "photo"}`}
                      className={cn(
                        "relative block w-full aspect-square overflow-hidden rounded-[var(--e-radius-sm)] border bg-[hsl(var(--e-surface-sunken))]",
                        isSelected
                          ? "border-[hsl(var(--e-gold))] ring-2 ring-[hsl(var(--e-gold))]"
                          : "border-[hsl(var(--e-border))]"
                      )}
                    >
                      {media.kind === "video" ? (
                        <video src={media.url} muted playsInline preload="metadata" className="h-full w-full object-cover" />
                      ) : (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={media.url}
                          alt={media.name || "photo"}
                          loading="lazy"
                          className={cn("h-full w-full object-cover", fieldId ? "opacity-40 grayscale" : null)}
                        />
                      )}
                      {isSelected ? (
                        <span className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-[hsl(var(--e-gold))] text-[hsl(var(--e-gold-foreground))]">
                          <Check className="h-3 w-3" />
                        </span>
                      ) : null}
                      {label ? (
                        <span className="absolute inset-x-0 bottom-0 line-clamp-1 bg-[hsl(var(--e-background)/0.8)] px-1 py-0.5 text-[0.5625rem] font-[600]">
                          {label}
                        </span>
                      ) : null}
                    </button>
                    <button type="button" onClick={() => setPreview(media)} className="min-h-11 w-full rounded border text-xs" aria-label={`Preview ${media.name || "photo"}`}>Preview</button>

                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Step 3 — destinations */}
        <section className="space-y-3">
          <p className="e-eyebrow">3 · Sections</p>
          {sections.length === 0 ? (
            <p className="text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">
              This form has no photo sections.
            </p>
          ) : (
            sections.map((section) => (
              <div key={section.title} className="space-y-1.5">
                <p className="text-[0.6875rem] uppercase tracking-[0.06em] text-[hsl(var(--e-text-faint))]">
                  {section.title}
                </p>
                {section.fields.map((field) => (
                  <FieldRow
                    key={field.id}
                    field={field}
                    media={uploads[field.id] ?? []}
                    active={activeFieldId === field.id}
                    short={shortfall(field, uploads)}
                    onSelect={() => setActiveFieldId(field.id)}
                  />
                ))}
              </div>
            ))
          )}
        </section>
      </div>

      {/* Sticky action footer */}
      <div className="border-t border-[hsl(var(--e-border))] bg-[hsl(var(--e-surface))] px-4 py-3">
        {blockedRemoval?.scope === scopeKey ? <div role="status" className="mb-3 rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] p-3 text-sm">
          <p>This photo has a different capture context. Discard it only if it does not belong to this job. The original and other jobs stay unchanged.</p>
          <EButton type="button" variant="outline" className="mt-2 min-h-11 h-auto whitespace-normal" disabled={moving} onClick={() => void removePhotos([blockedRemoval.key], true)}>Discard wrong draft reference</EButton>
        </div> : null}
        <div className="flex items-center justify-between gap-2 text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
          <span className="tabular-nums">
            {selected.length} selected
            {selectedAssignedCount > 0 ? ` · ${selectedAssignedCount} already filed` : ""}
          </span>
          {selected.length > 0 ? (
            <button type="button" disabled={moving} onClick={() => { setSelected([]); setBlockedRemoval(null); }} className="min-h-11 px-2 underline-offset-2 hover:underline">
              Clear selection
            </button>
          ) : null}
        </div>
        <div className="mt-2 flex flex-wrap gap-2">
          <EButton
            variant="gold"
            size="sm"
            className="h-auto min-h-11 w-full min-w-0 flex-none whitespace-normal py-2 sm:w-auto sm:flex-1"
            disabled={moving || selected.length === 0 || !activeFieldId}
            onClick={() => activeFieldId && assign(activeFieldId)}
          >
            <CheckCircle2 className="h-4 w-4" />
            Assign {selected.length || ""} to {activeFieldId ? fieldById.get(activeFieldId)?.label ?? "section" : "…"}
          </EButton>
          <EButton
            variant="outline"
            size="sm"
            disabled={moving || selected.length === 0 || fields.length === 0}
            onClick={() => setPickerOpen(true)}
          >
            Assign to…
          </EButton>
          <EButton
            variant="ghost"
            size="sm"
            disabled={moving || selectedAssignedCount === 0}
            onClick={returnToPool}
          >
            <Undo2 className="h-4 w-4" /> Unassign
          </EButton>
          <EButton variant="outline" size="sm" onClick={onClose} disabled={moving}>
            Done
          </EButton>
          {evidenceScope ? (
            <EButton type="button" variant="ghost" size="sm"
              className="min-h-11 text-[hsl(var(--e-danger))]"
              disabled={moving || analysing || uploading || !selected.length}
              onClick={() => void removePhotos(selected)}
            >
              <Trash2 aria-hidden="true" className="h-4 w-4" /> Remove selected
            </EButton>
          ) : null}
        </div>
      </div>

      {/* Field picker (flow b: pick photos first, then choose the destination) */}
      {pickerOpen ? (
        <div className="absolute inset-0 z-10 flex flex-col justify-end bg-[hsl(160_18%_8%/0.45)]">
          <div
            className="max-h-[70vh] overflow-y-auto rounded-t-[var(--e-radius)] border-t border-[hsl(var(--e-border))] bg-[hsl(var(--e-surface))] p-4"
            role="dialog"
            aria-modal="true"
          >
            <div className="mb-3 flex items-center justify-between">
              <p className="text-[0.9375rem] font-[600]">
                Move {selected.length} photo{selected.length === 1 ? "" : "s"} to…
              </p>
              <button
                type="button"
                onClick={() => setPickerOpen(false)}
                aria-label="Close picker"
                className="flex h-8 w-8 items-center justify-center rounded-full border border-[hsl(var(--e-border))]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-1.5">
              {sections.map((section) => (
                <div key={section.title} className="space-y-1">
                  <p className="text-[0.6875rem] uppercase tracking-[0.06em] text-[hsl(var(--e-text-faint))]">
                    {section.title}
                  </p>
                  {section.fields.map((field) => (
                    <button
                      key={field.id}
                      type="button"
                      onClick={() => assign(field.id)}
                      className="flex w-full items-center justify-between gap-2 rounded-[var(--e-radius-sm)] border border-[hsl(var(--e-border))] px-3 py-2 text-left text-[0.8125rem] hover:bg-[hsl(var(--e-muted))]"
                    >
                      <span className="min-w-0 truncate">{field.label}</span>
                      <CountChip field={field} count={(uploads[field.id] ?? []).length} />
                    </button>
                  ))}
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function CountChip({ field, count }: { field: BulkAssignField; count: number }) {
  const need = Math.max(field.minPhotos ?? 0, field.required ? 1 : 0);
  if (need === 0) return <EBadge tone="neutral">{count}</EBadge>;
  return (
    <EBadge tone={count >= need ? "success" : "warning"}>
      {count}/{need}
    </EBadge>
  );
}

function FieldRow({
  field,
  media,
  active,
  short,
  onSelect,
}: {
  field: BulkAssignField;
  media: CapturedMedia[];
  active: boolean;
  short: number;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className={cn(
        "flex w-full items-center gap-2 rounded-[var(--e-radius-sm)] border px-3 py-2 text-left",
        active
          ? "border-[hsl(var(--e-gold))] bg-[hsl(var(--e-gold-soft))]"
          : "border-[hsl(var(--e-border))] bg-[hsl(var(--e-surface))]"
      )}
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[0.8125rem] font-[550]">{field.label}</span>
        {media.length > 0 ? (
          <span className="mt-1 flex gap-1">
            {media.slice(0, 4).map((m) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                key={m.key}
                src={m.url}
                alt=""
                loading="lazy"
                className="h-8 w-8 rounded-[3px] object-cover"
              />
            ))}
            {media.length > 4 ? (
              <span className="flex h-8 items-center text-[0.625rem] text-[hsl(var(--e-muted-foreground))]">
                +{media.length - 4}
              </span>
            ) : null}
          </span>
        ) : (
          <span className="text-[0.6875rem] text-[hsl(var(--e-text-faint))]">
            {short > 0 ? `Needs ${short} more` : "No photos yet"}
          </span>
        )}
      </span>
      <CountChip field={field} count={media.length} />
    </button>
  );
}

function PickerButton({
  label,
  icon,
  capture,
  onFiles,
}: {
  label: string;
  icon: React.ReactNode;
  capture?: "environment" | "user";
  onFiles: (files: FileList | null) => void;
}) {
  return (
    <label className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-[var(--e-radius-sm)] border border-[hsl(var(--e-border-strong))] bg-[hsl(var(--e-surface))] px-3 text-[0.8125rem] font-[550]">
      <input
        type="file"
        accept="image/*"
        multiple
        {...(capture ? { capture } : {})}
        className="hidden"
        onChange={(e) => {
          onFiles(e.target.files);
          e.currentTarget.value = "";
        }}
      />
      {icon}
      {label}
    </label>
  );
}

/**
 * Files on their way to the pool (2026-12-21): a spinner while uploading, then
 * either gone (it joined the pool) or a tile that says why it did not upload,
 * with Remove. Stop uploads stops the rest; photos already uploaded stay.
 */
function PendingTiles({
  items,
  uploading,
  onStop,
  onRemove,
}: {
  items: PendingUpload[];
  uploading: boolean;
  onStop: () => void;
  onRemove: (ids: string[]) => void;
}) {
  const inFlight = items.filter(item => item.status === "uploading").length;
  const problems = items.filter(item => item.status === "failed" || item.status === "stopped");
  return (
    <div className="space-y-2 pt-1">
      <div className="flex flex-wrap items-center gap-2">
        <p role="status" className="min-w-0 flex-1 text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
          {inFlight ? `Uploading ${inFlight} ${inFlight === 1 ? "photo" : "photos"}. Finished photos appear below as they arrive.` : null}
          {inFlight && problems.length ? " " : null}
          {problems.length ? `${problems.length} did not upload.` : null}
        </p>
        {uploading ? (
          <EButton variant="outline" size="sm" className="min-h-11" onClick={onStop}>
            <Square aria-hidden="true" className="h-4 w-4" /> Stop uploads
          </EButton>
        ) : null}
        {problems.length > 1 ? (
          <EButton variant="outline" size="sm" className="min-h-11" onClick={() => onRemove(problems.map(item => item.id))}>
            <Trash2 aria-hidden="true" className="h-4 w-4" /> Remove all not uploaded
          </EButton>
        ) : null}
      </div>
      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4" aria-label="Photos being uploaded">
        {items.map(item => (
          <PendingTile key={item.id} item={item} onRemove={() => onRemove([item.id])} />
        ))}
      </ul>
    </div>
  );
}

function PendingTile({ item, onRemove }: { item: PendingUpload; onRemove: () => void }) {
  const problem = item.status === "failed" || item.status === "stopped";
  return (
    <li
      className={cn(
        "flex min-w-0 flex-col gap-1 rounded-[var(--e-radius-sm)] border p-2 text-[0.75rem]",
        item.status === "failed" ? "border-[hsl(var(--e-danger))]" : "border-[hsl(var(--e-border))]"
      )}
    >
      <span className="flex min-w-0 items-center gap-1.5">
        {item.status === "uploading" || item.status === "removing" ? (
          <Loader2 aria-hidden="true" className="h-4 w-4 shrink-0 animate-spin motion-reduce:animate-none" />
        ) : (
          <AlertTriangle aria-hidden="true" className={cn("h-4 w-4 shrink-0", item.status === "failed" ? "text-[hsl(var(--e-danger))]" : "text-[hsl(var(--e-muted-foreground))]")} />
        )}
        <span className="min-w-0 truncate font-[550]" title={item.name}>{item.name}</span>
      </span>
      <span className="text-[hsl(var(--e-muted-foreground))]">
        {item.status === "uploading" ? "Uploading…" : item.status === "removing" ? "Removing…" : item.label}
      </span>
      {problem && item.reason ? <span className="[overflow-wrap:anywhere]">{item.reason}</span> : null}
      {problem ? (
        <EButton variant="outline" size="sm" className="mt-auto min-h-11" onClick={onRemove} aria-label={`Remove ${item.name}`}>
          <Trash2 aria-hidden="true" className="h-4 w-4" /> Remove
        </EButton>
      ) : null}
    </li>
  );
}

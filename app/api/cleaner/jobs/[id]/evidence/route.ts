import { canCleanerDiscardReference } from "@/lib/cleaner/evidence-review";
import { saveDraftReferenceDiscard } from "@/lib/cleaner/evidence-review-service";
import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { Role, JobStatus, type Prisma } from "@prisma/client";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { cleanerDraftIdentity } from "@/lib/cleaner/draft-identity";
import { getSharedCleanerJobDraft, saveSharedCleanerJobDraft, withSharedCleanerJobDraftLock, type SharedCleanerJobDraftRecord } from "@/lib/cleaner/shared-job-draft";
import { resolveEffectiveJobForm } from "@/lib/forms/resolve-effective-job-form";
import { jobFormRevision } from "@/lib/forms/job-form-revision";
import { receiptBindsCapture } from "@/lib/cleaner/evidence-revision";
import { getTransactionAppSettings } from "@/lib/settings";
import { db } from "@/lib/db";
import { listCleanerJobTasks } from "@/lib/job-tasks/service";
import { parseJobInternalNotes } from "@/lib/jobs/meta";
import { guestSummaryFromReservation, resolveFinalCheckupItems } from "@/lib/forms/final-checkup";
import { isUploadFieldType } from "@/lib/forms/field-types";
import { publicUrl, resolveS3 } from "@/lib/s3";
import { unionMedia } from "@/lib/cleaner/draft-merge";
import { isTemplateNodeVisible } from "@/lib/forms/visibility";
import { jobFormProperty } from "@/lib/forms/job-form-property";
import { allowedUploadKind } from "@/lib/uploads/validate";
import { enqueueVideoCompression } from "@/lib/media/video-compression-queue";
import { isLaundryUpdateEligible } from "@/lib/laundry/eligibility";
import { EVIDENCE_ATTACH_BATCH_MAX } from "@/lib/cleaner/evidence-attach-batch";
import { evidenceDestinationSchema, destinationOf, destinationKey, destinationMedia, setDestinationMedia, removeEvidenceKeys } from "@/lib/cleaner/evidence-destination";

const schema = z.object({ captureId: z.string().uuid(), fieldId: z.string().min(1).max(200),
  legacy: z.boolean().optional(),
  destination: evidenceDestinationSchema.optional(),
  move: z.object({ from: evidenceDestinationSchema, version: z.number().int().nonnegative() }).optional(),
  templateId: z.string().min(1), formRevision: z.string().regex(/^[a-f0-9]{64}$/),
  key: z.string().min(1).max(1000), name: z.string().max(300) });
type AttachRequest = z.infer<typeof schema>;

const batchSchema = z.object({
  items: z.array(schema.refine(item => !item.move && !item.legacy, "Moves and legacy acknowledgements are sent one at a time."))
    .min(1).max(EVIDENCE_ATTACH_BATCH_MAX),
});

const json = (body: unknown, status = 200) => NextResponse.json(body, { status,
  headers: { "Cache-Control": "private, no-store", Vary: "Cookie" } });

/** The answer for one capture: the status and body a single attachment returns. */
interface AttachOutcome { status: number; body: Record<string, unknown> }
const outcome = (body: Record<string, unknown>, status = 200): AttachOutcome => ({ status, body });

type StoredObject = { ContentLength?: number; ContentType?: string };
type CleanerSession = Awaited<ReturnType<typeof requireRole>>;

/** Upload endpoints allocate exactly forms/job/capture/actor/filename. Never accept another actor's object. */
function ownsEvidenceKey(body: AttachRequest, jobId: string, userId: string): boolean {
  const segments = body.key.split("/");
  const safeKey = !/[\\\u0000- \u007f]/.test(body.key) && !segments.some(part => !part || part === "." || part === "..");
  const owned = body.legacy
    ? (segments.length === 3 && segments[0] === "forms" && segments[1] === userId)
      || (segments.length === 4 && segments[0] === "jobs" && segments[1] === jobId && segments[2] === userId)
    : segments.length === 5 && segments[0] === "forms" && segments[1] === jobId && segments[2] === body.captureId && segments[3] === userId;
  return safeKey && owned;
}

/** Ownership and the stored object, checked before the job lock. Returns the object or the refusal. */
async function verifyStoredEvidence(body: AttachRequest, jobId: string, session: CleanerSession,
  s3: Awaited<ReturnType<typeof resolveS3>>): Promise<{ object: StoredObject } | { refused: AttachOutcome }> {
  if (!ownsEvidenceKey(body, jobId, session.user.id)) return { refused: outcome({ error: "Invalid evidence ownership." }, 403) };
  let object: StoredObject;
  try { object = await s3.client.headObject({ Bucket: s3.bucket, Key: body.key }).promise(); }
  catch (error: any) {
    if (error?.code === "NotFound" || error?.statusCode === 404) return { refused: outcome({ error: "Uploaded evidence was not found. Keep the original and retry.", code: "EVIDENCE_OBJECT_MISSING" }, 409) };
    throw error;
  }
  if (!object.ContentLength) return { refused: outcome({ error: "Uploaded evidence could not be verified. Retry attachment." }, 409) };
  // A second, idempotent queue entry for evidence videos (the upload route
  // queues it first); it never blocks or fails the attachment.
  if (allowedUploadKind(object.ContentType ?? null, body.key) === "video") {
    await enqueueVideoCompression({ key: body.key, bytes: object.ContentLength, contentType: object.ContentType ?? null, uploadedById: session.user.id });
  }
  return { object };
}

/** Everything about the job and its form that every capture in the request is checked against. */
interface AttachContext {
  tx: Prisma.TransactionClient;
  jobId: string;
  session: CleanerSession;
  identity: string;
  job: NonNullable<Awaited<ReturnType<typeof loadJobWithProperty>>>;
  template: NonNullable<Awaited<ReturnType<typeof resolveEffectiveJobForm>>["template"]>;
  tasks: Awaited<ReturnType<typeof listCleanerJobTasks>>;
  revision: string;
  existing: Awaited<ReturnType<typeof getSharedCleanerJobDraft>>;
}

function loadJobWithProperty(tx: Prisma.TransactionClient, jobId: string) {
  return tx.job.findUnique({ where: { id: jobId }, include: { property: true } });
}

/** Locks and resolves the job's form once. Returns the context or a refusal that applies to every capture. */
async function loadAttachContext(tx: Prisma.TransactionClient, jobId: string, session: CleanerSession, identity: string): Promise<AttachContext | AttachOutcome> {
  // Hold the job against status transitions until this attachment commits.
  await tx.$queryRaw`SELECT "id" FROM "Job" WHERE "id" = ${jobId} FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "JobAssignment" WHERE "jobId" = ${jobId} ORDER BY "id" FOR SHARE`;
  const assigned = await tx.jobAssignment.findFirst({ where: { jobId, userId: session.user.id, removedAt: null }, select: { id: true } });
  if (!assigned) return outcome({ error: "Not assigned to this job." }, 403);
  let job = await loadJobWithProperty(tx, jobId);
  if (!job) return outcome({ error: "Job not found." }, 404);
  if (([JobStatus.SUBMITTED, JobStatus.QA_REVIEW, JobStatus.COMPLETED, JobStatus.INVOICED] as JobStatus[]).includes(job.status)) {
    return outcome({ error: "This job is finished. Keep the evidence for office review." }, 409);
  }
  await tx.$queryRaw`SELECT "id" FROM "Property" WHERE "id" = ${job.propertyId} FOR SHARE`;
  await tx.$queryRaw`SELECT "key" FROM "AppSetting" WHERE "key" = 'app' FOR SHARE`;
  await tx.$queryRaw`SELECT "id" FROM "FormTemplate" WHERE "serviceType"::text = ${job.jobType} ORDER BY "id" FOR SHARE`;
  await tx.$queryRaw`SELECT "id" FROM "JobTask" WHERE "jobId" = ${jobId} ORDER BY "id" FOR SHARE`;
  job = await loadJobWithProperty(tx, jobId);
  if (!job) return outcome({ error: "Job not found." }, 404);
  const settings = await getTransactionAppSettings(tx);
  const effective = await resolveEffectiveJobForm(job, settings, { database: tx });
  if (!effective.template || !effective.submittable) return outcome({ error: "The form changed. Keep the evidence for review." }, 409);
  const tasks = await listCleanerJobTasks(job.id, tx);
  const meta = parseJobInternalNotes(job.internalNotes);
  const adminTasks = tasks.filter(task => task.source === "ADMIN");
  const finalCheckupItems = resolveFinalCheckupItems(settings, { jobType: job.jobType }, {
    guestSummary: guestSummaryFromReservation(meta.reservationContext),
    adminRequests: (adminTasks.length ? adminTasks : meta.specialRequestTasks ?? []).map(task => ({ id: String(task.id), title: String(task.title ?? "") })),
  });
  const revision = jobFormRevision({ template: effective.template, job, settings, finalCheckupItems,
    canUseNoPhoto: settings.noPhotoExemptCleanerIds.includes(session.user.id) });
  const existing = await getSharedCleanerJobDraft(jobId, tx);
  return { tx, jobId, session, identity, job, template: effective.template, tasks, revision, existing };
}

/** The draft as attachments in this request change it. Written once at the end. */
interface WorkingDraft {
  state: Record<string, any>;
  receipts: NonNullable<SharedCleanerJobDraftRecord["evidenceReceipts"]>;
  changedCaptureIds: string[];
}

/** One capture against the shared context, exactly the checks a single attachment makes. */
async function applyAttachment(ctx: AttachContext, working: WorkingDraft, body: AttachRequest, object: StoredObject): Promise<AttachOutcome> {
  const { tx, job, template, tasks, revision, session, identity } = ctx;
  if (template.id !== body.templateId) return outcome({ error: "The form changed. Keep the evidence for review.", code: "FORM_CHANGED" }, 409);
  // Same form, different fingerprint: something the fingerprint covers (the
  // booking's guest summary, an office task, a property detail) changed while
  // this file was being captured or uploaded. Every check below still runs
  // against the current form, so the file is accepted only into a field that
  // exists, is visible and takes this kind of file. Moves stay exact.
  const revisionChanged = revision !== body.formRevision;
  if (revisionChanged && (body.move || body.legacy)) return outcome({ error: "The form was updated. Reload this job, then move the photo again.", code: "FORM_CHANGED" }, 409);
  const state = working.state;
  const target = destinationOf(body);
  const answers = (state.answers ?? {}) as Record<string, unknown>;
  const property = jobFormProperty(template.schema, job.property);
  const laundryReady = (state.laundry as any)?.outcome === "READY_FOR_PICKUP";
  let destination: any = null;
  let destinationVisible = false;
  function visit(node: any, parentVisible = true) {
    if (!node || typeof node !== "object") return;
    const visible = parentVisible && isTemplateNodeVisible(node, answers, property, laundryReady);
    if (target.type === "formField" && node.id === target.fieldId && isUploadFieldType(node.type)) { destination = node; destinationVisible = visible; }
    for (const key of ["sections", "fields", "children"]) if (Array.isArray(node[key])) node[key].forEach((child: any) => visit(child, visible));
  }
  visit(template.schema);
  if (target.type === "bulkPool") { destination = { type: "photo" }; destinationVisible = true; }
  if (target.type === "jobTask" && tasks.some(task => task.id === target.taskId)) { destination = { type: "photo" }; destinationVisible = true; }
  if (target.type === "laundry" && isLaundryUpdateEligible(job, job.property)) { destination = { type: "photo", maxFiles: 1 }; destinationVisible = true; }
  if (target.type === "carryForwardNew") { destination = { type: "photo" }; destinationVisible = true; }
  if (!destination) return outcome({ error: "This evidence field no longer exists. Keep the file for review." }, 409);
  const receipts = working.receipts;
  const kind = allowedUploadKind(object.ContentType ?? null, body.key);
  const allowedKind = destination.type === "file" || (destination.mediaMode === "both" ? kind !== "file" : destination.type === "video" ? kind === "video" : kind === "image");
  if (!kind || !allowedKind) return outcome({ error: "This file type does not match the evidence field. Keep the original for review." }, 409);
  const verifiedMedia = { key: body.key, url: publicUrl(body.key), kind, name: body.name };
  const known = receipts[body.captureId];
  if (body.legacy) {
    if (kind !== "image") return outcome({ error: "Only saved legacy photos can be acknowledged." }, 409);
    if (Object.entries(receipts).some(([id, receipt]) => id !== body.captureId && receipt.key === body.key)) return outcome({ error: "This photo already has an evidence receipt. Refresh before assigning it." }, 409);
    if (!known) {
      const pool = destinationMedia(state, { type: "bulkPool" });
      const otherDestinations = [
        ...Object.keys((state.uploads ?? {}) as object).map(fieldId => ({ type: "formField" as const, fieldId })),
        ...Object.keys((state.taskDrafts ?? {}) as object).map(taskId => ({ type: "jobTask" as const, taskId })),
        { type: "laundry" as const }, { type: "carryForwardNew" as const },
      ];
      if (target.type !== "bulkPool" || !pool.some(media => media?.key === body.key && media.kind === "image")
        || otherDestinations.some(destination => destinationMedia(state, destination).some(media => media?.key === body.key))) {
        return outcome({ error: "This photo must already be saved only in this job's unassigned pool. Refresh before assigning it." }, 409);
      }
    }
  }
  if (known) {
    if (known.detached) return outcome({ error: "This attachment was explicitly removed. Keep the original for review." }, 409);
    if (known.key !== body.key || (!body.move && !receiptBindsCapture(known, body.formRevision, revision)) || known.draftIdentity !== identity) return outcome({ error: "Evidence receipt conflict. Keep the file for review." }, 409);
    const same = destinationKey(destinationOf(known)) === destinationKey(target);
    if (!body.move && !same) return outcome({ error: "Evidence moved in another tab. Reload its current destination." }, 409);
    if (!body.move || (same && known.formRevision === revision && (known.version ?? 0) === body.move.version + 1)) return outcome({ ok: true, captureId: body.captureId, key: body.key, media: verifiedMedia, destination: target, version: known.version ?? 0 });
    if ((known.version ?? 0) !== body.move.version || destinationKey(destinationOf(known)) !== destinationKey(body.move.from)) return outcome({ error: "Evidence changed in another tab. Reload before moving it." }, 409);
    if (![destinationOf(known).type, target.type].every(type => type === "bulkPool" || type === "formField")) return outcome({ error: "Evidence cannot move between these destinations." }, 409);
  }
  else if (body.move) return outcome({ error: "Attachment must be acknowledged before moving it." }, 409);
  // Usually the draft save that reveals this field has not landed yet; the
  // phone retries shortly. The code marks it as passing, not a refusal.
  if (!destinationVisible) return outcome({ error: "This field is not active in the saved job answers. Save the current answers, then retry attachment.", code: "EVIDENCE_FIELD_INACTIVE" }, 409);
  const movedState = removeEvidenceKeys(state, new Set([body.key]));
  const media = unionMedia(destinationMedia(movedState, target), [verifiedMedia]);
  if (Number(destination.maxFiles) > 0 && media.length > Number(destination.maxFiles)) return outcome({ error: "This field already has its maximum files. Keep this file for review." }, 409);
  if (known && known.formRevision !== revision) {
    await tx.auditLog.create({ data: { userId: session.user.id, jobId: ctx.jobId, entity: "CleanerDraftEvidence", entityId: body.key, action: "EVIDENCE_BINDING_REVALIDATED", before: { formRevision: known.formRevision, destination: destinationOf(known) }, after: { formRevision: revision, destination: target, originalRetained: true } } });
  }
  if (!known && revisionChanged) {
    await tx.auditLog.create({ data: { userId: session.user.id, jobId: ctx.jobId, entity: "CleanerDraftEvidence", entityId: body.key, action: "EVIDENCE_BINDING_REVALIDATED", before: { formRevision: body.formRevision, destination: target }, after: { formRevision: revision, destination: target, originalRetained: true, reason: "FORM_REVISION_CHANGED_DURING_CAPTURE" } } });
  }
  const version = known ? (known.version ?? 0) + 1 : 0;
  const captureContext = known
    ? known.captureContext ?? { formRevision: known.formRevision, draftIdentity: known.draftIdentity }
    : revisionChanged ? { formRevision: body.formRevision, draftIdentity: identity } : undefined;
  working.receipts = { ...receipts, [body.captureId]: { ...(captureContext ? { captureContext } : {}), key: body.key, fieldId: body.fieldId, destination: target, version, formRevision: revision, draftIdentity: identity } };
  working.state = setDestinationMedia(movedState, target, media);
  working.changedCaptureIds.push(body.captureId);
  return outcome({ ok: true, captureId: body.captureId, key: body.key, media: verifiedMedia, destination: target, version, formRevision: revision });
}

/** Writes the draft once if any capture in the request changed it. */
async function saveWorkingDraft(ctx: AttachContext, working: WorkingDraft) {
  if (!working.changedCaptureIds.length) return;
  const updatedAt = new Date().toISOString();
  await saveSharedCleanerJobDraft(ctx.jobId, {
    updatedAt, updatedByUserId: ctx.session.user.id, updatedByName: ctx.session.user.name ?? "Cleaner",
    editorSessionId: ctx.existing?.editorSessionId ?? `evidence:${working.changedCaptureIds[0]}`,
    evidenceReceipts: working.receipts,
    state: { ...working.state, updatedAt },
  }, ctx.tx);
}

function newWorkingDraft(ctx: AttachContext): WorkingDraft {
  return { state: ctx.existing?.state ?? {}, receipts: ctx.existing?.evidenceReceipts ?? {}, changedCaptureIds: [] };
}

/** How many stored-object checks run at once before the lock. */
const HEAD_CONCURRENCY = 6;

async function mapBounded<T, R>(items: T[], width: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, async () => {
    while (next < items.length) { const index = next++; results[index] = await run(items[index]); }
  }));
  return results;
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const session = await requireRole([Role.CLEANER]);
    const raw = await req.json();
    const isBatch = raw && typeof raw === "object" && Array.isArray((raw as { items?: unknown }).items);
    const items: AttachRequest[] = isBatch ? batchSchema.parse(raw).items : [schema.parse(raw)];
    const identity = cleanerDraftIdentity(session, params.id);
    if (req.headers.get("X-Cleaner-Draft-Identity") !== identity) return json({ error: "Account changed. Reload this job." }, 409);
    if (!isBatch && !ownsEvidenceKey(items[0], params.id, session.user.id)) return json({ error: "Invalid evidence ownership." }, 403);
    const initialAssignment = await db.jobAssignment.findFirst({ where: { jobId: params.id, userId: session.user.id, removedAt: null }, select: { id: true } });
    if (!initialAssignment) return json({ error: "Not assigned to this job." }, 403);
    const s3 = await resolveS3();
    const verified = await mapBounded(items, HEAD_CONCURRENCY, item => verifyStoredEvidence(item, params.id, session, s3));
    if (!isBatch) {
      const only = verified[0];
      if ("refused" in only) return json(only.refused.body, only.refused.status);
      return await withSharedCleanerJobDraftLock(params.id, async tx => {
        const ctx = await loadAttachContext(tx, params.id, session, identity);
        if ("status" in ctx) return json(ctx.body, ctx.status);
        const working = newWorkingDraft(ctx);
        const result = await applyAttachment(ctx, working, items[0], only.object);
        await saveWorkingDraft(ctx, working);
        return json(result.body, result.status);
      }, undefined, ATTACH_TRANSACTION);
    }
    const outcomes: Array<AttachOutcome | null> = verified.map(entry => "refused" in entry ? entry.refused : null);
    const pending = items.map((item, index) => ({ item, index, entry: verified[index] })).filter(row => outcomes[row.index] === null);
    if (pending.length) {
      await withSharedCleanerJobDraftLock(params.id, async tx => {
        const ctx = await loadAttachContext(tx, params.id, session, identity);
        if ("status" in ctx) { pending.forEach(row => { outcomes[row.index] = ctx; }); return; }
        const working = newWorkingDraft(ctx);
        for (const row of pending) {
          if ("refused" in row.entry) continue;
          outcomes[row.index] = await applyAttachment(ctx, working, row.item, row.entry.object);
        }
        await saveWorkingDraft(ctx, working);
      }, undefined, ATTACH_TRANSACTION);
    }
    return json({ ok: true, results: items.map((item, index) => {
      const result = outcomes[index] ?? outcome({ error: "Evidence attachment was not confirmed. Keep the file and retry.", code: "EVIDENCE_ATTACH_UNAVAILABLE" }, 503);
      return { captureId: item.captureId, status: result.status, body: result.body };
    }) });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message === "UNAUTHORIZED" || message === "FORBIDDEN") return json({ error: message }, message === "UNAUTHORIZED" ? 401 : 403);
    if (error instanceof z.ZodError || error instanceof SyntaxError) return json({ error: "Invalid evidence request." }, 400);
    // A storage check that did not answer, a busy draft lock or a timed-out
    // transaction: nothing was attached, and the phone retries the same
    // capture (attachment is idempotent per capture id and key).
    return NextResponse.json({ error: "Evidence attachment was not confirmed. Keep the file and retry.", code: "EVIDENCE_ATTACH_UNAVAILABLE" }, {
      status: 503, headers: { "Cache-Control": "private, no-store", Vary: "Cookie", "Retry-After": "2" },
    });
  }
}

/**
 * Prisma's interactive-transaction defaults (2 s to get a connection, 5 s to
 * finish) are short for this one: it waits for the job's draft lock, which a
 * draft save or another attachment may hold, then resolves the whole form. A
 * batch of photos attaching while the draft autosaves timed out and reported
 * "not confirmed" for evidence that was safely in storage.
 */
const ATTACH_TRANSACTION = { maxWait: 10_000, timeout: 20_000 };

export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const session = await requireRole([Role.CLEANER]);
    const body = z.object({ discardReference: z.boolean().optional(), reason: z.string().trim().min(10).max(1000).optional(), cancelPending: z.boolean().optional(), key: z.string().min(1).max(1000).optional(), captureId: z.string().uuid().optional(), templateId: z.string().min(1).optional(), formRevision: z.string().min(1) }).refine(value => value.cancelPending ? Boolean(value.captureId && value.templateId) : Boolean(value.key)).parse(await req.json());
    const identity = cleanerDraftIdentity(session, params.id);
    if (req.headers.get("X-Cleaner-Draft-Identity") !== identity) return json({ error: "Account changed. Reload this job." }, 409);
    return await withSharedCleanerJobDraftLock(params.id, async tx => {
      await tx.$queryRaw`SELECT "id" FROM "Job" WHERE "id" = ${params.id} FOR UPDATE`;
      await tx.$queryRaw`SELECT "id" FROM "JobAssignment" WHERE "jobId" = ${params.id} ORDER BY "id" FOR SHARE`;
      const assigned = await tx.jobAssignment.findFirst({ where: { jobId: params.id, userId: session.user.id, removedAt: null }, select: { id: true } });
      if (!assigned) return json({ error: "Not assigned to this job." }, 403);
      const job = await tx.job.findUnique({ where: { id: params.id }, select: { status: true } });
      if (!job || ([JobStatus.SUBMITTED, JobStatus.QA_REVIEW, JobStatus.COMPLETED, JobStatus.INVOICED] as JobStatus[]).includes(job.status)) return json({ error: "This job is finished." }, 409);
      const existing = await getSharedCleanerJobDraft(params.id, tx);
      if (body.discardReference) {
        if (body.cancelPending || !body.key || !body.reason) return json({ error: "Explain why this reference does not belong to the draft." }, 400);
        const entries = Object.values(existing?.evidenceReceipts ?? {}).filter(receipt => receipt.key === body.key);
        if (entries.length && entries.every(receipt => receipt.detached)) return json({ ok: true, key: body.key, discardedReference: true });
        if (!canCleanerDiscardReference(existing, body.key, params.id, session.user.id)) return json({ error: "Office review is needed. Ask the office to open this job's Forms & report → Draft evidence review." }, 409);
        await saveDraftReferenceDiscard(tx, params.id, existing, { key: body.key, reason: body.reason,
          actorId: session.impersonation?.actorId ?? session.user.id, actorName: session.user.name ?? "Cleaner", effectiveUserId: session.user.id,
          formRevision: body.formRevision, draftIdentity: identity, office: false });
        return json({ ok: true, key: body.key, discardedReference: true });
      }
      if (body.cancelPending && body.captureId) {
        if (!body.templateId) return json({ error: "Current form is required to cancel a capture." }, 400);
        const fullJob = await tx.job.findUnique({ where: { id: params.id }, include: { property: true } });
        if (!fullJob) return json({ error: "Job not found." }, 404);
        await tx.$queryRaw`SELECT "id" FROM "Property" WHERE "id" = ${fullJob.propertyId} FOR SHARE`;
        await tx.$queryRaw`SELECT "key" FROM "AppSetting" WHERE "key" = 'app' FOR SHARE`;
        await tx.$queryRaw`SELECT "id" FROM "FormTemplate" WHERE "serviceType"::text = ${fullJob.jobType} ORDER BY "id" FOR SHARE`;
        await tx.$queryRaw`SELECT "id" FROM "JobTask" WHERE "jobId" = ${params.id} ORDER BY "id" FOR SHARE`;
        const freshJob = await tx.job.findUnique({ where: { id: params.id }, include: { property: true } });
        if (!freshJob) return json({ error: "Job not found." }, 404);
        const settings = await getTransactionAppSettings(tx);
        const effective = await resolveEffectiveJobForm(freshJob, settings, { database: tx });
        const tasks = await listCleanerJobTasks(params.id, tx);
        const meta = parseJobInternalNotes(freshJob.internalNotes);
        const adminTasks = tasks.filter(task => task.source === "ADMIN");
        const finalCheckupItems = resolveFinalCheckupItems(settings, { jobType: freshJob.jobType }, {
          guestSummary: guestSummaryFromReservation(meta.reservationContext),
          adminRequests: (adminTasks.length ? adminTasks : meta.specialRequestTasks ?? []).map(task => ({ id: String(task.id), title: String(task.title ?? "") })),
        });
        if (!effective.template || !effective.submittable || effective.template.id !== body.templateId) return json({ error: "The form changed. Keep the original for review.", code: "FORM_CHANGED" }, 409);
        const currentRevision = jobFormRevision({ template: effective.template, job: freshJob, settings, finalCheckupItems, canUseNoPhoto: settings.noPhotoExemptCleanerIds.includes(session.user.id) });
        const known = existing?.evidenceReceipts?.[body.captureId];
        const key = body.key ?? known?.key ?? `forms/${params.id}/${body.captureId}/${session.user.id}/cancelled`;
        const parts = key.split("/");
        const ownedCaptureKey = parts.length === 5 && parts[0] === "forms" && parts[1] === params.id && parts[2] === body.captureId && parts[3] === session.user.id && !parts.some(part => !part || part === "." || part === "..") && !/[\\\u0000-\u0020\u007f]/.test(key);
        if (!known && !ownedCaptureKey) return json({ error: "Invalid evidence ownership." }, 403);
        if (known && (known.draftIdentity !== identity || !receiptBindsCapture(known, body.formRevision, currentRevision) || (body.key && body.key !== known.key && !(known.detached && ownedCaptureKey)))) return json({ error: "Evidence receipt conflict. Keep the original." }, 409);
        // A late allocation cannot undo a capture cancellation or make its
        // retry fail merely because the first tombstone preceded allocation.
        if (known?.detached) return json({ ok: true, captureId: body.captureId, detached: true });
        if (Object.entries(existing?.evidenceReceipts ?? {}).some(([id, receipt]) => id !== body.captureId && receipt.key === key)) return json({ error: "Evidence receipt conflict. Keep the original." }, 409);
        await saveSharedCleanerJobDraft(params.id, { ...existing, updatedAt: new Date().toISOString(), updatedByUserId: session.user.id, updatedByName: session.user.name ?? "Cleaner", editorSessionId: existing?.editorSessionId ?? `evidence:${body.captureId}`,
          evidenceReceipts: { ...existing?.evidenceReceipts, [body.captureId]: { ...known, key, fieldId: known?.fieldId ?? "cancelled", formRevision: known?.formRevision ?? currentRevision, ...(!known && body.formRevision !== currentRevision ? { captureContext: { formRevision: body.formRevision, draftIdentity: identity } } : {}), draftIdentity: identity, detached: true } },
          state: removeEvidenceKeys(existing?.state ?? {}, new Set([key])) }, tx);
        return json({ ok: true, captureId: body.captureId, detached: true });
      }
      const entries = Object.entries(existing?.evidenceReceipts ?? {}).filter(([, receipt]) => receipt.key === body.key);
      if (!existing) return json({ code: "EVIDENCE_CONTEXT_MISMATCH", canDiscardReference: canCleanerDiscardReference(null, body.key!, params.id, session.user.id), error: "Saved evidence was not found. Refresh or discard an unrelated draft reference." }, 409);
      if (!entries.length) {
        // Older bulk uploads have no receipt. Persist a tombstone so a stale
        // autosave or device restore cannot union the removed photo back in.
        const key = body.key!;
        const parts = key.split("/");
        const owned = (parts.length === 3 && parts[0] === "forms" && parts[1] === session.user.id)
          || (parts.length === 4 && parts[0] === "jobs" && parts[1] === params.id && parts[2] === session.user.id);
        if (!owned || /[\\\u0000-\u0020\u007f]/.test(key) || parts.some(part => !part || part === "." || part === "..")) return json({ code: "EVIDENCE_CONTEXT_MISMATCH", canDiscardReference: canCleanerDiscardReference(existing, key, params.id, session.user.id), error: "This is not an owned upload for this job. Discard only the wrong draft reference, or ask the office to review it." }, 403);
        const pool = destinationMedia(existing.state, { type: "bulkPool" });
        const elsewhere = existing.state;
        const otherMedia = [
          ...Object.keys((elsewhere.uploads ?? {}) as object).map(fieldId => destinationMedia(elsewhere, { type: "formField", fieldId })),
          ...Object.keys((elsewhere.taskDrafts ?? {}) as object).map(taskId => destinationMedia(elsewhere, { type: "jobTask", taskId })),
          destinationMedia(elsewhere, { type: "laundry" }), destinationMedia(elsewhere, { type: "carryForwardNew" }),
        ].flat();
        if (!pool.some(media => media.key === key && media.kind === "image") || otherMedia.some(media => media.key === key)) return json({ error: "This photo must be saved only in the unassigned pool. Refresh before removing it." }, 409);
        await saveSharedCleanerJobDraft(params.id, { ...existing,
          updatedAt: new Date().toISOString(),
          evidenceReceipts: { ...existing.evidenceReceipts, [randomUUID()]: { key, fieldId: "bulkPool", destination: { type: "bulkPool" }, formRevision: body.formRevision, draftIdentity: identity, detached: true } },
          state: removeEvidenceKeys(existing.state, new Set([key])),
        }, tx);
        return json({ ok: true, key });
      }
      if (entries.some(([, receipt]) => receipt.draftIdentity !== identity)) return json({ code: "EVIDENCE_CONTEXT_MISMATCH", canDiscardReference: canCleanerDiscardReference(existing, body.key!, params.id, session.user.id), error: "This photo has a different capture context. If it does not belong here, discard only its draft reference. Otherwise ask the office to open Forms & report → Draft evidence review." }, 409);
      const receipts = { ...existing.evidenceReceipts };
      for (const [id, receipt] of entries) {
        receipts[id] = { ...receipt, detached: true };
      }
      await saveSharedCleanerJobDraft(params.id, { ...existing, evidenceReceipts: receipts,
        updatedAt: new Date().toISOString(), state: removeEvidenceKeys(existing.state, new Set([body.key!])) }, tx);
      return json({ ok: true, key: body.key });
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message === "UNAUTHORIZED" || message === "FORBIDDEN") return json({ error: message }, message === "UNAUTHORIZED" ? 401 : 403);
    if (error instanceof z.ZodError || error instanceof SyntaxError) return json({ error: "Invalid evidence removal request." }, 400);
    return json({ error: "Evidence removal was not confirmed. Retry." }, 500);
  }
}

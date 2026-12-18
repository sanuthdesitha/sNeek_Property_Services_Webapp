// @vitest-environment node
/**
 * Batch evidence attachment (owner report 2026-12-08: bulk uploads ran at about
 * one photo per second). One request attaches several captures in one locked
 * transaction with one draft write; every capture is still checked exactly as
 * a single attachment and gets its own answer.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const mocks = vi.hoisted(() => ({ role: vi.fn(), assignment: vi.fn(), job: vi.fn(), lock: vi.fn(),
  read: vi.fn(), save: vi.fn(), form: vi.fn(), revision: vi.fn(), tasks: vi.fn(), settings: vi.fn(), head: vi.fn(), query: vi.fn(), audit: vi.fn() }));
vi.mock("@/lib/db", () => ({ db: { jobAssignment: { findFirst: mocks.assignment } } }));
vi.mock("@/lib/media/video-compression-queue", () => ({ enqueueVideoCompression: async () => true }));
vi.mock("@/lib/auth/session", () => ({ requireRole: mocks.role }));
vi.mock("@/lib/cleaner/shared-job-draft", () => ({ withSharedCleanerJobDraftLock: mocks.lock, getSharedCleanerJobDraft: mocks.read, saveSharedCleanerJobDraft: mocks.save }));
vi.mock("@/lib/forms/resolve-effective-job-form", () => ({ resolveEffectiveJobForm: mocks.form }));
vi.mock("@/lib/forms/job-form-revision", () => ({ jobFormRevision: mocks.revision }));
vi.mock("@/lib/settings", () => ({ getTransactionAppSettings: mocks.settings }));
vi.mock("@/lib/job-tasks/service", () => ({ listCleanerJobTasks: mocks.tasks }));
vi.mock("@/lib/s3", () => ({ resolveS3: async () => ({ client: { headObject: (input: { Key: string }) => ({ promise: () => mocks.head(input.Key) }) }, bucket: "fixture" }), publicUrl: (key: string) => `https://safe.invalid/${key}` }));
import { POST } from "@/app/api/cleaner/jobs/[id]/evidence/route";
import { cleanerDraftIdentity } from "@/lib/cleaner/draft-identity";
import { EVIDENCE_ATTACH_BATCH_MAX } from "@/lib/cleaner/evidence-attach-batch";

const session = { user: { id: "cleaner", role: "CLEANER", name: "Cleaner" } };
const identity = cleanerDraftIdentity(session, "job");
const revision = "a".repeat(64);
const context = { params: { id: "job" } };
const id = (n: number) => `12345678-1234-4123-8123-${String(n).padStart(12, "0")}`;
function item(n: number, patch: Record<string, unknown> = {}) {
  const captureId = id(n);
  return { captureId, key: `forms/job/${captureId}/cleaner/p${n}.jpg`, fieldId: "photo", destination: { type: "bulkPool" }, templateId: "template", formRevision: revision, name: `p${n}.jpg`, ...patch };
}
function batch(items: unknown[], actor = identity) {
  return new NextRequest("http://localhost/api/cleaner/jobs/job/evidence", { method: "POST",
    headers: { "X-Cleaner-Draft-Identity": actor }, body: JSON.stringify({ items }) });
}
let draft: any; let tx: any;
beforeEach(() => {
  vi.resetAllMocks(); draft = null;
  tx = { jobAssignment: { findFirst: mocks.assignment }, job: { findUnique: mocks.job }, $queryRaw: mocks.query, auditLog: { create: mocks.audit } };
  mocks.role.mockResolvedValue(session); mocks.assignment.mockResolvedValue({ id: "assignment" });
  mocks.job.mockResolvedValue({ id: "job", propertyId: "property", jobType: "DEEP_CLEAN", isRework: false, status: "IN_PROGRESS", property: {} });
  mocks.lock.mockImplementation(async (_job, callback) => callback(tx));
  mocks.query.mockResolvedValue([]); mocks.read.mockImplementation(async () => draft);
  mocks.save.mockImplementation(async (_job, value) => { draft = value; });
  mocks.form.mockResolvedValue({ submittable: true, template: { id: "template", schema: { sections: [{ id: "room", fields: [{ id: "photo", type: "photo", maxFiles: 2 }] }] } } });
  mocks.revision.mockReturnValue(revision); mocks.tasks.mockResolvedValue([]);
  mocks.settings.mockResolvedValue({ noPhotoExemptCleanerIds: [], finalCheckup: { enabled: false } });
  mocks.head.mockResolvedValue({ ContentLength: 123, ContentType: "image/jpeg" });
});

describe("batch evidence attachment", () => {
  it("attaches every capture with one lock, one form resolution and one draft write", async () => {
    const items = [1, 2, 3, 4, 5].map(n => item(n));
    const response = await POST(batch(items), context);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.results.map((r: any) => [r.captureId, r.status, r.body.ok])).toEqual(items.map(i => [i.captureId, 200, true]));
    expect(mocks.lock).toHaveBeenCalledTimes(1);
    expect(mocks.form).toHaveBeenCalledTimes(1);
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(Object.keys(draft.evidenceReceipts)).toEqual(items.map(i => i.captureId));
    expect(draft.state.bulkPool.map((m: any) => m.key)).toEqual(items.map(i => i.key));
    expect(body.results[0].body).toMatchObject({ media: { key: items[0].key, kind: "image" }, version: 0 });
  });

  it("answers each capture on its own: a refused one does not stop the others", async () => {
    const missing = item(2);
    mocks.head.mockImplementation(async (key: string) => {
      if (key === missing.key) throw Object.assign(new Error("gone"), { code: "NotFound", statusCode: 404 });
      return { ContentLength: 123, ContentType: "image/jpeg" };
    });
    const foreign = item(3, { key: `forms/job/${id(3)}/someone-else/p3.jpg` });
    const wrongField = item(4, { destination: { type: "formField", fieldId: "nope" }, fieldId: "nope" });
    const otherForm = item(5, { templateId: "other-template" });
    const response = await POST(batch([item(1), missing, foreign, wrongField, otherForm, item(6)]), context);
    const results = (await response.json()).results;
    expect(results.map((r: any) => r.status)).toEqual([200, 409, 403, 409, 409, 200]);
    expect(results[1].body.code).toBe("EVIDENCE_OBJECT_MISSING");
    expect(results[2].body.error).toBe("Invalid evidence ownership.");
    expect(results[4].body.error).toMatch(/form changed/);
    expect(results[4].body.code).toBe("FORM_CHANGED");
    expect(Object.keys(draft.evidenceReceipts)).toEqual([id(1), id(6)]);
    expect(mocks.save).toHaveBeenCalledTimes(1);
  });

  it("files captures sent under an older fingerprint of the same form in one save", async () => {
    const older = "b".repeat(64);
    const results = (await (await POST(batch([item(1, { formRevision: older }), item(2)]), context)).json()).results;
    expect(results.map((r: any) => r.status)).toEqual([200, 200]);
    expect(draft.evidenceReceipts[id(1)]).toMatchObject({ captureContext: { formRevision: older } });
    expect(draft.evidenceReceipts[id(2)].captureContext).toBeUndefined();
    expect(mocks.save).toHaveBeenCalledTimes(1);
  });

  it("applies field limits across the batch as if the captures came one at a time", async () => {
    const field = { destination: { type: "formField", fieldId: "photo" }, fieldId: "photo" };
    const results = (await (await POST(batch([item(1, field), item(2, field), item(3, field)]), context)).json()).results;
    expect(results.map((r: any) => r.status)).toEqual([200, 200, 409]);
    expect(results[2].body.error).toMatch(/maximum files/);
    expect(draft.state.uploads.photo).toHaveLength(2);
  });

  it("is idempotent: a capture already attached is confirmed without writing again", async () => {
    await POST(batch([item(1)]), context);
    mocks.save.mockClear();
    const results = (await (await POST(batch([item(1)]), context)).json()).results;
    expect(results[0]).toMatchObject({ status: 200, body: { ok: true, version: 0 } });
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("gives every capture the job-wide refusal when the job is finished or the cleaner is unassigned", async () => {
    mocks.job.mockResolvedValue({ id: "job", propertyId: "property", jobType: "DEEP_CLEAN", status: "SUBMITTED", property: {} });
    const results = (await (await POST(batch([item(1), item(2)]), context)).json()).results;
    expect(results.map((r: any) => r.status)).toEqual([409, 409]);
    expect(mocks.save).not.toHaveBeenCalled();
    mocks.assignment.mockResolvedValue(null);
    expect((await POST(batch([item(1)]), context)).status).toBe(403);
  });

  it("refuses moves, legacy acknowledgements, an empty or oversized batch and another account", async () => {
    expect((await POST(batch([item(1, { move: { from: { type: "bulkPool" }, version: 0 } })]), context)).status).toBe(400);
    expect((await POST(batch([item(1, { legacy: true })]), context)).status).toBe(400);
    expect((await POST(batch([]), context)).status).toBe(400);
    expect((await POST(batch(Array.from({ length: EVIDENCE_ATTACH_BATCH_MAX + 1 }, (_, n) => item(n + 1))), context)).status).toBe(400);
    expect((await POST(batch([item(1)], "someone-else"), context)).status).toBe(409);
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("answers 503 for the whole batch when the lock or transaction fails, so the phone retries", async () => {
    mocks.lock.mockRejectedValue(new Error("lock timeout"));
    const response = await POST(batch([item(1), item(2)]), context);
    expect(response.status).toBe(503);
    expect((await response.json()).code).toBe("EVIDENCE_ATTACH_UNAVAILABLE");
  });
});

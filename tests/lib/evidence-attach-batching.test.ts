/**
 * Captures that finish while an attach request for the same job is in flight
 * go together in the next request (owner report 2026-12-08: one locked server
 * transaction per photo held bulk uploads to about one photo per second).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { attachEvidence } from "@/lib/cleaner/evidence-client";
import type { EvidenceRecord } from "@/lib/cleaner/evidence-store";
import { UploadHttpError } from "@/lib/uploads/upload-errors";

const scope = { draftIdentity: "identity", jobId: "job-1", templateId: "template", formRevision: "a".repeat(64) };
function record(n: number, patch: Partial<EvidenceRecord> = {}): EvidenceRecord {
  const id = `capture-${n}`;
  return { ...scope, id, fieldId: "__bulk", destination: { type: "bulkPool" }, filename: `p${n}.jpg`, mime: "image/jpeg", blob: new Blob(["x"]),
    createdAt: 1, folder: "forms", source: "upload", status: "uploaded", allocation: { key: `forms/job-1/${id}/cleaner/p${n}.jpg`, uploadId: "u" }, ...patch } as EvidenceRecord;
}
function okBody(r: EvidenceRecord) {
  const key = r.allocation!.key;
  return { ok: true, captureId: r.id, key, media: { key, url: `/media/${r.id}`, kind: "image" } };
}
type Pending = { body: any; resolve: (response: Response) => void };
let calls: Pending[];
beforeEach(() => {
  calls = [];
  vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => new Promise<Response>(resolve => {
    calls.push({ body: JSON.parse(String(init.body)), resolve });
  })));
});
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
function answerBatch(call: Pending, records: EvidenceRecord[], override: Record<string, { status: number; body: any }> = {}) {
  call.resolve(Response.json({ ok: true, results: records.map(r => ({ captureId: r.id, ...(override[r.id] ?? { status: 200, body: okBody(r) }) })) }));
}

describe("evidence attach batching", () => {
  it("sends a capture with nothing else waiting alone, in the original single form", async () => {
    const one = record(1);
    const result = attachEvidence(one);
    await flush();
    expect(calls).toHaveLength(1);
    expect(calls[0].body).toMatchObject({ captureId: one.id, key: one.allocation!.key });
    expect(calls[0].body.items).toBeUndefined();
    calls[0].resolve(Response.json(okBody(one)));
    expect(await result).toMatchObject({ key: one.allocation!.key, url: `/media/${one.id}` });
  });

  it("sends captures that settle together in one request and resolves each with its own receipt", async () => {
    const records = [record(1), record(2), record(3)];
    const results = records.map(r => attachEvidence(r));
    await flush();
    expect(calls).toHaveLength(1);
    expect(calls[0].body.items.map((i: any) => i.captureId)).toEqual(records.map(r => r.id));
    answerBatch(calls[0], records);
    expect((await Promise.all(results)).map(r => r.url)).toEqual(records.map(r => `/media/${r.id}`));
  });

  it("holds captures that finish while a request is in flight and sends them together next", async () => {
    const first = record(1);
    const firstResult = attachEvidence(first);
    await flush();
    const later = [record(2), record(3), record(4)];
    const laterResults = later.map(r => attachEvidence(r));
    await flush();
    expect(calls).toHaveLength(1);
    calls[0].resolve(Response.json(okBody(first)));
    await firstResult;
    await flush();
    expect(calls).toHaveLength(2);
    expect(calls[1].body.items.map((i: any) => i.captureId)).toEqual(later.map(r => r.id));
    answerBatch(calls[1], later);
    await Promise.all(laterResults);
  });

  it("rejects only the refused capture, keeping its status and code for the retry rules", async () => {
    const records = [record(1), record(2)];
    const results = records.map(r => attachEvidence(r).then(value => ({ value }), error => ({ error })));
    await flush();
    answerBatch(calls[0], records, { [records[1].id]: { status: 409, body: { error: "This field is not active in the saved job answers.", code: "EVIDENCE_FIELD_INACTIVE" } } });
    const [good, bad] = await Promise.all(results) as any[];
    expect(good.value.key).toBe(records[0].allocation!.key);
    expect(bad.error).toBeInstanceOf(UploadHttpError);
    expect(bad.error).toMatchObject({ status: 409, code: "EVIDENCE_FIELD_INACTIVE" });
  });

  it("rejects a receipt that does not match its capture", async () => {
    const records = [record(1), record(2)];
    const results = records.map(r => attachEvidence(r).catch(error => error));
    await flush();
    answerBatch(calls[0], records, { [records[0].id]: { status: 200, body: { ...okBody(records[0]), key: "forms/other" } } });
    expect(await results[0]).toBeInstanceOf(Error);
    expect((await results[1]).key).toBe(records[1].allocation!.key);
  });

  it("falls back to one request per capture when the server does not accept batches", async () => {
    const records = [record(1), record(2)];
    const results = records.map(r => attachEvidence(r));
    await flush();
    calls[0].resolve(Response.json({ error: "Invalid evidence request." }, { status: 400 }));
    await flush(); await flush();
    expect(calls.slice(1).map(c => c.body.captureId)).toEqual(records.map(r => r.id));
    calls[1].resolve(Response.json(okBody(records[0])));
    calls[2].resolve(Response.json(okBody(records[1])));
    expect((await Promise.all(results)).map(r => r.key)).toEqual(records.map(r => r.allocation!.key));
  });

  it("gives every capture the passing error when the whole request is unavailable", async () => {
    const records = [record(1), record(2)];
    const results = records.map(r => attachEvidence(r).catch(error => error));
    await flush();
    calls[0].resolve(Response.json({ error: "Evidence attachment was not confirmed.", code: "EVIDENCE_ATTACH_UNAVAILABLE" }, { status: 503, headers: { "retry-after": "2" } }));
    for (const error of await Promise.all(results)) expect(error).toMatchObject({ status: 503, code: "EVIDENCE_ATTACH_UNAVAILABLE" });
  });

  it("never mixes jobs or accounts in one request", async () => {
    const a = record(1);
    const b = record(2, { jobId: "job-2", allocation: { key: "forms/job-2/capture-2/cleaner/p2.jpg", uploadId: "u" } });
    const c = record(3, { draftIdentity: "other-account" });
    [a, b, c].forEach(r => void attachEvidence(r).catch(() => undefined));
    await flush();
    expect(calls).toHaveLength(3);
    expect(calls.every(call => call.body.items === undefined)).toBe(true);
    calls.forEach(call => call.resolve(Response.json({ error: "x" }, { status: 409 })));
  });
});

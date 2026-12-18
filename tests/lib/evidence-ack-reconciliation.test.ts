import { beforeEach, expect, it, vi } from "vitest";
import type { EvidenceRecord } from "@/lib/cleaner/evidence-store";
const m = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn(), put: vi.fn() }));
vi.mock("@/lib/cleaner/evidence-store", async original => ({ ...await original<any>(), listEvidence: m.list, getEvidence: m.get, putEvidence: m.put }));
import { checkSubmissionEvidence, reconcileEvidenceAcknowledgements, reconcileEvidenceAcknowledgementsWithChanges, projectReconciledEvidence } from "@/lib/cleaner/evidence-client";
const scope = { draftIdentity:"identity", jobId:"job", templateId:"template", formRevision:"revision" };
const media = { key:"forms/job/capture/cleaner/photo.jpg",url:"https://safe.invalid/photo",kind:"image" };
let record: EvidenceRecord; let draft: any; let fetcher: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.resetAllMocks(); record = {...scope,id:"capture",fieldId:"photo",filename:"photo.jpg",mime:"image/jpeg",blob:new Blob(["original"]),createdAt:1,folder:"forms",source:"camera",status:"uploaded",receipt:media as any};
  draft = { evidenceReceipts: {capture:{key:media.key,fieldId:"photo",draftIdentity:scope.draftIdentity,formRevision:scope.formRevision,version:0}},state:{uploads:{photo:[media]}}};
  m.list.mockImplementation(async()=>[record]); m.get.mockImplementation(async()=>record);m.put.mockImplementation(async value=>{record=value});
  Object.defineProperty(navigator,"locks",{configurable:true,value:{request:async (_key:string,options:any,fn?:any)=>(fn ?? options)({})}});
  fetcher=vi.fn(async()=>new Response(JSON.stringify({draft})));vi.stubGlobal("fetch",fetcher);
});
it("repairs lost final device acknowledgement using matching server receipt and retains original",async()=>{const original=record.blob; const records=await reconcileEvidenceAcknowledgements(scope);expect(records[0].status).toBe("attached");expect(record.blob).toBe(original);expect(fetcher).toHaveBeenCalledTimes(1);expect(fetcher.mock.calls[0][1]).toMatchObject({cache:"no-store",headers:{"X-Cleaner-Draft-Identity":"identity"}});});
it("recovers a lost upload response from its exact allocated object without retransmitting",async()=>{record={...record,status:"uploading",receipt:undefined,allocation:{key:media.key,uploadId:"upload"}};await reconcileEvidenceAcknowledgements(scope);expect(record.status).toBe("attached");expect(record.receipt?.key).toBe(media.key);});
it.each(["identity","revision","key","destination-media","no-receipt","no-key"])("keeps genuine pending evidence blocked for mismatching %s",async mode=>{if(mode==="identity")draft.evidenceReceipts.capture.draftIdentity="other";if(mode==="revision")draft.evidenceReceipts.capture.formRevision="old";if(mode==="key")draft.evidenceReceipts.capture.key="other";if(mode==="destination-media")draft.state.uploads.photo=[];if(mode==="no-receipt")draft.evidenceReceipts={};if(mode==="no-key")record.receipt=undefined;await reconcileEvidenceAcknowledgements(scope);expect(record.status).toBe("uploaded");expect(m.put).not.toHaveBeenCalled();});
it("uses acknowledged moved destination rather than stale local field",async()=>{draft.evidenceReceipts.capture={...draft.evidenceReceipts.capture,destination:{type:"formField",fieldId:"bedroom"},fieldId:"bedroom",version:2};draft.state.uploads={bedroom:[media]};await reconcileEvidenceAcknowledgements(scope);expect(record).toMatchObject({status:"attached",fieldId:"bedroom",destinationVersion:2});});
it("does not overwrite terminal removal completed while waiting for the capture lock",async()=>{Object.defineProperty(navigator,"locks",{configurable:true,value:{request:async(_key:string,fn:()=>Promise<void>)=>{record.status="detached";return fn()}}});await reconcileEvidenceAcknowledgements(scope);expect(record.status).toBe("detached");expect(m.put).not.toHaveBeenCalled();});
it("honors a server removal without deleting original bytes",async()=>{const original=record.blob;draft.evidenceReceipts.capture.detached=true;draft.state.uploads={};await reconcileEvidenceAcknowledgements(scope);expect(record.status).toBe("detached");expect(record.blob).toBe(original);});
it("never clears pending files when the authorized server read fails",async()=>{fetcher.mockResolvedValue(new Response(JSON.stringify({error:"Not assigned"}),{status:403}));await expect(reconcileEvidenceAcknowledgements(scope)).rejects.toThrow("Not assigned");expect(m.put).not.toHaveBeenCalled();});
it("rechecks already attached evidence so a lost visible-form callback can also be restored",async()=>{record.status="attached";const result=await reconcileEvidenceAcknowledgementsWithChanges(scope);expect(fetcher).toHaveBeenCalledOnce();expect(result.reconciled).toHaveLength(1);expect(projectReconciledEvidence({uploads:{}},result.reconciled,scope).state.uploads.photo[0].key).toBe(media.key);});
it("returns repaired records for restoring missed UI callbacks into the latest local draft", async () => {
  const {reconciled}=await reconcileEvidenceAcknowledgementsWithChanges(scope);expect(reconciled).toHaveLength(1);
  const latest={answers:{note:"Edited while request was pending"},uploads:{other:[{key:"unrelated",kind:"video"}]},taskDrafts:{task:{decision:"DONE",note:"Retain this",proof:[]}},laundry:{outcome:"NOT_REQUIRED",photo:[]}};
  const result=projectReconciledEvidence(latest,reconciled,scope);expect(result.changed).toBe(true);expect(result.state.uploads.photo[0].key).toBe(media.key);expect(result.state.answers).toBe(latest.answers);expect(result.state.uploads.other).toEqual(latest.uploads.other);expect(result.state.taskDrafts.task).toEqual(latest.taskDrafts.task);
  expect(latest.uploads).not.toHaveProperty("photo");
});
it("projects moved acknowledged evidence out of stale destinations without overwriting other media",async()=>{
  const confirmed={...record,status:"attached" as const,destination:{type:"formField" as const,fieldId:"bedroom"},fieldId:"bedroom"};
  const result=projectReconciledEvidence({bulkPool:[media,{key:"other"}],uploads:{photo:[media],bedroom:[]}},[confirmed],scope);
  expect(result.state.bulkPool).toEqual([{key:"other"}]);expect(result.state.uploads.photo).toEqual([]);expect(result.state.uploads.bedroom).toEqual([media]);expect(result.changed).toBe(true);
});
it("projects explicit detach globally and never adds pending or foreign-scope media",()=>{
  const result=projectReconciledEvidence({uploads:{photo:[media]}},[{...record,status:"detached"}],scope);expect(result.changed).toBe(true);expect(result.state.uploads.photo).toEqual([]);
  const latest={uploads:{photo:[]}};expect(projectReconciledEvidence(latest,[record,{...record,status:"attached",draftIdentity:"other"}],scope)).toEqual({state:latest,changed:false});
});
it("does not repeatedly request a review when visible media already matches",()=>{
  const latest={uploads:{photo:[media]},bulkPool:[],laundry:{photo:[]},carryForward:{photos:[]}};
  expect(projectReconciledEvidence(latest,[{...record,status:"attached"}],scope)).toEqual({state:latest,changed:false});
});it("preserves photo order and optional capture metadata when reconciliation arrives in reverse order",()=>{
  const first={...media,name:"local-name.jpg",width:100,annotation:{x:1}};const second={...media,key:"second",name:"second-local.jpg",duration:2};
  const latest={uploads:{photo:[first,second]},answers:{text:"Keep"}};
  const result=projectReconciledEvidence(latest,[{...record,id:"second",status:"attached",receipt:{...second,name:"server-name.jpg"} as any},{...record,status:"attached"}],scope);
  expect(result.changed).toBe(false);expect(result.state).toBe(latest);expect(result.state.uploads.photo).toEqual([first,second]);
});
it("updates changed verified media transport fields in place while preserving capture metadata",()=>{
  const existing={...media,url:"https://old.invalid",width:100};const latest={uploads:{photo:[existing,{key:"other"}]}};
  const result=projectReconciledEvidence(latest,[{...record,status:"attached"}],scope);expect(result.changed).toBe(true);expect(result.state.uploads.photo[0]).toMatchObject({url:media.url,width:100});expect(result.state.uploads.photo[1].key).toBe("other");
});
it.each(["captured","preparing","uploading","uploaded"])("does not block abandoned %s state when no worker owns its capture lock",async status=>{
  record.status=status as any;record.error=status==="uploaded"?"Previous attempt failed":undefined;draft=null;
  const result=await checkSubmissionEvidence(scope);expect(result.activeCaptureIds).toEqual([]);expect(result.reconciled).toEqual([]);expect(record.status).toBe(status);expect(record.blob.size).toBeGreaterThan(0);expect(m.put).not.toHaveBeenCalled();
});
it("does not wait for a busy capture lock or fetch an obsolete server snapshot",async()=>{
  Object.defineProperty(navigator,"locks",{configurable:true,value:{request:async (_key:string,options:any,fn:any)=>{expect(options).toEqual({ifAvailable:true});return fn(null)}}});
  expect((await checkSubmissionEvidence(scope)).activeCaptureIds).toEqual(["capture"]);expect(fetcher).not.toHaveBeenCalled();expect(m.put).not.toHaveBeenCalled();
});
it("fetches server evidence only after taking the capture lock and repairs acknowledged failures",async()=>{
  let held=false;record.error="Lost response";
  Object.defineProperty(navigator,"locks",{configurable:true,value:{request:async(_key:string,_options:any,fn:any)=>{held=true;try{return await fn({})}finally{held=false}}}});
  fetcher.mockImplementation(async()=>{expect(held).toBe(true);return new Response(JSON.stringify({draft}))});
  const result=await checkSubmissionEvidence(scope);expect(result.activeCaptureIds).toEqual([]);expect(result.reconciled[0].status).toBe("attached");expect(record.error).toBeUndefined();
});
it("never revives a removal completed before the nonblocking capture lock was acquired",async()=>{
  Object.defineProperty(navigator,"locks",{configurable:true,value:{request:async(_key:string,_options:any,fn:any)=>{record.status="detached";return fn({})}}});
  const result=await checkSubmissionEvidence(scope);expect(result.reconciled).toEqual([]);expect(record.status).toBe("detached");expect(fetcher).toHaveBeenCalledOnce();
});it("does not turn unavailable device backup into a submission blocker after authorized server verification",async()=>{
  m.list.mockRejectedValue(new Error("Device storage denied"));const result=await checkSubmissionEvidence(scope);
  expect(result.records).toEqual([]);expect(result.activeCaptureIds).toEqual([]);expect(result.reconciled).toHaveLength(1);expect(projectReconciledEvidence({uploads:{}},result.reconciled,scope).state.uploads.photo[0].key).toBe(media.key);expect(fetcher).toHaveBeenCalledOnce();expect(m.put).not.toHaveBeenCalled();
});
it("still rejects an unauthorized server check when device backup cannot be read",async()=>{
  m.list.mockRejectedValue(new Error("Device storage denied"));fetcher.mockResolvedValue(new Response(JSON.stringify({error:"Not assigned"}),{status:403}));await expect(checkSubmissionEvidence(scope)).rejects.toThrow("Not assigned");
});
it("does not block only because an individual retained record becomes unreadable",async()=>{
  m.get.mockRejectedValue(new Error("Read transaction failed"));expect((await checkSubmissionEvidence(scope)).activeCaptureIds).toEqual([]);expect(fetcher).toHaveBeenCalledOnce();expect(m.put).not.toHaveBeenCalled();
});

it("checks forty acknowledged photos with one fresh draft read after the first available lock",async()=>{
  const records=Array.from({length:40},(_,index)=>({...record,id:`capture-${index}`,receipt:{...media,key:`forms/job/capture-${index}/cleaner/photo.jpg`} as any}));
  draft={evidenceReceipts:Object.fromEntries(records.map(row=>[row.id,{key:row.receipt!.key,fieldId:"photo",draftIdentity:scope.draftIdentity,formRevision:scope.formRevision,version:0}])),state:{uploads:{photo:records.map(row=>row.receipt)}}};
  m.list.mockResolvedValue(records);m.get.mockImplementation(async(id:string)=>records.find(row=>row.id===id));m.put.mockResolvedValue(undefined);
  let acquired=0;
  Object.defineProperty(navigator,"locks",{configurable:true,value:{request:async(_key:string,_options:any,fn:any)=>{acquired++;return fn({})}}});
  fetcher.mockImplementation(async()=>{expect(acquired).toBe(1);return new Response(JSON.stringify({draft}))});
  const result=await checkSubmissionEvidence(scope);expect(result.reconciled).toHaveLength(40);expect(result.activeCaptureIds).toEqual([]);expect(fetcher).toHaveBeenCalledOnce();
});
it("keeps fresh per-lock reads for compatibility recovery that can wait",async()=>{
  const other={...record,id:"other",receipt:{...media,key:"forms/job/other/cleaner/photo.jpg"} as any};const rows=[record,other];
  m.list.mockResolvedValue(rows);m.get.mockImplementation(async(id:string)=>rows.find(row=>row.id===id));m.put.mockResolvedValue(undefined);
  await reconcileEvidenceAcknowledgementsWithChanges(scope);expect(fetcher).toHaveBeenCalledTimes(2);
});

it("restores a confirmed upload after single-tab autosave and journal loss, then submits without the evidence conflict", async () => {
  const { reconcileEvidenceState, evidenceSubmissionChanged } = await import("@/lib/cleaner/evidence-destination");
  // Attachment POST was durable; an older local autosave/rehydration omitted its callback.
  draft.state = reconcileEvidenceState({ answers: { note: "Keep notes" }, uploads: {} }, draft.state, draft.evidenceReceipts);
  m.list.mockResolvedValue([]);
  const current = { answers: { note: "Keep notes" }, uploads: {} };
  const checked = await checkSubmissionEvidence(scope);
  const repaired = projectReconciledEvidence(current, checked.reconciled, scope);
  const keys = Object.fromEntries(Object.entries(repaired.state.uploads).map(([field, rows]: [string, any]) => [field, rows.map((row: any) => row.key)]));
  expect(evidenceSubmissionChanged(draft.evidenceReceipts, keys, [], {})).toBe(false);
  expect(repaired.changed).toBe(true);
  expect(repaired.state.answers).toEqual(current.answers);
  expect(projectReconciledEvidence(repaired.state, (await checkSubmissionEvidence(scope)).reconciled, scope).changed).toBe(false);
});

it.each([{type:"formField",fieldId:"photo"},{type:"jobTask",taskId:"task"},{type:"laundry"},{type:"carryForwardNew"},{type:"bulkPool"}])("restores server-only shared-job evidence at $type without creating device records", async destination => {
  const {setDestinationMedia,destinationMedia}=await import("@/lib/cleaner/evidence-destination");
  m.list.mockResolvedValue([]);
  draft.evidenceReceipts.capture={...draft.evidenceReceipts.capture,draftIdentity:"assigned-co-cleaner",destination};
  draft.state=setDestinationMedia({},destination as any,[media]);
  const current={answers:{note:"Keep"},signature:{url:"existing-signature"},taskDrafts:{task:{decision:"DONE",note:"Keep task"}},laundry:{outcome:"READY_FOR_PICKUP"},carryForward:{newTaskNotes:"Keep issue"}};
  const result=projectReconciledEvidence(current,(await checkSubmissionEvidence(scope)).reconciled,scope);
  expect(destinationMedia(result.state,destination as any)).toEqual([media]);
  expect(result.state.signature).toBe(current.signature);expect(result.state.answers).toBe(current.answers);
  expect(result.state.taskDrafts.task.note).toBe("Keep task");expect(result.state.laundry.outcome).toBe("READY_FOR_PICKUP");expect(result.state.carryForward.newTaskNotes).toBe("Keep issue");
  expect(m.put).not.toHaveBeenCalled();
});
it("keeps the final conflict check effective for another tab's move, then repairs on retry",async()=>{
  const {evidenceSubmissionChanged}=await import("@/lib/cleaner/evidence-destination");
  m.list.mockResolvedValue([]);
  const ready=projectReconciledEvidence({uploads:{}},(await checkSubmissionEvidence(scope)).reconciled,scope).state;
  draft.evidenceReceipts.capture={...draft.evidenceReceipts.capture,destination:{type:"formField",fieldId:"bedroom"},fieldId:"bedroom",version:1};draft.state.uploads={bedroom:[media]};
  expect(evidenceSubmissionChanged(draft.evidenceReceipts,{photo:ready.uploads.photo.map((row:any)=>row.key)},[],{})).toBe(true);
  const retry=projectReconciledEvidence(ready,(await checkSubmissionEvidence(scope)).reconciled,scope);
  expect(retry.changed).toBe(true);expect(retry.state.uploads.photo).toEqual([]);expect(retry.state.uploads.bedroom).toEqual([media]);
  expect(evidenceSubmissionChanged(draft.evidenceReceipts,{photo:[],bedroom:[media.key]},[],{})).toBe(false);
  expect(projectReconciledEvidence(retry.state,(await checkSubmissionEvidence(scope)).reconciled,scope).changed).toBe(false);
});
it("restores server-confirmed removal after refresh without restoring the removed photo",async()=>{
  m.list.mockResolvedValue([]);draft.evidenceReceipts.capture.detached=true;draft.state.uploads={};
  const result=projectReconciledEvidence({uploads:{photo:[media]}},(await checkSubmissionEvidence(scope)).reconciled,scope);
  expect(result.state.uploads.photo).toEqual([]);expect(result.changed).toBe(true);expect(m.put).not.toHaveBeenCalled();
});
it("fails closed on unauthorized reads even with an empty local journal",async()=>{
  m.list.mockResolvedValue([]);fetcher.mockResolvedValue(new Response(JSON.stringify({error:"Not assigned"}),{status:403}));
  await expect(checkSubmissionEvidence(scope)).rejects.toThrow("Not assigned");expect(m.put).not.toHaveBeenCalled();
});

it("reports an unavailable journal during blocking recovery instead of claiming an empty device", async () => {
  m.list.mockRejectedValue(new Error("Journal unavailable"));
  await expect(reconcileEvidenceAcknowledgements(scope)).rejects.toThrow("Journal unavailable");
  expect(fetcher).not.toHaveBeenCalled();
  expect(m.put).not.toHaveBeenCalled();
});

it("does not reconcile retained captures without browser coordination", async () => {
  Object.defineProperty(navigator, "locks", { configurable: true, value: undefined });
  await expect(reconcileEvidenceAcknowledgements(scope)).rejects.toThrow("coordinate");
  expect(fetcher).not.toHaveBeenCalled();
});

it("keeps originals and surfaces a blocking per-capture read failure", async () => {
  m.get.mockRejectedValue(new Error("Capture unavailable"));
  await expect(reconcileEvidenceAcknowledgements(scope)).rejects.toThrow("Capture unavailable");
  expect(record.blob.size).toBeGreaterThan(0);
  expect(m.put).not.toHaveBeenCalled();
});

it("reports a failed final journal read after blocking reconciliation", async () => {
  m.list.mockResolvedValueOnce([record]).mockRejectedValueOnce(new Error("Final journal read unavailable"));
  await expect(reconcileEvidenceAcknowledgements(scope)).rejects.toThrow("Final journal read unavailable");
  expect(record.status).toBe("attached");
  expect(record.blob.size).toBeGreaterThan(0);
});

it("retains known records if a nonblocking final journal read fails", async () => {
  const original = record;
  m.list.mockResolvedValueOnce([record]).mockRejectedValueOnce(new Error("Final journal read unavailable"));
  const result = await checkSubmissionEvidence(scope);
  expect(result.records).toEqual([original]);
  expect(result.reconciled[0]).toMatchObject({ status: "attached", receipt: { key: media.key } });
  expect(result.activeCaptureIds).toEqual([]);
});

it.each([0.5, -1, 1])("ignores invalid or stale receipt version %s", async version => {
  record.destinationVersion = 2;
  draft.evidenceReceipts.capture.version = version;
  await reconcileEvidenceAcknowledgements(scope);
  expect(m.put).not.toHaveBeenCalled();
  expect(record.status).toBe("uploaded");
});

it("supports an original versionless receipt without inventing a newer version", async () => {
  delete draft.evidenceReceipts.capture.version;
  await reconcileEvidenceAcknowledgements(scope);
  expect(record.status).toBe("attached");
  expect(record.destinationVersion).toBe(0);
});

it.each([
  { destination: { type: "unknown" } }, { detached: "false" }, { detached: false, fieldId: 23 },
])("ignores malformed saved receipt fields without changing the journal", async invalid => {
  Object.assign(draft.evidenceReceipts.capture, invalid);
  await reconcileEvidenceAcknowledgements(scope);
  expect(m.put).not.toHaveBeenCalled();
  expect(record.status).toBe("uploaded");
});

it("does not invent canonical media when the server state is missing", async () => {
  delete draft.state;
  await reconcileEvidenceAcknowledgements(scope);
  expect(m.put).not.toHaveBeenCalled();
  expect(record.receipt?.key).toBe(media.key);
});

it("preserves a server-provided display name when restoring a receipt", async () => {
  draft.state.uploads.photo = [{ ...media, name: "Office-approved photo" }];
  await reconcileEvidenceAcknowledgements(scope);
  expect(record.receipt?.name).toBe("Office-approved photo");
});

it("does not rewrite an identical attached record when reconciling again", async () => {
  await reconcileEvidenceAcknowledgements(scope);
  m.put.mockClear();
  const result = await reconcileEvidenceAcknowledgementsWithChanges(scope);
  expect(result.reconciled).toHaveLength(1);
  expect(m.put).not.toHaveBeenCalled();
});

it("refreshes an attached receipt's destination and version without losing original bytes", async () => {
  await reconcileEvidenceAcknowledgements(scope);
  const original = record.blob;
  draft.evidenceReceipts.capture = { ...draft.evidenceReceipts.capture, fieldId: "bedroom", destination: { type: "formField", fieldId: "bedroom" }, version: 1 };
  draft.state.uploads = { bedroom: [media] };
  m.put.mockClear();
  await reconcileEvidenceAcknowledgements(scope);
  expect(record).toMatchObject({ fieldId: "bedroom", destinationVersion: 1, destination: { type: "formField", fieldId: "bedroom" } });
  expect(record.blob).toBe(original);
  expect(m.put).toHaveBeenCalledOnce();
});

it("refreshes only a receipt version when media and destination already match", async () => {
  await reconcileEvidenceAcknowledgements(scope);
  draft.evidenceReceipts.capture.version = 1;
  m.put.mockClear();
  await reconcileEvidenceAcknowledgements(scope);
  expect(record.destinationVersion).toBe(1);
  expect(m.put).toHaveBeenCalledOnce();
});

it("leaves an attached record without a key untouched rather than projecting evidence", () => {
  const current = { answers: { note: "Retain draft" }, uploads: {} };
  expect(projectReconciledEvidence(current, [{ ...record, receipt: undefined, status: "attached" }], scope)).toEqual({ state: current, changed: false });
});

it.each([
  { destination: { type: "unknown" } }, { detached: "false" }, { key: 4 }, { fieldId: 4 },
])("excludes malformed server-only receipts from submission projection", async invalid => {
  m.list.mockResolvedValue([]);
  Object.assign(draft.evidenceReceipts.capture, invalid);
  expect((await checkSubmissionEvidence(scope)).reconciled).toEqual([]);
  expect(m.put).not.toHaveBeenCalled();
});

it.each([
  null, { ...media, kind: "unknown" }, { ...media, url: 42 }, { ...media, url: "//external.invalid/photo" },
  { ...media, url: "data:image/png;base64,unverified" },
])("does not invent server-only evidence from malformed canonical media", async invalid => {
  m.list.mockResolvedValue([]);
  draft.state.uploads.photo = [invalid];
  expect((await checkSubmissionEvidence(scope)).reconciled).toEqual([]);
  expect(m.put).not.toHaveBeenCalled();
});

it("accepts a verified server-only receipt with a same-origin relative media URL", async () => {
  m.list.mockResolvedValue([]);
  draft.evidenceReceipts.capture.detached = false;
  draft.state.uploads.photo = [{ ...media, url: "/media/confirmed-photo" }];
  expect((await checkSubmissionEvidence(scope)).reconciled[0]).toMatchObject({ receipt: { url: "/media/confirmed-photo" }, status: "attached" });
  expect(m.put).not.toHaveBeenCalled();
});

it("does not infer server-only evidence from an absent draft state", async () => {
  m.list.mockResolvedValue([]);
  delete draft.state;
  expect((await checkSubmissionEvidence(scope)).reconciled).toEqual([]);
});

it.each([null, "invalid envelope", {}])("rejects an invalid server draft response even when no local records exist", async body => {
  m.list.mockResolvedValue([]);
  fetcher.mockResolvedValueOnce(Response.json(body));
  await expect(checkSubmissionEvidence(scope)).rejects.toThrow("could not be checked");
  expect(m.put).not.toHaveBeenCalled();
});

it("repairs a capture the server filed under the current form fingerprint after it was taken under an older one", async () => {
  record = { ...record, formRevision: "older" };
  draft.evidenceReceipts.capture = { ...draft.evidenceReceipts.capture, formRevision: scope.formRevision, captureContext: { formRevision: "older", draftIdentity: scope.draftIdentity } };
  await reconcileEvidenceAcknowledgements(scope);
  expect(record.status).toBe("attached");
  expect(record.receipt?.key).toBe(media.key);
});

it("leaves a capture from a different form pending", async () => {
  record = { ...record, templateId: "other-template" };
  await reconcileEvidenceAcknowledgements(scope);
  expect(record.status).toBe("uploaded");
  expect(m.put).not.toHaveBeenCalled();
});

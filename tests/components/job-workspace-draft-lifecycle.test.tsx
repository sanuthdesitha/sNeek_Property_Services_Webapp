import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceApi } from "@/components/v2/cleaner/job-stages/shared";

const device = vi.hoisted(() => ({ gps: vi.fn(), evidence: [] as any[] }));
vi.mock("@/lib/cleaner/evidence-store", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/cleaner/evidence-store")>(), listEvidence: vi.fn(async () => device.evidence), getEvidence: vi.fn(async (id: string) => device.evidence.find(row => row.id === id)), putEvidence: vi.fn(async (record: any) => { device.evidence = device.evidence.map(row => row.id === record.id ? record : row); }),
}));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/geo/get-position", () => ({ getAccuratePosition: device.gps }));
vi.mock("@/components/v2/admin/estate-kit", () => ({ EModal: () => null }));
vi.mock("@/components/v2/cleaner/contact-sheet", () => ({ ContactSheet: () => null }));
vi.mock("@/components/v2/cleaner/property-info-drawer", () => ({ PropertyInfoDrawer: () => null }));
vi.mock("@/components/v2/cleaner/start-briefing-dialog", () => ({ StartBriefingDialog: () => null }));
vi.mock("@/components/v2/cleaner/final-checkup-dialog", () => ({ FinalCheckupDialog: () => null }));
vi.mock("@/components/v2/cleaner/job-stages/timing-banner", () => ({ TimingRuleBanners: () => null }));
vi.mock("@/components/v2/cleaner/job-stages/job-header", () => ({ JobHeader: ({ api }: { api: WorkspaceApi }) => (
  <><span data-testid="active-stage">{api.activeStage}</span><button onClick={() => api.setActiveStage(2)}>Travel fixture</button><span data-testid="job-status">{api.status}</span><button onClick={() => void api.load()}>Refresh fixture</button></>
) }));
vi.mock("@/components/v2/cleaner/job-stages/stage-nav", () => ({ StageNav: () => null }));
vi.mock("@/components/v2/cleaner/job-stages/stage-accept", () => ({ StageAccept: () => null }));
vi.mock("@/components/v2/cleaner/job-stages/stage-travel", () => ({ StageTravel: () => null }));
vi.mock("@/components/v2/cleaner/job-stages/stage-setup", () => ({ StageSetup: () => null }));
vi.mock("@/components/v2/cleaner/job-stages/stage-clean", () => ({ StageClean: FixtureStage }));
vi.mock("@/components/v2/cleaner/job-stages/stage-wrapup", () => ({ StageWrapup: FixtureStage }));
vi.mock("@/components/v2/cleaner/job-stages/stage-footer", () => ({ StageFooterNav: () => null }));
vi.mock("@/components/v2/cleaner/job-stages/action-fab", () => ({ ActionFab: () => null }));

import { JobWorkspace } from "@/components/v2/cleaner/job-workspace";
import { beginActiveEvidenceUpload } from "@/lib/cleaner/evidence-volatile";

// Only presentation is replaced: these controls invoke the real parent's
// editing, validation, submission and refresh callbacks. Save/status stay real.
let latestApi: WorkspaceApi;
function FixtureStage({ api }: { api: WorkspaceApi }) {
  latestApi = api;
  return <>
    <label>Fixture answer<input value={String(api.answers.note ?? "")} disabled={api.locked}
      onChange={(event) => api.onAnswer("note", event.target.value)} /></label>
    <button disabled={api.locked || Boolean(api.busy)} onClick={api.requestSubmit}>Submit fixture</button>
    <button onClick={() => api.setLaundryOutcome("NOT_READY")}>Prepare laundry fixture</button>
    <button onClick={() => { api.setLaundryOutcome("READY_FOR_PICKUP"); api.setLaundryBagLocation("Shelf"); api.setLaundryPhoto([{ key: "laundry/photo.jpg", url: "/photo.jpg", type: "photo" } as any]); }}>Prepare ready fixture</button>
    <label>Fixture bags<input value={api.laundryBagCount} disabled={api.laundryBagCountRecorded} onChange={event => api.setLaundryBagCount(event.target.value)} /></label>
    <button onClick={() => void api.sendLaundryEarlyUpdate()}>Send laundry fixture</button>
    <button onClick={() => void api.pauseClock()}>Pause fixture</button>
    <button onClick={() => void api.clockIn()}>Start fixture</button>
    {api.laundryEarlyNotice ? <span data-testid="laundry-notice">{api.laundryEarlyNotice.text}</span> : null}
    {api.laundryEarlySentAt ? <span data-testid="laundry-saved">Saved</span> : null}
  </>;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const acknowledgement = () => json({ ok: true, updatedAt: "2026-09-09T10:00:00Z" });
const draftEnvelope = (note = "server answer") => ({ draft: {
  updatedAt: "2026-09-09T10:00:00Z", updatedByUserId: "other-cleaner",
  updatedByName: "Other Cleaner", editorSessionId: "other-editor",
  state: { updatedAt: "2026-09-09T10:00:00Z", answers: { note } },
} });
const identity = "a".repeat(64);
const mirrorKey = `cleaner-job-draft-v3:${identity}`;
const localEnvelope = (state: Record<string, unknown>) => JSON.stringify({ version: 1, identity, state });
function form(status = "IN_PROGRESS") {
  return {
    draftIdentity: identity,
    formRevision: "b".repeat(64),
    job: { id: "job", status, jobType: "GENERAL_CLEAN", propertyId: "property",
      property: { id: "property", name: "Test property", laundryEnabled: false } },
    template: { id: "template", schema: { sections: [] } },
    jobTasks: [], assignmentState: { responseStatus: "ACCEPTED" },
    timeState: { isRunning: false, completedSeconds: 60 },
    requireJobStartConfirmation: false, finalCheckup: { items: [] },
  };
}
let patches: { body: any; options: RequestInit; response: ReturnType<typeof deferred<Response>> }[];
let submitResponse: ReturnType<typeof deferred<Response>>;
let gpsResponse: ReturnType<typeof deferred<{ lat: number; lng: number; accuracy: number }>>;
let formResponses: Promise<Response>[];
let fetchMock: ReturnType<typeof vi.fn>;
let unexpected: string[];
let currentStatus: string;
let readDraft: () => Promise<Response>;
const savedLaundry = (patch: Record<string, unknown> = {}) => ({
  id: "laundry-receipt", recordedAt: "2026-10-04T03:06:00.000Z", outcome: "NOT_READY",
  bagLocation: "", bagCount: "", photoKey: null, photoUrl: null, skipCode: "LINEN_STILL_WASHING", skipNote: "", ...patch,
});
let laundryResponse: Record<string, unknown>;
let clockResponse: () => Promise<Response>;
let preflightBody: Record<string, unknown>;

beforeEach(() => {
  vi.useFakeTimers();
  device.evidence = [];
  Object.defineProperty(navigator, "locks", { configurable: true, value: { request: async (_key: string, options: any, callback?: any) => (callback ?? options)({ name: _key }) } });
  localStorage.clear();
  sessionStorage.clear();
  patches = []; formResponses = []; unexpected = []; currentStatus = "IN_PROGRESS";
  readDraft = () => Promise.resolve(json({ draft: null }));
  laundryResponse = { ok: true, savedUpdate: savedLaundry() };
  clockResponse = () => Promise.resolve(json({ ok: true }));
  preflightBody = { activeJob: null };
  submitResponse = deferred<Response>(); gpsResponse = deferred();
  device.gps.mockReset().mockReturnValue(gpsResponse.promise);
  // The client has no independent auth fetch: authenticated form/briefing/draft
  // responses are fixtures; PATCH 401/403 behavior is exercised below.
  fetchMock = vi.fn((input: RequestInfo | URL, options: RequestInit = {}) => {
    const url = String(input); const method = options.method ?? "GET";
    if ((url.endsWith("/stop") || url.endsWith("/start")) && method === "POST") return clockResponse();
    if (url.endsWith("/action-recovery") && method === "POST") return Promise.resolve(json({ ok: true, state: "COMMITTED", result: { status: 200, body: { ok: true } } }));
    if (url === "/api/jobs/job/form" && method === "GET") return formResponses.shift() ?? Promise.resolve(json(form(currentStatus)));
    if (url === "/api/cleaner/jobs/job/briefing" && method === "GET") return Promise.resolve(json({}));
    // Start pre-flight (F10, 2026-12-03) and the live-location notice read by the location gate.
    if (url === "/api/cleaner/jobs/job/start" && method === "GET") return Promise.resolve(json(preflightBody));
    if (url === "/api/me/location-notice" && method === "GET") return Promise.resolve(json({ acknowledged: true, version: 1 }));
    if (url === "/api/cleaner/property-access/property" && method === "GET") return Promise.resolve(json({}));
    if (url === "/api/cleaner/jobs/job/form-validation" && method === "GET") return Promise.resolve(json({ enforceExtended: false }));
    // Airbnb turnovers read "Looks unused — ask the office" for the job screen (2026-11-28).
    if (url === "/api/cleaner/jobs/job/unused-check" && method === "GET") return Promise.resolve(json({ jobId: "job", checks: [], canAsk: true, refusal: null }));
    // The cleaning focus for the popup and Wrap up (pilot "Cleaning focus", 2026-11-30): none here.
    if (url === "/api/cleaner/jobs/job/cleaning-focus" && method === "GET") return Promise.resolve(json({ jobId: "job", status: "none" }));
    if (url === "/api/cleaner/jobs/job/draft") {
      if (method === "GET") return readDraft();
      if (method === "DELETE") return Promise.resolve(json({ ok: true }));
      if (method === "PATCH") {
        const response = deferred<Response>();
        patches.push({ body: JSON.parse(String(options.body)), options, response });
        return response.promise;
      }
    }
    if (url === "/api/cleaner/jobs/job/submit" && method === "POST") return submitResponse.promise;
    if (url === "/api/cleaner/jobs/job/laundry-status" && method === "POST") return Promise.resolve(json(laundryResponse));
    if (url === "/api/cleaner/jobs/job/gps-checkout" && method === "POST") return Promise.resolve(json({ ok: true }));
    unexpected.push(`${method} ${url}`);
    return Promise.reject(new Error(`Unexpected fixture request: ${method} ${url}`));
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals();
  expect(unexpected).toEqual([]);
});

async function mount(expectForm = true) {
  let view!: ReturnType<typeof render>;
  await act(async () => { view = render(<JobWorkspace key={identity} jobId="job" draftIdentity={identity} />); });
  if (expectForm) expect(screen.getByLabelText("Fixture answer")).toBeInTheDocument();
  return view;
}
const edit = (value: string) => fireEvent.change(screen.getByLabelText("Fixture answer"), { target: { value } });
async function advance(ms = 1500) { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); }
async function respond(index: number, response = acknowledgement()) {
  await act(async () => { patches[index].response.resolve(response); });
}
const calls = (suffix: string, method: string) => fetchMock.mock.calls.filter(([url, options]) => String(url).endsWith(suffix) && (options?.method ?? "GET") === method);
async function submit() {
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Submit fixture" })); });
  expect(calls("/submit", "POST")).toHaveLength(1);
  currentStatus = "SUBMITTED";
  await act(async () => { // The server confirms the stopped clock; only then is checkout GPS requested.
    submitResponse.resolve(json({ ok: true, submissionId: "submission", clockOut: { timeLogId: "time-log" } })); });
  expect(device.gps).toHaveBeenCalledTimes(1);
  // Shared cleanup belongs to the submit transaction, never a delayed browser DELETE.
  expect(calls("/draft", "DELETE")).toHaveLength(0);
}

describe("real JobWorkspace draft lifecycle", () => {
  it("restores the committed payload and original time after send, reload and a fresh second session; Edit preserves the receipt", async () => {
    const receipt = savedLaundry({ outcome: "READY_FOR_PICKUP", bagCount: "2", bagLocation: "Shelf", photoKey: "laundry/photo.jpg", photoUrl: "/photo.jpg" });
    laundryResponse = { ok: true, recordedLaundryBagCount: 2, savedUpdate: receipt };
    let view = await mount();
    fireEvent.click(screen.getByText("Prepare ready fixture"));
    fireEvent.change(screen.getByLabelText("Fixture bags"), { target: { value: "2" } });
    await act(async () => { fireEvent.click(screen.getByText("Send laundry fixture")); });
    const originalTime = latestApi.laundryEarlySentAt;
    expect(originalTime).toContain("2:06");
    expect(latestApi.laundryLocked).toBe(true);
    view.unmount();
    // Even a stale pre-send mirror must not replace the canonical receipt.
    localStorage.setItem(mirrorKey, localEnvelope({ laundry: { outcome: "NOT_READY", bagLocation: "Old place" } }));
    const persisted = { ...form(), laundryState: { savedUpdate: receipt, readinessBaselineRecorded: true, recordedLaundryBagCount: 2 } };
    formResponses.push(Promise.resolve(json(persisted)));
    view = await mount();
    expect(latestApi.laundryLocked).toBe(true);
    expect(latestApi.laundryBagLocation).toBe("Shelf");
    expect(latestApi.laundryPhoto[0].key).toBe(receipt.photoKey);
    expect(latestApi.laundryEarlySentAt).toBe(originalTime);
    view.unmount(); localStorage.clear(); sessionStorage.clear();
    formResponses.push(Promise.resolve(json(persisted)));
    view = await mount();
    expect(latestApi.laundryLocked).toBe(true);
    expect(latestApi.laundryEarlySentAt).toBe(originalTime);
    await act(async () => { latestApi.beginLaundryEdit(); latestApi.setLaundryBagLocation("Edited shelf"); });
    expect(latestApi.laundryLocked).toBe(false);
    expect(latestApi.laundryEarlySentAt).toBe(originalTime);
    await advance();
    view.unmount();
    formResponses.push(Promise.resolve(json(persisted)));
    await mount();
    expect(latestApi.laundryBagLocation).toBe("Edited shelf");
    expect(latestApi.laundryLocked).toBe(false);
    expect(latestApi.laundryEarlySentAt).toBe(originalTime);
    expect(calls("/laundry-status", "POST")).toHaveLength(1);
    // A duplicate response cannot claim that edited details have been sent.
    laundryResponse = { ok: true, duplicated: true, recordedLaundryBagCount: 2, savedUpdate: receipt };
    await act(async () => { fireEvent.click(screen.getByText("Send laundry fixture")); });
    expect(latestApi.laundryEarlySentAt).toBe(originalTime);
    expect(latestApi.laundryBagLocation).toBe("Edited shelf");
    expect(latestApi.laundryLocked).toBe(false);
    expect(screen.getByTestId("laundry-notice")).toHaveTextContent("These edits were not sent");
  });
  it("omits an unchanged restored early update from final submission", async () => {
    const original = form();
    const receipt = savedLaundry({ outcome: "READY_FOR_PICKUP", bagLocation: "Shelf", bagCount: "2", photoKey: "laundry/photo.jpg", photoUrl: "/photo.jpg" });
    formResponses.push(Promise.resolve(json({ ...original, job: { ...original.job, jobType: "AIRBNB_TURNOVER", property: { ...original.job.property, laundryEnabled: true } }, laundryState: { savedUpdate: receipt, readinessBaselineRecorded: true, recordedLaundryBagCount: 2 } })));
    await mount();
    await act(async () => { latestApi.requestSubmit(); });
    expect(calls("/submit", "POST")).toHaveLength(1);
    const body = JSON.parse(calls("/submit", "POST")[0][1].body);
    expect(body).not.toHaveProperty("laundryOutcome");
    expect(calls("/laundry-status", "POST")).toHaveLength(0);
  });
  it.each(["NOT_READY", "NO_PICKUP_REQUIRED"])("restores saved %s without sending", async outcome => {
    formResponses.push(Promise.resolve(json({ ...form(), laundryState: { savedUpdate: savedLaundry({ outcome, skipCode: "OTHER", skipNote: "No used linen" }) } })));
    await mount();
    expect(latestApi.laundryOutcome).toBe(outcome);
    expect(latestApi.laundrySkipNote).toBe("No used linen");
    expect(latestApi.laundryLocked).toBe(true);
    expect(calls("/laundry-status", "POST")).toHaveLength(0);
  });

  it.each([null, 4])("uses the canonical persisted baseline on reload (count=%s)", async count => {
    localStorage.setItem(mirrorKey, localEnvelope({ answers: {}, laundry: { outcome: "READY_FOR_PICKUP", bagCount: "9" } }));
    formResponses.push(Promise.resolve(json({ ...form(), laundryState: { readinessBaselineRecorded: true, recordedLaundryBagCount: count, latestConfirmation: { notes: "Driver comment" } } })));
    await mount();
    expect(screen.getByLabelText("Fixture bags")).toHaveValue(count === null ? "" : String(count));
    expect(screen.getByLabelText("Fixture bags")).toBeDisabled();
  });
  it("retains the optional count in drafts and freezes the actual ready receipt on duplicate", async () => {
    laundryResponse = { ok: true, duplicated: true, recordedLaundryBagCount: 2, savedUpdate: savedLaundry({ outcome: "READY_FOR_PICKUP", bagCount: "2", bagLocation: "Shelf", photoKey: "laundry/photo.jpg", photoUrl: "/photo.jpg" }) };
    const view = await mount();
    fireEvent.click(screen.getByText("Prepare ready fixture"));
    fireEvent.change(screen.getByLabelText("Fixture bags"), { target: { value: "3" } });
    await advance();
    expect(patches.at(-1)?.body.state.laundry.bagCount).toBe("3");
    view.unmount(); await mount();
    expect(screen.getByLabelText("Fixture bags")).toHaveValue("3");
    await act(async () => { fireEvent.click(screen.getByText("Send laundry fixture")); });
    expect(JSON.parse(calls("/laundry-status", "POST")[0][1].body).laundryBagCount).toBe(3);
    expect(screen.getByLabelText("Fixture bags")).toHaveValue("2");
    expect(screen.getByLabelText("Fixture bags")).toBeDisabled();
  });
  it("rejects an invalid explicit ready count before dispatch but leaves blank unknown", async () => {
    await mount(); fireEvent.click(screen.getByText("Prepare ready fixture"));
    fireEvent.change(screen.getByLabelText("Fixture bags"), { target: { value: "1.5" } });
    await act(async () => { fireEvent.click(screen.getByText("Send laundry fixture")); });
    expect(calls("/laundry-status", "POST")).toHaveLength(0);
    expect(screen.getByTestId("laundry-notice")).toHaveTextContent("whole number");
    fireEvent.change(screen.getByLabelText("Fixture bags"), { target: { value: "" } });
    laundryResponse = { ok: true, savedUpdate: savedLaundry({ outcome: "READY_FOR_PICKUP", bagLocation: "Shelf", photoKey: "laundry/photo.jpg", photoUrl: "/photo.jpg" }) };
    await act(async () => { fireEvent.click(screen.getByText("Send laundry fixture")); });
    expect(JSON.parse(calls("/laundry-status", "POST")[0][1].body)).not.toHaveProperty("laundryBagCount");
    expect(screen.getByLabelText("Fixture bags")).toHaveValue("");
    expect(screen.getByLabelText("Fixture bags")).toBeDisabled();
  });
  it("keeps offline edits while clock and laundry commands do not dispatch or replay on reconnect", async () => {
    await mount();
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    await act(async () => { window.dispatchEvent(new Event("offline")); });
    edit("offline original");
    await act(async () => {
      fireEvent.click(screen.getByText("Pause fixture")); fireEvent.click(screen.getByText("Start fixture"));
      fireEvent.click(screen.getByText("Prepare laundry fixture"));
    });
    await act(async () => { fireEvent.click(screen.getByText("Send laundry fixture")); });
    expect(calls("/stop", "POST")).toHaveLength(0); expect(calls("/start", "POST")).toHaveLength(0);
    expect(calls("/laundry-status", "POST")).toHaveLength(0);
    online.mockReturnValue(true);
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect(calls("/stop", "POST")).toHaveLength(0);
    expect(screen.getByLabelText("Fixture answer")).toHaveValue("offline original");
    online.mockRestore();
  });
  it("blocks uncertain clock retries across remount until a fresh authenticated status read succeeds", async () => {
    clockResponse = () => Promise.reject(new TypeError("response lost after commit"));
    const view = await mount(); edit("keep my evidence notes");
    await act(async () => { fireEvent.click(screen.getByText("Pause fixture")); });
    expect(screen.getByText("Action outcome needs checking")).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByText("Pause fixture")); });
    expect(calls("/stop", "POST")).toHaveLength(1);
    view.unmount(); await mount();
    expect(screen.getByText("Action outcome needs checking")).toBeInTheDocument();
    formResponses.push(Promise.resolve(json({ error: "unavailable" }, 503)));
    await act(async () => { fireEvent.click(screen.getByText("Check latest server status")); });
    expect(screen.getByText("Action outcome needs checking")).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByText("Check latest server status")); });
    expect(screen.queryByText("Action outcome needs checking")).not.toBeInTheDocument();
    expect(calls("/stop", "POST")).toHaveLength(1);
    expect(screen.getByLabelText("Fixture answer")).toHaveValue("keep my evidence notes");
    clockResponse = () => Promise.resolve(json({ ok: true }));
    await act(async () => { fireEvent.click(screen.getByText("Pause fixture")); });
    expect(calls("/stop", "POST")).toHaveLength(2);
  });
  it.each([false, true])("keeps acknowledged early laundry saved without claiming delivery (duplicate=%s)", async duplicated => {
    const warning = "Laundry update saved, but notification delivery could not be confirmed. Contact the office if urgent.";
    laundryResponse = duplicated ? { ok: true, duplicated: true, savedUpdate: savedLaundry() } : { ok: true, duplicated: false, savedUpdate: savedLaundry(), deliveryWarning: warning };
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Prepare laundry fixture" }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Send laundry fixture" })); });
    expect(screen.getByTestId("laundry-saved")).toHaveTextContent("Saved");
    expect(screen.getByTestId("laundry-notice")).toHaveTextContent(duplicated ? "Laundry update already saved." : warning);
    expect(screen.queryByText("Sent to the laundry team and admin.")).toBeNull();
    const call = calls("/laundry-status", "POST")[0];
    expect(call[1].headers).toMatchObject({ "X-Cleaner-Draft-Identity": identity });
    expect(JSON.parse(String(call[1].body)).formRevision).toBe("b".repeat(64));
    expect(calls("/laundry-status", "POST")).toHaveLength(1);
  });
  it("keeps answers and the local evidence draft when the server rejects a changed form", async () => {
    await mount(); edit("keep my work"); await advance();
    fireEvent.click(screen.getByRole("button", { name: "Submit fixture" }));
    await act(async () => { submitResponse.resolve(json({ code: "FORM_CHANGED",
      error: "The job form changed. Your answers and evidence have been kept." }, 409)); });
    expect(screen.getByLabelText("Fixture answer")).toHaveValue("keep my work");
    expect(localStorage.getItem(mirrorKey)).toContain("keep my work");
    expect(calls("/draft", "DELETE")).toHaveLength(0);
    expect(device.gps).not.toHaveBeenCalled();
    expect(screen.getByText(/The job form changed/)).toBeInTheDocument();
  });
  it("invalidates active and queued draft saves when refresh detects a different actor", async () => {
    await mount(); edit("first"); await advance();
    edit("queued"); await advance();
    expect(patches).toHaveLength(1);
    const mirror = localStorage.getItem(mirrorKey);
    formResponses.push(Promise.resolve(json({ ...form(), draftIdentity: "b".repeat(64) })));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Refresh fixture" })); });
    expect(screen.getByRole("button", { name: "Reload workspace" })).toBeInTheDocument();
    await respond(0); await advance();
    fireEvent(window, new Event("pagehide")); await advance(0);
    expect(patches).toHaveLength(1);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(localStorage.getItem(mirrorKey)).toBe(mirror);
  });

  it("refuses a different actor context before reading or writing drafts", async () => {
    formResponses.push(Promise.resolve(json({ ...form(), draftIdentity: "b".repeat(64) })));
    localStorage.setItem(mirrorKey, localEnvelope({ answers: { note: "retained" } }));
    await mount(false); await advance();
    expect(screen.getByRole("button", { name: "Reload workspace" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Fixture answer")).not.toBeInTheDocument();
    expect(calls("/draft", "GET")).toHaveLength(0);
    expect(patches).toHaveLength(0);
    expect(localStorage.getItem(mirrorKey)).toContain("retained");
  });

  it("does not restore legacy or other-identity local answers and sends the identity header", async () => {
    const legacy = "cleaner-job-draft-v2:job";
    localStorage.setItem(legacy, JSON.stringify({ answers: { note: "legacy private" } }));
    localStorage.setItem(`cleaner-job-draft-v3:${"b".repeat(64)}`, JSON.stringify({ version: 1, identity: "b".repeat(64), state: { answers: { note: "other private" } } }));
    await mount();
    expect(screen.getByLabelText("Fixture answer")).toHaveValue("");
    expect(screen.getByText(/older unscoped local draft was not loaded/i)).toBeInTheDocument();
    expect(calls("/draft", "GET")[0][1].headers).toMatchObject({ "X-Cleaner-Draft-Identity": identity });
    edit("current actor"); await advance();
    expect(patches[0].options.headers).toMatchObject({ "X-Cleaner-Draft-Identity": identity });
    expect(patches[0].body.state.answers.note).toBe("current actor");
    await respond(0);
    await submit();
    expect(calls("/draft", "DELETE")).toHaveLength(0);
    expect(localStorage.getItem(legacy)).toContain("legacy private");
  });

  it.each(["http", "parse", "network"] as const)("blocks saves and preserves the mirror after failed initial read (%s), then restores on retry", async (failure) => {
    const mirror = localEnvelope({ answers: { localOnly: "unsent" }, updatedAt: "2026-09-08T10:00:00Z" });
    localStorage.setItem(mirrorKey, mirror);
    readDraft = () => failure === "network"
      ? Promise.reject(new Error("Draft read unavailable"))
      : Promise.resolve(failure === "http" ? json({}, 503) : new Response("{"));
    await mount(false);
    expect(screen.getByText(/Could not restore saved progress/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Fixture answer")).not.toBeInTheDocument();
    expect(calls("/draft", "GET")).toHaveLength(1);
    await advance();
    expect(patches).toHaveLength(0);
    fireEvent(window, new Event("pagehide"));
    await advance(0);
    expect(patches).toHaveLength(0);
    expect(localStorage.getItem(mirrorKey)).toBe(mirror);
    readDraft = () => Promise.resolve(json(draftEnvelope()));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Try again" })); });
    expect(calls("/draft", "GET")).toHaveLength(2);
    expect(screen.getByLabelText("Fixture answer")).toHaveValue("server answer");
    await advance();
    expect(patches).toHaveLength(1);
    expect(patches[0].body.state.answers).toEqual({ note: "server answer", localOnly: "unsent" });
    await respond(0);
    expect(screen.getByRole("status")).toHaveTextContent("Draft save confirmed");
  });

  it.each([null, {}, { draft: [] }, { draft: {} },
    { draft: { ...draftEnvelope().draft, state: [] } },
    { draft: { ...draftEnvelope().draft, editorSessionId: null } },
  ])("rejects malformed draft envelope %j without overwriting local progress", async (body) => {
    const mirror = localEnvelope({ answers: { note: "local" } });
    localStorage.setItem(mirrorKey, mirror);
    readDraft = () => Promise.resolve(json(body));
    await mount(false); await advance();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(patches).toHaveLength(0);
    expect(localStorage.getItem(mirrorKey)).toBe(mirror);
  });

  it("a confirmed empty server draft restores local progress and enables saving", async () => {
    localStorage.setItem(mirrorKey, localEnvelope({ answers: { note: "local answer" } }));
    await mount();
    expect(screen.getByLabelText("Fixture answer")).toHaveValue("local answer");
    await advance(); expect(patches[0].body.state.answers.note).toBe("local answer");
    await respond(0);
  });

  it.each(["success", "failure"])("ignores stale initial hydration %s after a newer load restores and the user edits", async (outcome) => {
    const older = deferred<Response>();
    let readCount = 0;
    readDraft = () => ++readCount === 1 ? older.promise : Promise.resolve(json(draftEnvelope("newer restoration")));
    const mirror = localEnvelope({ answers: { localOnly: "unsent" } });
    localStorage.setItem(mirrorKey, mirror);
    await mount(false);
    await advance(); fireEvent(window, new Event("pagehide")); await advance(0);
    expect(patches).toHaveLength(0);
    expect(localStorage.getItem(mirrorKey)).toBe(mirror);
    await act(async () => { fireEvent(window, new Event("focus")); });
    expect(calls("/draft", "GET")).toHaveLength(2);
    expect(screen.getByLabelText("Fixture answer")).toHaveValue("newer restoration");
    edit("new edit");
    await act(async () => { older.resolve(outcome === "success" ? json(draftEnvelope("stale restoration")) : json({}, 503)); });
    expect(screen.getByLabelText("Fixture answer")).toHaveValue("new edit");
    expect(screen.queryByText(/Could not restore saved progress/)).not.toBeInTheDocument();
    await advance();
    expect(patches).toHaveLength(1);
    expect(patches[0].body.state.answers.note).toBe("new edit");
    await respond(0);
  });

  it("focus refreshes keep the active control mounted on success and failure without restoring again", async () => {
    await mount();
    const input = screen.getByLabelText("Fixture answer");
    edit("upload in progress");
    const refresh = deferred<Response>(); formResponses.push(refresh.promise);
    await act(async () => { fireEvent(window, new Event("focus")); });
    expect(screen.getByLabelText("Fixture answer")).toBe(input);
    await act(async () => { refresh.resolve(json({}, 503)); });
    expect(screen.getByLabelText("Fixture answer")).toBe(input);
    expect(input).toHaveValue("upload in progress");
    await act(async () => { fireEvent(window, new Event("focus")); });
    expect(screen.getByLabelText("Fixture answer")).toBe(input);
    // Initial hydration plus two evidence-only focus reads preserve the mounted form.
    expect(calls("/draft", "GET")).toHaveLength(3);
    await advance(); await respond(0);
  });

  it.each([401, 403])("refresh %s removes job content/actions and invalidates queued saves even with a non-JSON error", async (status) => {
    await mount(); edit("running"); await advance();
    edit("queued"); await advance();
    expect(patches).toHaveLength(1);
    const mirror = localStorage.getItem(mirrorKey);
    formResponses.push(Promise.resolve(new Response("Access denied", { status })));
    await act(async () => { fireEvent(window, new Event("focus")); });
    expect(screen.queryByTestId("job-status")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Fixture answer")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Submit fixture" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(screen.getByText(status === 401 ? "Sign in again to access this job." : "You no longer have access to this job.")).toBeInTheDocument();
    await respond(0);
    fireEvent(window, new Event("pagehide")); await advance(5000);
    expect(patches).toHaveLength(1);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry save" })).not.toBeInTheDocument();
    expect(localStorage.getItem(mirrorKey)).toBe(mirror);

    // A successful authorization retry must restore again, not trust the old
    // hydrated flag. Hold that read to verify pagehide cannot save prematurely.
    const restoration = deferred<Response>(); readDraft = () => restoration.promise;
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Try again" })); });
    expect(calls("/draft", "GET")).toHaveLength(3);
    fireEvent(window, new Event("pagehide")); await advance();
    expect(patches).toHaveLength(1);
    expect(screen.queryByLabelText("Fixture answer")).not.toBeInTheDocument();
    await act(async () => { restoration.resolve(json({ draft: null })); });
    expect(screen.getByLabelText("Fixture answer")).toHaveValue("queued");
    await advance(); expect(patches).toHaveLength(2);
    await respond(1);
  });

  it("stale initial success cannot hydrate after a newer restoration fails", async () => {
    const older = deferred<Response>();
    let reads = 0;
    readDraft = () => ++reads === 1 ? older.promise : Promise.resolve(json({}, 503));
    const mirror = localEnvelope({ answers: { note: "local progress" } });
    localStorage.setItem(mirrorKey, mirror);
    await mount(false);
    await act(async () => { fireEvent(window, new Event("focus")); });
    expect(calls("/draft", "GET")).toHaveLength(2);
    expect(screen.getByText(/Could not restore saved progress/)).toBeInTheDocument();
    await act(async () => { older.resolve(json(draftEnvelope("stale success"))); });
    fireEvent(window, new Event("pagehide")); await advance();
    expect(screen.queryByLabelText("Fixture answer")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(localStorage.getItem(mirrorKey)).toBe(mirror);
    expect(patches).toHaveLength(0);
  });

  it("mirrors edits immediately and debounces without a PATCH on each cleanup or acknowledgement loop", async () => {
    const view = await mount();
    edit("first"); await advance(700);
    edit("latest");
    expect(JSON.parse(localStorage.getItem(mirrorKey)!).state.answers.note).toBe("latest");
    expect(patches).toHaveLength(0);
    await advance(1499); expect(patches).toHaveLength(0);
    await advance(1); expect(patches).toHaveLength(1);
    expect(patches[0].body.state.answers.note).toBe("latest");
    expect(screen.getByRole("status")).toHaveTextContent("Saving draft...");
    await respond(0);
    expect(screen.getByRole("status")).toHaveTextContent("Draft save confirmed");
    await advance(5000); expect(patches).toHaveLength(1);
    edit("local before leaving"); view.unmount(); await advance();
    expect(patches).toHaveLength(1);
    expect(JSON.parse(localStorage.getItem(mirrorKey)!).state.answers.note).toBe("local before leaving");
  });

  it.each([401, 403, 503])("shows a failed PATCH %s and retries the current snapshot through the real status button", async (status) => {
    await mount(); edit("retry me"); await advance();
    await respond(0, json({ error: "private server details" }, status));
    expect(screen.getByRole("alert")).toHaveTextContent("Draft not saved");
    expect(screen.queryByText(/private server details/)).not.toBeInTheDocument();
    expect(localStorage.getItem(mirrorKey)).toContain("retry me");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Retry save" })); });
    expect(patches).toHaveLength(2);
    expect(patches[1].body.state.answers).toEqual({ note: "retry me" });
    await respond(1);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Draft save confirmed");
  });

  it("an edit invalidates an older acknowledgement before the next debounce sends", async () => {
    await mount(); edit("old"); await advance();
    edit("new"); await respond(0);
    expect(screen.getByRole("status")).toHaveTextContent("Saving draft...");
    expect(patches).toHaveLength(1);
    await advance(); expect(patches[1].body.state.answers.note).toBe("new");
    await respond(1); expect(screen.getByRole("status")).toHaveTextContent("Draft save confirmed");
  });

  it.each([200, 409])("submit drops queued saves and suppresses a late PATCH %s while GPS is pending", async (status) => {
    await mount(); edit("running"); await advance();
    edit("queued"); await advance();
    expect(patches).toHaveLength(1); // Second snapshot waits in the real hook.
    await submit();
    expect(JSON.parse(String(calls("/submit", "POST")[0][1].body)).data.note).toBe("queued");
    expect(JSON.parse(String(calls("/submit", "POST")[0][1].body))).toMatchObject({
      formContractVersion: 1, formRevision: "b".repeat(64),
    });
    expect(localStorage.getItem(mirrorKey)).toBeNull();
    await respond(0, status === 200 ? acknowledgement() : json({}, status));
    fireEvent(window, new Event("pagehide")); await advance(5000);
    expect(patches).toHaveLength(1);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry save" })).not.toBeInTheDocument();
    expect(localStorage.getItem(mirrorKey)).toBeNull();
    expect(calls("/form", "GET")).toHaveLength(1); // GPS has prevented the submit refresh.
    await act(async () => { gpsResponse.resolve({ lat: -33, lng: 151, accuracy: 5 }); });
    expect(screen.getByTestId("job-status")).toHaveTextContent("SUBMITTED");
    await advance(); expect(patches).toHaveLength(1);
    expect(localStorage.getItem(mirrorKey)).toBeNull();
  });

  it("a pre-submit refresh cannot release the submit guard; a fresh reopened read resumes saving", async () => {
    await mount(); edit("submitted answer");
    const stale = deferred<Response>(); formResponses.push(stale.promise);
    fireEvent.click(screen.getByRole("button", { name: "Refresh fixture" }));
    await submit();
    await act(async () => { stale.resolve(json(form("IN_PROGRESS"))); });
    fireEvent(window, new Event("pagehide")); await advance();
    expect(patches).toHaveLength(0);
    expect(localStorage.getItem(mirrorKey)).toBeNull();
    currentStatus = "IN_PROGRESS";
    await act(async () => { gpsResponse.resolve({ lat: -33, lng: 151, accuracy: 5 }); });
    edit("reopened answer");
    expect(JSON.parse(localStorage.getItem(mirrorKey)!).state.answers.note).toBe("reopened answer");
    await advance(); expect(patches).toHaveLength(1);
    expect(patches[0].body.state.answers.note).toBe("reopened answer");
    await respond(0); expect(screen.getByRole("status")).toHaveTextContent("Draft save confirmed");
  });
});

describe("workspace acknowledged upload restoration", () => {
  const media = { key: "forms/job/capture/cleaner/photo.jpg", url: "https://safe.invalid/photo.jpg", kind: "image" as const, name: "photo.jpg" };
  function lostCallback(status = "uploaded", destination: any = { type: "formField", fieldId: "photo" }) {
    const record = { draftIdentity: identity, jobId: "job", templateId: "template", formRevision: "b".repeat(64), id: "capture", fieldId: destination.type === "bulkPool" ? "bulkPool" : "photo", destination, filename: "photo.jpg", mime: "image/jpeg", blob: new Blob(["original"]), createdAt: 1, folder: "forms", source: "camera", status, receipt: media };
    device.evidence = [record];
    readDraft = () => Promise.resolve(json({ draft: { evidenceReceipts: { capture: { key: media.key, fieldId: record.fieldId, destination, version: 0, draftIdentity: identity, formRevision: record.formRevision } }, state: destination.type === "bulkPool" ? { bulkPool: [media] } : { uploads: { photo: [media] } } } }));
  }
  it.each(["uploaded", "attached"])("restores a missed photo callback from %s before validation; next submit carries its key", async status => {
    const payload = form(); payload.template.schema.sections = [{ id: "room", fields: [{ id: "photo", label: "Required proof", type: "photo", required: true }] }] as any;
    formResponses.push(Promise.resolve(json(payload))); await mount(); lostCallback(status);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Submit fixture" })); });
    expect(calls("/submit", "POST")).toHaveLength(0); expect(latestApi.uploads.photo).toEqual([media]);
    expect(screen.getByText("Saved uploads restored. Review the form and submit again.")).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Submit fixture" })); });
    expect(calls("/submit", "POST")).toHaveLength(1); expect(JSON.parse(String(calls("/submit", "POST")[0][1].body)).data.uploads.photo).toEqual([media.key]);
  });
  it("restores the pool before autoassign preparation saves; next preparation confirms the current restored pool", async () => {
    await mount(); lostCallback("uploaded", { type: "bulkPool" });
    await act(async () => { await expect(latestApi.prepareBulkAutoAssign!()).rejects.toThrow("Saved uploads restored"); });
    expect(patches).toHaveLength(0); expect(latestApi.bulkPool).toEqual([media]);
    let prepared!: Promise<void>;
    await act(async () => { prepared = latestApi.prepareBulkAutoAssign!(); await Promise.resolve(); });
    expect(patches).toHaveLength(1); expect(patches[0].body.state.bulkPool).toEqual([media]);
    await respond(0); await expect(prepared).resolves.toBeUndefined();
  });
  it("does not require manual removal of an inactive failed optional capture", async () => {
    await mount(); lostCallback(); readDraft = () => Promise.resolve(json({ draft: null }));
    device.evidence[0].error = "Upload failed";
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Submit fixture" })); });
    expect(calls("/submit", "POST")).toHaveLength(1); expect(latestApi.uploads.photo).toBeUndefined(); expect(device.evidence[0].status).toBe("uploaded");
    expect(screen.queryByRole("region", { name: "Device evidence recovery" })).not.toBeInTheDocument();
    expect(screen.queryByText("Saved file copies")).not.toBeInTheDocument();
  });
  it("still blocks a missing required photo instead of counting the failed attempt as evidence", async () => {
    const payload = form(); payload.template.schema.sections = [{ id: "room", fields: [{ id: "photo", label: "Required proof", type: "photo", required: true }] }] as any;
    formResponses.push(Promise.resolve(json(payload))); await mount(); lostCallback(); readDraft = () => Promise.resolve(json({ draft: null }));
    device.evidence[0].error = "Upload failed";
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Submit fixture" })); });
    expect(calls("/submit", "POST")).toHaveLength(0); expect(latestApi.uploads.photo).toBeUndefined();
  });
  it("blocks an upload still running after its field unmounts", async () => {
    await mount(); const finish = beginActiveEvidenceUpload({ draftIdentity: identity, jobId: "job", templateId: "template", formRevision: "b".repeat(64) });
    try {
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Submit fixture" })); });
      expect(calls("/submit", "POST")).toHaveLength(0);
      expect(screen.getByText("An upload is still running. Wait for it to finish before submitting.")).toBeInTheDocument();
    } finally { finish(); }
  });
});
describe("submission correction notices preserve draft ownership", () => {
 it.each([
   [{ stockCorrectionRequired: true }, "Stock was already recorded"],
   [{ payRequestsAlreadyRecorded: 1 }, "Existing extra-payment requests were kept"],
 ])("shows explicit office correction outcome without a delayed shared draft delete (%j)", async (result, message) => {
   await mount(); edit("complete");
   fireEvent.click(screen.getByRole("button", { name: "Submit fixture" })); await act(async () => {});
   currentStatus = "SUBMITTED";
   await act(async () => { submitResponse.resolve(json({ ok: true, submissionId: "submission", ...result })); });
   await act(async () => { gpsResponse.resolve({ lat: -33, lng: 151, accuracy: 5 }); });
   expect(screen.getByText(new RegExp(String(message)))).toBeInTheDocument();
   await advance(3000); expect(calls("/draft", "DELETE")).toHaveLength(0); expect(patches).toHaveLength(0);
 });
 it("restores optional not-applicable evidence and preserves the decision in explicit submission", async () => {
   const payload = form("IN_PROGRESS") as any;
   payload.jobTasks = [{ id: "optional", title: "Plants", source: "ADMIN", approvalStatus: "APPROVED", executionStatus: "OPEN", visibleToCleaner: true, metadata: { allowNotApplicable: true } }];
   formResponses.push(Promise.resolve(json(payload)));
   localStorage.setItem(mirrorKey, localEnvelope({ taskDrafts: { optional: { decision: "NOT_APPLICABLE", note: "No plants here", proof: [{ key: "proof.jpg", url: "/proof.jpg", kind: "image" }] } } }));
   await mount();
   expect(latestApi.taskDrafts.optional.decision).toBe("NOT_APPLICABLE");
   fireEvent.click(screen.getByRole("button", { name: "Submit fixture" })); await act(async () => {});
   expect(JSON.parse(String(calls("/submit", "POST")[0][1].body)).jobTasks).toEqual([{ id: "optional", decision: "NOT_APPLICABLE", note: "No plants here", proofKeys: ["proof.jpg"] }]);
 });
});
it("restores an unrecognized saved task decision as open and submits it as not completed", async () => {
 const payload = form("IN_PROGRESS") as any;
 payload.jobTasks = [{ id: "pending", title: "Check plants", source: "ADMIN", approvalStatus: "APPROVED", executionStatus: "OPEN", visibleToCleaner: true }];
 formResponses.push(Promise.resolve(json(payload)));
 localStorage.setItem(mirrorKey, localEnvelope({ taskDrafts: { pending: { decision: "OLD_INVALID", note: "Could not access", proof: [] } } }));
 await mount(); expect(latestApi.taskDrafts.pending.decision).toBe("OPEN");
 expect(calls("/submit", "POST")).toHaveLength(0);
 fireEvent.click(screen.getByRole("button", { name: "Submit fixture" })); await act(async () => {});
 expect(JSON.parse(String(calls("/submit", "POST")[0][1].body)).jobTasks[0]).toMatchObject({ id: "pending", decision: "NOT_COMPLETED", note: "Could not access" });
});

it("applies server removal records before restoring a stale local bulk pool", async () => {
  const key = "forms/old-job/capture/cleaner/photo.jpg";
  window.localStorage.setItem(mirrorKey, localEnvelope({ bulkPool: [{ key, kind: "image", url: "/photo.jpg" }] }));
  readDraft = async () => json({ draft: { ...draftEnvelope().draft, evidenceReceipts: { capture: { key, fieldId: "bulkPool", destination: { type: "bulkPool" }, formRevision: "old", draftIdentity: "old", detached: true } }, state: { bulkPool: [] } } });
  render(<JobWorkspace jobId="job" draftIdentity={identity} />);
  await act(async () => {});
  expect(latestApi.bulkPool).toEqual([]);
});


it("restores the cleaner stage after navigating away while keeping job data scoped", async () => {
  const view = await mount();
  expect(screen.getByTestId("active-stage")).toHaveTextContent("4");
  fireEvent.click(screen.getByRole("button", { name: "Travel fixture" }));
  expect(screen.getByTestId("active-stage")).toHaveTextContent("2");
  view.unmount();
  await mount(false);
  expect(screen.getByTestId("active-stage")).toHaveTextContent("2");
});

// Owner decision 2026-11-14: opening a job never stores an empty draft. An
// offer (this cleaner's response PENDING) writes nothing, on the server or in
// the device mirror; an accepted job saves only after something changed.
describe("draft writes begin only after a real change on an accepted job", () => {
  const offered = () => ({ ...form("ASSIGNED"), assignmentState: { responseStatus: "PENDING" } });
  async function hide() {
    await act(async () => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("pagehide"));
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    });
  }

  it("opening an offered job saves no draft, even when the tab is hidden", async () => {
    formResponses.push(Promise.resolve(json(offered())));
    await mount(false);
    await advance(5000);
    await hide();
    expect(patches).toHaveLength(0);
    expect(localStorage.getItem(mirrorKey)).toBeNull();
    // Accepting (a fresh read) still saves nothing until the cleaner changes something.
    formResponses.push(Promise.resolve(json(form("ASSIGNED"))));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Refresh fixture" })); });
    await advance(5000);
    expect(patches).toHaveLength(0);
  });

  it("an accepted job saves nothing on open, then autosaves the first edit", async () => {
    readDraft = () => Promise.resolve(json(draftEnvelope("kept on the server")));
    await mount();
    await advance(5000);
    await hide();
    expect(patches).toHaveLength(0);
    expect(localStorage.getItem(mirrorKey)).toBeNull();
    edit("first real answer");
    expect(localStorage.getItem(mirrorKey)).toContain("first real answer");
    await advance();
    expect(patches).toHaveLength(1);
    expect(patches[0].body.state.answers.note).toBe("first real answer");
    await respond(0);
  });

  it("recovered device work the server lacks is still saved without another edit", async () => {
    localStorage.setItem(mirrorKey, localEnvelope({ answers: { note: "device only" } }));
    await mount();
    await advance();
    expect(patches).toHaveLength(1);
    expect(patches[0].body.state.answers.note).toBe("device only");
    await respond(0);
  });
});

describe("clock-in location and active-job refusal (walk 2026-12-03)", () => {
  const startPosts = () => calls("/start", "POST").map(([, options]) => JSON.parse(String(options.body)));
  it("F9: asks for a location once and replays the briefing retry with the same fix", async () => {
    let posts = 0;
    clockResponse = () => { posts += 1; return Promise.resolve(posts === 1 ? json({ code: "START_BRIEFING_REQUIRED", items: [], reason: "MISSING" }, 409) : json({ ok: true })); };
    await mount();
    device.gps.mockReset().mockResolvedValue({ lat: -33.1, lng: 151.2, accuracy: 9 });
    await act(async () => { await (latestApi.clockIn as unknown as () => Promise<void>)(); });
    expect(device.gps).toHaveBeenCalledTimes(1);
    expect(calls("/start", "GET")).toHaveLength(1);
    await act(async () => { await (latestApi.clockIn as unknown as (o?: unknown, a?: unknown, h?: string) => Promise<void>)(undefined, [], "hash"); });
    expect(device.gps).toHaveBeenCalledTimes(1);
    // The replay does not ask the pre-flight again; the start still decides.
    expect(calls("/start", "GET")).toHaveLength(1);
    expect(startPosts()).toHaveLength(2);
    expect(startPosts()[1].startLocation).toEqual({ lat: -33.1, lng: 151.2, accuracy: 9 });
  });
  it("F9: after the job starts, or after two minutes, the next clock-in asks again", async () => {
    let posts = 0;
    clockResponse = () => { posts += 1; return Promise.resolve(posts === 1 ? json({ code: "START_BRIEFING_REQUIRED", items: [], reason: "MISSING" }, 409) : json({ ok: true })); };
    await mount();
    device.gps.mockReset().mockResolvedValue({ lat: -33.1, lng: 151.2, accuracy: 9 });
    await act(async () => { await (latestApi.clockIn as unknown as () => Promise<void>)(); });
    await advance(2 * 60 * 1000 + 1000);
    await act(async () => { await (latestApi.clockIn as unknown as (o?: unknown, a?: unknown, h?: string) => Promise<void>)(undefined, [], "hash"); });
    expect(device.gps).toHaveBeenCalledTimes(2);
    await act(async () => { await (latestApi.clockIn as unknown as () => Promise<void>)(); });
    expect(device.gps).toHaveBeenCalledTimes(3);
  });
  it("F10: another job on the clock is refused before any location wait, with a link to it", async () => {
    preflightBody = { code: "ACTIVE_JOB_IN_PROGRESS", error: "You already have another active job. Pause or complete it before starting this one.", activeJob: { id: "job-other", jobNumber: "J-42", propertyName: "Harbour View" } };
    await mount();
    await act(async () => { await (latestApi.clockIn as unknown as () => Promise<void>)(); });
    expect(device.gps).not.toHaveBeenCalled();
    expect(startPosts()).toHaveLength(0);
    expect(screen.getByText("Harbour View · Job J-42")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open that job" })).toHaveAttribute("href", "/v2/cleaner/jobs/job-other");
  });
  it("F10: a pre-flight that fails does not block; the start's own 409 shows the same refusal", async () => {
    preflightBody = { unexpected: true };
    clockResponse = () => Promise.resolve(json({ code: "ACTIVE_JOB_IN_PROGRESS", error: "Busy elsewhere", activeJob: { id: "job-other", jobNumber: "J-42", propertyName: "Harbour View" } }, 409));
    await mount();
    device.gps.mockReset().mockResolvedValue({ lat: -33.1, lng: 151.2, accuracy: 9 });
    await act(async () => { await (latestApi.clockIn as unknown as () => Promise<void>)(); });
    expect(startPosts()).toHaveLength(1);
    expect(screen.getByText("Busy elsewhere")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open that job" })).toBeInTheDocument();
  });
});

/**
 * Walk 2026-12-03: F9 (location kept for the replay), F10 (pre-flight client),
 * F8 (pre-start ticks survive a reload) and F12 (resume strip order).
 */
import { describe, expect, it, vi } from "vitest";
import { keepStartLocation, reusableStartLocation, START_LOCATION_REUSE_MS } from "@/lib/cleaner/start-location-reuse";
import { clearStartGateTicks, readStartGateTicks, startGateStorageKey, writeStartGateTicks } from "@/lib/cleaner/start-gate-storage";
import { fetchActiveJobConflict, parseActiveJobConflict } from "@/components/v2/cleaner/active-job-conflict";
import { pickResumeJob } from "@/lib/cleaner/resume-job";

describe("F9 clock-in location reuse", () => {
  const fix = { lat: -33.9, lng: 151.2, accuracy: 12 };
  it("reuses the fix for the same job within two minutes", () => {
    const kept = keepStartLocation("job-1", fix, 1_000);
    expect(reusableStartLocation(kept, "job-1", 1_000 + START_LOCATION_REUSE_MS)).toBe(fix);
  });
  it("reuses the no-fix answer with its reason, unchanged", () => {
    const noFix = { noFix: { reason: "Indoors or in a basement", error: "TIMEOUT" } };
    expect(reusableStartLocation(keepStartLocation("job-1", noFix, 0), "job-1", 30_000)).toEqual(noFix);
  });
  it("never reuses across jobs, after the window, or with a clock that went backwards", () => {
    const kept = keepStartLocation("job-1", fix, 10_000);
    expect(reusableStartLocation(kept, "job-2", 10_001)).toBeNull();
    expect(reusableStartLocation(kept, "job-1", 10_000 + START_LOCATION_REUSE_MS + 1)).toBeNull();
    expect(reusableStartLocation(kept, "job-1", 9_000)).toBeNull();
    expect(reusableStartLocation(null, "job-1", 10_000)).toBeNull();
  });
});

describe("F10 active-job pre-flight on the client", () => {
  it("parses the refusal with the other job's name and number", () => {
    expect(parseActiveJobConflict({ code: "ACTIVE_JOB_IN_PROGRESS", error: "Busy", activeJob: { id: "j2", jobNumber: "J-7", propertyName: "Bondi" } }))
      .toEqual({ id: "j2", jobNumber: "J-7", propertyName: "Bondi", message: "Busy" });
    expect(parseActiveJobConflict({ activeJob: null })).toBeNull();
    expect(parseActiveJobConflict(null)).toBeNull();
  });
  it("treats a failed or odd pre-flight as no answer (the start still decides)", async () => {
    const failing = vi.fn(async () => { throw new Error("offline"); }) as unknown as typeof fetch;
    expect(await fetchActiveJobConflict("job-1", failing)).toBeNull();
    const errorStatus = vi.fn(async () => new Response("{}", { status: 500 })) as unknown as typeof fetch;
    expect(await fetchActiveJobConflict("job-1", errorStatus)).toBeNull();
    const ok = vi.fn(async () => new Response(JSON.stringify({ activeJob: { id: "j2", jobNumber: "J-7", propertyName: "Bondi" } }), { status: 200 })) as unknown as typeof fetch;
    expect(await fetchActiveJobConflict("job 1", ok)).toMatchObject({ id: "j2" });
    expect((ok as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0]).toBe("/api/cleaner/jobs/job%201/start");
  });
});

describe("F8 pre-start ticks in session storage", () => {
  function memoryStore() {
    const map = new Map<string, string>();
    return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k), map };
  }
  it("restores the ticks for the same job and cleaner only", () => {
    const store = memoryStore();
    writeStartGateTicks(store, "identity-a", { propertyCodeConfirmed: true, laundryBagConfirmed: false });
    expect(readStartGateTicks(store, "identity-a")).toEqual({ propertyCodeConfirmed: true, laundryBagConfirmed: false });
    expect(readStartGateTicks(store, "identity-b")).toEqual({ propertyCodeConfirmed: false, laundryBagConfirmed: false });
  });
  it("clears once the job starts and on untick, and survives a corrupt or blocked store", () => {
    const store = memoryStore();
    writeStartGateTicks(store, "identity-a", { propertyCodeConfirmed: true, laundryBagConfirmed: true });
    clearStartGateTicks(store, "identity-a");
    expect(store.map.size).toBe(0);
    writeStartGateTicks(store, "identity-a", { propertyCodeConfirmed: true, laundryBagConfirmed: false });
    writeStartGateTicks(store, "identity-a", { propertyCodeConfirmed: false, laundryBagConfirmed: false });
    expect(store.map.size).toBe(0);
    store.setItem(startGateStorageKey("identity-a"), "{not json");
    expect(readStartGateTicks(store, "identity-a").propertyCodeConfirmed).toBe(false);
    const blocked = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }, removeItem: () => { throw new Error("blocked"); } };
    expect(readStartGateTicks(blocked, "identity-a").propertyCodeConfirmed).toBe(false);
    expect(() => writeStartGateTicks(blocked, "identity-a", { propertyCodeConfirmed: true, laundryBagConfirmed: false })).not.toThrow();
  });
});

describe("F12 resume strip order", () => {
  const at = (iso: string) => new Date(iso);
  it("prefers a running clock, then paused, then en route", () => {
    const enRoute = { id: "r", status: "EN_ROUTE", updatedAt: at("2026-12-03T05:00:00Z"), openLogStartedAt: null };
    const paused = { id: "p", status: "PAUSED", updatedAt: at("2026-12-03T04:00:00Z"), openLogStartedAt: null };
    const running = { id: "c", status: "IN_PROGRESS", updatedAt: at("2026-11-16T00:00:00Z"), openLogStartedAt: at("2026-11-16T00:00:00Z") };
    expect(pickResumeJob([enRoute, paused, running])?.id).toBe("c");
    expect(pickResumeJob([enRoute, paused])?.id).toBe("p");
    expect(pickResumeJob([enRoute])?.id).toBe("r");
    expect(pickResumeJob([])).toBeNull();
  });
});

describe("F18 future observation times", () => {
  it("refuses a time more than five minutes ahead of the server clock, with a plain message", async () => {
    const { assertObservedAtNotFuture, OBSERVED_AT_FUTURE_MESSAGE } = await import("@/lib/inventory/urgent-stock-policy");
    const now = new Date("2026-12-03T01:00:00.000Z");
    expect(() => assertObservedAtNotFuture("2026-12-03T01:05:00.000Z", now)).not.toThrow();
    expect(() => assertObservedAtNotFuture("2026-12-03T01:05:01.000Z", now)).toThrow(OBSERVED_AT_FUTURE_MESSAGE);
    expect(() => assertObservedAtNotFuture(null, now)).not.toThrow();
  });
  it("prefill helper: blank count keeps the time blank; a person's time is never overwritten", async () => {
    const { observedAtAfterCountChange, localDateTimeInputValue } = await import("@/lib/inventory/observed-at-input");
    const now = new Date(2026, 11, 3, 9, 15, 7);
    expect(observedAtAfterCountChange("", { value: "", setByPerson: false }, now)).toEqual({ value: "", setByPerson: false });
    expect(observedAtAfterCountChange("2", { value: "", setByPerson: false }, now)).toEqual({ value: localDateTimeInputValue(now), setByPerson: false });
    expect(observedAtAfterCountChange("2", { value: "2026-12-01T08:00:00", setByPerson: true }, now).value).toBe("2026-12-01T08:00:00");
    expect(observedAtAfterCountChange("", { value: "2026-12-01T08:00:00", setByPerson: true }, now).value).toBe("2026-12-01T08:00:00");
    expect(localDateTimeInputValue(now)).toBe("2026-12-03T09:15:07");
  });
});

describe("F4 one press starts the drive for that job only", () => {
  it("starts only the requested job, when it is next and nothing is being driven to", async () => {
    const { autoStartDrivingStop } = await import("@/components/v2/cleaner/driving-mode");
    const stop = (jobId: string, status: string) => ({ jobId, status } as never);
    expect(autoStartDrivingStop({ autoStartJobId: "a", activeStop: null, nextStop: stop("a", "ASSIGNED") })).toMatchObject({ jobId: "a" });
    expect(autoStartDrivingStop({ autoStartJobId: "a", activeStop: null, nextStop: stop("b", "ASSIGNED") })).toBeNull();
    expect(autoStartDrivingStop({ autoStartJobId: "a", activeStop: stop("b", "EN_ROUTE"), nextStop: stop("b", "EN_ROUTE") })).toBeNull();
    expect(autoStartDrivingStop({ autoStartJobId: undefined, activeStop: null, nextStop: stop("a", "ASSIGNED") })).toBeNull();
    expect(autoStartDrivingStop({ autoStartJobId: "a", activeStop: null, nextStop: stop("a", "IN_PROGRESS") })).toBeNull();
  });
});

describe("F26 focus wording", () => {
  it("says what the owner said and promises no automatic hours", async () => {
    const { focusExplainer } = await import("@/lib/cleaning-focus/model");
    const text = focusExplainer("2026-12-01", "2026-12-14");
    expect(text).toContain("Each fortnight the office sets one focus area at every property");
    expect(text).toContain("not on the general cleaning list");
    expect(text).toContain("If it needs extra time, tell the office.");
    expect(focusExplainer("2026-12-01", "2026-12-07")).toMatch(/^Each week/);
    expect(text).not.toMatch(/one extra thing/i);
  });
});

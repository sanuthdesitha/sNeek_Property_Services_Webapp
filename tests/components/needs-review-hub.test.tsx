/** The "Needs review" tab: only while the pilot is on, unknown shown as unknown, the raise draft kept, decisions sent with one key. */
import * as React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { allOff } from "@/lib/pilots/registry";

const m = vi.hoisted(() => ({ role: vi.fn(), ops: vi.fn(), settings: vi.fn(), pilot: vi.fn(), state: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({ requireRole: m.role }));
vi.mock("@/lib/rbac/ops-access", () => ({ getOpsAccess: m.ops }));
vi.mock("@/lib/settings", () => ({ getAppSettings: m.settings }));
vi.mock("@/lib/pilots/state", () => ({ isPilotOn: m.pilot, loadPilotState: m.state }));
vi.mock("@/hooks/use-toast", () => ({ toast: vi.fn() }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => window.location.pathname,
}));

import Page from "@/app/v2/admin/quality/page";
import { QualityHub } from "@/components/v2/admin/quality/hub/quality-hub";
import type { HubContext } from "@/components/v2/admin/quality/hub/hub-types";

type PageContext = { props: { context: { needsReview: { visible: boolean } } } };

const row = {
  submissionId: "s1", jobId: "j1", jobNumber: "J-101", jobHref: "/v2/admin/jobs/j1", submittedAt: "2026-11-27T03:00:00Z",
  propertyId: "p1", propertyName: "Harbour View", cleaners: [{ id: "c1", name: "Ana" }],
  time: { state: "unknown", onSiteMinutes: 40, expectedMinutes: null, cleaners: 1, source: null, reason: "Expected time unknown: no hours." },
  flags: [{ kind: "location", label: "Check-in location", detail: "Ana: Started without a location fix." }],
  unknowns: [{ kind: "integrity", detail: "Photo checks: 2 not checked yet." }],
  sampled: false, review: null,
};
const sample = { ...row, submissionId: "s2", jobId: "j2", jobNumber: "J-102", flags: [], unknowns: [], sampled: true, time: { state: "ok", onSiteMinutes: 120, expectedMinutes: 120, cleaners: 1, source: "JOB", sharePercent: 100 } };
const BODY = {
  rows: [row, sample], total: 2, page: 1, pageSize: 25, counts: { open: 2, reviewed: 0, checked: 9 }, truncated: false,
  thresholds: { readable: true, shortSharePercent: 50, sampleOneIn: 5, estimateSet: false }, categories: [{ key: "bathroom", label: "Bathroom" }], canDecide: true,
};

function pilot(mode: "OFF" | "ON") {
  const state = allOff(true);
  state.pilots["review-flags"] = { mode, userIds: [], propertyIds: [], onSince: mode === "ON" ? "2026-11-28T00:00:00.000Z" : null, changedAt: null, changedById: null };
  return state;
}

const context = (needsReview?: HubContext["needsReview"]): HubContext => ({ canManage: true, inspectorView: false, timeZone: "Australia/Sydney", falseConfirmationDeduction: 10, needsReview });

function stubFetch() {
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("/api/admin/quality/needs-review") && init?.method === "POST") return Promise.resolve(Response.json({ outcome: "REVIEWED", replayed: false, qaIssueHref: null }, { status: 201 }));
    if (url.startsWith("/api/admin/quality/needs-review")) return Promise.resolve(Response.json(BODY));
    if (url.startsWith("/api/admin/quality/options")) return Promise.resolve(Response.json({ cleaners: [], properties: [], inspectors: [], categories: [] }));
    return Promise.resolve(Response.json({ rows: [], total: 0 }));
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("server page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.settings.mockResolvedValue({ timezone: "Australia/Sydney", accountability: { scoring: { falseConfirmationExtraDeduction: 10 } } });
    m.ops.mockResolvedValue(null);
    m.pilot.mockResolvedValue(false);
  });

  it("pilot off or unreadable: no tab; on: ADMIN and OPS_MANAGER, never a QA inspector", async () => {
    m.role.mockResolvedValue({ user: { id: "a", role: "ADMIN" } });
    m.state.mockResolvedValue(pilot("OFF"));
    expect(((await Page()) as unknown as PageContext).props.context.needsReview).toEqual({ visible: false });
    m.state.mockResolvedValue(allOff(false));
    expect(((await Page()) as unknown as PageContext).props.context.needsReview).toEqual({ visible: false });
    m.state.mockResolvedValue(pilot("ON"));
    expect(((await Page()) as unknown as PageContext).props.context.needsReview).toEqual({ visible: true });
    m.role.mockResolvedValue({ user: { id: "q", role: "QA_INSPECTOR" } });
    expect(((await Page()) as unknown as PageContext).props.context.needsReview).toEqual({ visible: false });
  });
});

describe("the hub tab", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/");
  });

  it("hidden while the pilot is off (a stale link falls back to the default tab)", () => {
    const fetchMock = stubFetch();
    window.history.replaceState(null, "", "/v2/admin/quality?tab=needs-review");
    render(<QualityHub context={context({ visible: false })} />);
    expect(screen.queryByRole("link", { name: /Needs review/ })).toBeNull();
    expect(fetchMock.mock.calls.some(([url]) => String(url).startsWith("/api/admin/quality/needs-review"))).toBe(false);
  });

  it("lists why each row is there, says what is unknown, and marks reviewed with a request key", async () => {
    const fetchMock = stubFetch();
    window.history.replaceState(null, "", "/v2/admin/quality?tab=needs-review");
    render(<QualityHub context={context({ visible: true })} />);
    expect(await screen.findAllByText("Ana: Started without a location fix.")).not.toHaveLength(0);
    expect(screen.getAllByText("Unknown: Photo checks: 2 not checked yet.").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Expected time unknown").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Random sample").length).toBeGreaterThan(0);
    fireEvent.click(screen.getAllByRole("button", { name: "Mark reviewed" })[0]);
    await waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(true));
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === "POST")!;
    expect(JSON.parse(String(post[1]!.body))).toMatchObject({ action: "reviewed", submissionId: "s1", requestKey: expect.stringMatching(/^needs-review-/) });
  });

  it("the raise draft survives closing the dialog", async () => {
    stubFetch();
    window.history.replaceState(null, "", "/v2/admin/quality?tab=needs-review");
    render(<QualityHub context={context({ visible: true })} />);
    fireEvent.click((await screen.findAllByRole("button", { name: "Raise QA issue" }))[0]);
    const text = await screen.findByLabelText("What needs fixing");
    fireEvent.change(text, { target: { value: "Check the mirror" } });
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Raise QA issue" })[0]);
    expect((await screen.findByLabelText("What needs fixing")) as HTMLTextAreaElement).toHaveValue("Check the mirror");
  });
});

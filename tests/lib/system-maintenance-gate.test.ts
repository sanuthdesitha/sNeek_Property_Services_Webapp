// @vitest-environment node
/**
 * Maintenance mode request gate (brief feature 3): pure decisions, the session
 * cookie it reads, the 503 answer, the page rewrite, administrators passing,
 * failing open when the state cannot be read, and the real http hook.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-var-requires
const gateModule = require("../../scripts/maintenance/system-maintenance.cjs");
const { isEnforcing, logicalPath, maintenanceDecision, sessionTokenFor, createGate, installMaintenanceGate } = gateModule;

import { classifyStatus } from "@/lib/uploads/upload-errors";
import {
  DEFAULT_MAINTENANCE_MESSAGE,
  SYSTEM_MAINTENANCE_KEY,
  SYSTEM_MAINTENANCE_PILOT,
} from "@/lib/maintenance/system-maintenance";

vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/pilots/state", () => ({ loadPilotState: vi.fn() }));

const ON = { enabled: true, message: "Back at 3pm, sorry." };
const PILOT_ON = { "system-maintenance": { mode: "ON" } };

type FakeRes = { status: number | null; headers: Record<string, unknown>; body: string; writeHead: (s: number, h: Record<string, unknown>) => void; end: (b: string) => void };
function fakeRes(): FakeRes {
  const res: FakeRes = {
    status: null,
    headers: {},
    body: "",
    writeHead(status, headers) {
      res.status = status;
      res.headers = headers;
    },
    end(body) {
      res.body = body;
    },
  };
  return res;
}

function gateWith(overrides: Partial<{ readState: () => Promise<unknown>; userIdFromToken: (t: string) => Promise<string | null>; isActiveAdmin: (id: string) => Promise<boolean> }> = {}) {
  const deps = {
    readState: vi.fn(async () => ({ enforcing: true, message: ON.message })),
    userIdFromToken: vi.fn(async (token: string) => (token === "admin-token" ? "admin-1" : token === "cleaner-token" ? "cleaner-1" : null)),
    isActiveAdmin: vi.fn(async (id: string) => id === "admin-1"),
    now: () => 1_000,
    log: vi.fn(),
    ...overrides,
  };
  return { gate: createGate(deps), deps };
}

describe("shared constants", () => {
  it("are the same in the gate and the settings module", () => {
    expect(gateModule.STATE_KEY).toBe(SYSTEM_MAINTENANCE_KEY);
    expect(gateModule.PILOT_KEY).toBe(SYSTEM_MAINTENANCE_PILOT);
    expect(gateModule.DEFAULT_MESSAGE).toBe(DEFAULT_MAINTENANCE_MESSAGE);
  });
});

describe("isEnforcing", () => {
  it("needs the switch on and the pilot not Off", () => {
    expect(isEnforcing(ON, PILOT_ON).enforcing).toBe(true);
    expect(isEnforcing(ON, { "system-maintenance": { mode: "SCOPED" } }).enforcing).toBe(true);
    expect(isEnforcing(ON, { "system-maintenance": { mode: "OFF" } }).enforcing).toBe(false);
    expect(isEnforcing(ON, null).enforcing).toBe(false);
    expect(isEnforcing({ enabled: false, message: "x" }, PILOT_ON).enforcing).toBe(false);
    expect(isEnforcing(undefined, PILOT_ON).enforcing).toBe(false);
  });

  it("reads unreadable values as off and a missing message as the default", () => {
    expect(isEnforcing("{not json", PILOT_ON)).toEqual({ enforcing: false, message: DEFAULT_MAINTENANCE_MESSAGE });
    expect(isEnforcing({ enabled: "yes" }, PILOT_ON).enforcing).toBe(false);
    expect(isEnforcing(JSON.stringify({ enabled: true }), JSON.stringify(PILOT_ON))).toEqual({ enforcing: true, message: DEFAULT_MAINTENANCE_MESSAGE });
  });
});

describe("maintenanceDecision", () => {
  const decide = (path: string, method = "GET", isAdmin = false) => maintenanceDecision({ path, method, enforcing: true, isAdmin });

  it("passes everything while off", () => {
    expect(maintenanceDecision({ path: "/api/cleaner/jobs", method: "POST", enforcing: false, isAdmin: false })).toBe("pass");
  });

  it("keeps sign-in, static files and the maintenance page open", () => {
    for (const path of ["/login", "/v2/login", "/api/auth/session", "/api/auth/callback/credentials", "/_next/static/chunks/a.js", "/system-maintenance", "/sw.js", "/images/logo.png", "/robots.txt", "/api/public/branding", "/api/public/system-status"]) {
      expect(decide(path, "GET")).toBe("pass");
    }
    expect(decide("/api/auth/callback/credentials", "POST")).toBe("pass");
  });

  it("answers APIs with a refusal and pages with the maintenance page", () => {
    expect(decide("/api/cleaner/jobs/abc/submit", "POST")).toBe("refuse");
    expect(decide("/api/admin/jobs", "GET")).toBe("refuse");
    expect(decide("/api/public/file.json", "GET")).toBe("refuse");
    expect(decide("/v2/cleaner", "GET")).toBe("page");
    expect(decide("/", "HEAD")).toBe("page");
    expect(decide("/v2/cleaner/jobs/abc", "POST")).toBe("refuse");
  });

  it("lets administrators through everywhere", () => {
    expect(decide("/api/admin/system-maintenance", "PUT", true)).toBe("pass");
    expect(decide("/v2/admin", "GET", true)).toBe("pass");
  });
});

describe("logicalPath and sessionTokenFor", () => {
  const ctx = "0123456789abcdef0123456789abcdef";

  it("strips a retained account prefix", () => {
    expect(logicalPath(`/_accounts/${ctx}/api/cleaner/jobs?x=1`)).toEqual({ context: ctx, path: "/api/cleaner/jobs" });
    expect(logicalPath(`/_accounts/${ctx}`)).toEqual({ context: ctx, path: "/" });
    expect(logicalPath("/v2/admin?tab=a")).toEqual({ context: null, path: "/v2/admin" });
  });

  it("reads the main session, chunked cookies, and the tab's retained account", () => {
    expect(sessionTokenFor("a=1; next-auth.session-token=tok", null)).toBe("tok");
    expect(sessionTokenFor("__Secure-next-auth.session-token=sec; next-auth.session-token=plain", null)).toBe("sec");
    expect(sessionTokenFor("next-auth.session-token.0=ab; next-auth.session-token.1=cd", null)).toBe("abcd");
    expect(sessionTokenFor(`next-auth.session-token=main; sneek.retained-jwt.${ctx}=kept`, ctx)).toBe("kept");
    expect(sessionTokenFor("next-auth.session-token=main", ctx)).toBeNull();
    expect(sessionTokenFor(undefined, null)).toBeNull();
  });
});

describe("createGate.handle", () => {
  it("answers a cleaner's API call with 503 MAINTENANCE, which phones keep and retry", async () => {
    const { gate } = gateWith();
    const res = fakeRes();
    const req = { url: "/api/cleaner/jobs/abc/submit", method: "POST", headers: { cookie: "next-auth.session-token=cleaner-token" } };
    expect(await gate.handle(req, res)).toBe("handled");
    expect(res.status).toBe(503);
    expect(res.headers).toMatchObject({ "Cache-Control": "no-store", "Retry-After": "120" });
    expect(JSON.parse(res.body)).toEqual({ error: ON.message, code: "MAINTENANCE", maintenance: true });
    // Uploads read 503 as "busy": kept on the phone and retried, never discarded.
    expect(classifyStatus(503, "MAINTENANCE")).toEqual({ kind: "busy", transient: true, retryable: true });
  });

  it("shows the maintenance page in place of a page, keeping the address", async () => {
    const { gate } = gateWith();
    const req = { url: "/v2/cleaner?x=1", method: "GET", headers: {} };
    expect(await gate.handle(req, fakeRes())).toBe("pass");
    expect(req.url).toBe("/system-maintenance");
  });

  it("lets an active administrator through, checked live, including in a retained account tab", async () => {
    const { gate, deps } = gateWith();
    const req = { url: "/api/admin/system-maintenance", method: "PUT", headers: { cookie: "next-auth.session-token=admin-token" } };
    expect(await gate.handle(req, fakeRes())).toBe("pass");
    expect(req.url).toBe("/api/admin/system-maintenance");
    expect(deps.isActiveAdmin).toHaveBeenCalledWith("admin-1");
    const ctx = "0123456789abcdef0123456789abcdef";
    const tab = { url: `/_accounts/${ctx}/api/cleaner/jobs`, method: "GET", headers: { cookie: `next-auth.session-token=admin-token; sneek.retained-jwt.${ctx}=cleaner-token` } };
    const res = fakeRes();
    expect(await gate.handle(tab, res)).toBe("handled");
    expect(res.status).toBe(503);
  });

  it("refuses when the token cannot be read or the admin check fails", async () => {
    const { gate } = gateWith({ userIdFromToken: async () => { throw new Error("bad token"); } });
    const res = fakeRes();
    expect(await gate.handle({ url: "/api/admin/jobs", method: "GET", headers: { cookie: "next-auth.session-token=admin-token" } }, res)).toBe("handled");
    expect(res.status).toBe(503);
  });

  it("does nothing while off, and passes when the state cannot be read", async () => {
    const off = gateWith({ readState: async () => ({ enforcing: false, message: "x" }) });
    expect(await off.gate.handle({ url: "/api/cleaner/jobs", method: "POST", headers: {} }, fakeRes())).toBe("pass");
    const broken = gateWith({ readState: async () => { throw new Error("db down"); } });
    expect(await broken.gate.handle({ url: "/api/cleaner/jobs", method: "POST", headers: {} }, fakeRes())).toBe("pass");
    expect(broken.deps.log).toHaveBeenCalledTimes(1);
  });

  it("caches the state for a few seconds", async () => {
    const { gate, deps } = gateWith();
    await gate.handle({ url: "/api/x", method: "GET", headers: {} }, fakeRes());
    await gate.handle({ url: "/api/y", method: "GET", headers: {} }, fakeRes());
    expect(deps.readState).toHaveBeenCalledTimes(1);
  });
});

describe("installMaintenanceGate on a real server", () => {
  let server: http.Server | null = null;
  const originalEmit = http.Server.prototype.emit;
  afterEach(async () => {
    http.Server.prototype.emit = originalEmit;
    if (server) await new Promise((resolve) => server!.close(resolve));
    server = null;
  });

  it("answers refused requests itself and hands the rest (rewritten) to the app", async () => {
    let enforcing = true;
    const gate = createGate({
      readState: async () => ({ enforcing, message: ON.message }),
      userIdFromToken: async () => null,
      isActiveAdmin: async () => false,
      now: () => Date.now() + (enforcing ? 0 : 10_000_000),
      log: () => undefined,
    });
    installMaintenanceGate(http, gate);
    installMaintenanceGate(http, gate); // a second install is ignored
    const seen: string[] = [];
    server = http.createServer((req, res) => {
      seen.push(String(req.url));
      res.end("app");
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const api = await fetch(`${base}/api/cleaner/jobs`, { method: "POST", body: "{}" });
    expect(api.status).toBe(503);
    expect(api.headers.get("retry-after")).toBe("120");
    expect((await api.json()).code).toBe("MAINTENANCE");

    const page = await fetch(`${base}/v2/cleaner`);
    expect(page.status).toBe(200);
    expect(await page.text()).toBe("app");
    expect(seen).toEqual(["/system-maintenance"]);

    const login = await fetch(`${base}/login`);
    expect(await login.text()).toBe("app");
    expect(seen).toEqual(["/system-maintenance", "/login"]);
  });
});

// @vitest-environment node
// Security review 2026-12-14: the service worker cached signed-in `/api/*`
// GET answers and kept them after sign-out.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  ACCOUNT_DATA_CACHES,
  CLEAR_ACCOUNT_CACHES_MESSAGE,
  clearAccountCaches,
  isAccountBoundaryRequest,
} from "@/lib/pwa/account-caches";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const apiCacheRules = require("../../lib/pwa/api-cache-rules.cjs") as Array<{ urlPattern: (input: { sameOrigin: boolean; url: URL }) => boolean; handler: string; method: string; options?: unknown }>;

const ORIGIN = "https://app.example.test";

function fakeCacheStorage(names: string[]) {
  const present = new Set(names);
  return {
    present,
    keys: vi.fn(async () => Array.from(present)),
    delete: vi.fn(async (name: string) => present.delete(name)),
  };
}

describe("API answers are never cached", () => {
  const matches = (href: string, sameOrigin = true) => apiCacheRules.some((rule) => rule.urlPattern({ sameOrigin, url: new URL(href) }));

  it("makes every same-origin /api GET network-only, with no cache", () => {
    expect(apiCacheRules).toHaveLength(1);
    expect(apiCacheRules[0]).toMatchObject({ handler: "NetworkOnly", method: "GET" });
    expect(apiCacheRules[0].options).toBeUndefined();
    expect(matches(`${ORIGIN}/api/cleaner/jobs/abc`)).toBe(true);
    expect(matches(`${ORIGIN}/api/me`)).toBe(true);
    expect(matches(`${ORIGIN}/api/reports/export.csv`)).toBe(true);
    expect(matches(`${ORIGIN}/v2/cleaner`)).toBe(false);
    expect(matches("https://other.example.test/api/x", false)).toBe(false);
  });

  it("is wired ahead of next-pwa's defaults and the old cleaner job cache is gone", () => {
    const config = readFileSync(join(process.cwd(), "next.config.mjs"), "utf8");
    expect(config).toContain('import apiCacheRules from "./lib/pwa/api-cache-rules.cjs"');
    expect(config).toContain("...apiCacheRules");
    expect(config).not.toContain('cacheName: "cleaner-jobs-cache"');
    const worker = readFileSync(join(process.cwd(), "worker/index.ts"), "utf8");
    expect(worker).toContain('import "./account-cache-cleanup"');
  });
});

describe("account caches", () => {
  it("recognises sign-out and sign-in requests on this site only", () => {
    expect(isAccountBoundaryRequest(new URL(`${ORIGIN}/api/auth/signout`), ORIGIN)).toBe(true);
    expect(isAccountBoundaryRequest(new URL(`${ORIGIN}/api/auth/local-signout?callbackUrl=x`), ORIGIN)).toBe(true);
    expect(isAccountBoundaryRequest(new URL(`${ORIGIN}/api/auth/callback/credentials`), ORIGIN)).toBe(true);
    expect(isAccountBoundaryRequest(new URL(`${ORIGIN}/api/auth/session`), ORIGIN)).toBe(false);
    expect(isAccountBoundaryRequest(new URL("https://evil.example.test/api/auth/signout"), ORIGIN)).toBe(false);
  });

  it("clears signed-in data caches and keeps app files, static assets and unrelated caches", async () => {
    const storage = fakeCacheStorage(["apis", "pages", "pages-rsc", "cross-origin", "workbox-precache-v2-https://app/", "static-js-assets", "next-static-js-assets", "unrelated-drafts"]);
    const deleted = await clearAccountCaches(storage);
    expect(deleted.sort()).toEqual(["apis", "cross-origin", "pages", "pages-rsc"]);
    expect(Array.from(storage.present).sort()).toEqual(["next-static-js-assets", "static-js-assets", "unrelated-drafts", "workbox-precache-v2-https://app/"]);
    expect(ACCOUNT_DATA_CACHES).not.toContain("static-js-assets");
  });
});

describe("service worker clean-up", () => {
  type Listener = (event: { request?: { url: string }; data?: unknown; waitUntil: (work: Promise<unknown>) => void; respondWith?: () => void }) => void;
  const listeners = new Map<string, Listener[]>();
  let storage: ReturnType<typeof fakeCacheStorage>;

  beforeAll(async () => {
    storage = fakeCacheStorage([]);
    vi.stubGlobal("self", {
      location: { origin: ORIGIN },
      addEventListener: (type: string, listener: Listener) => listeners.set(type, [...(listeners.get(type) ?? []), listener]),
    });
    vi.stubGlobal("caches", storage);
    await import("../../worker/account-cache-cleanup");
  });

  async function dispatch(type: string, init: { request?: { url: string }; data?: unknown }) {
    const pending: Promise<unknown>[] = [];
    const respondWith = vi.fn();
    for (const listener of listeners.get(type) ?? []) listener({ ...init, waitUntil: (work) => pending.push(work), respondWith });
    await Promise.all(pending);
    return { waited: pending.length, respondWith };
  }

  function reset(names: string[]) {
    storage.present.clear();
    for (const name of names) storage.present.add(name);
  }

  it("removes the retired API caches when it activates and leaves page caches", async () => {
    reset(["apis", "cleaner-jobs-cache", "pages", "static-js-assets"]);
    await dispatch("activate", {});
    expect(Array.from(storage.present).sort()).toEqual(["pages", "static-js-assets"]);
  });

  it("clears signed-in data when a sign-out passes through, without answering the request itself", async () => {
    reset(["pages", "pages-rsc", "start-url", "static-js-assets"]);
    const { waited, respondWith } = await dispatch("fetch", { request: { url: `${ORIGIN}/api/auth/signout` } });
    expect(waited).toBe(1);
    expect(respondWith).not.toHaveBeenCalled();
    expect(Array.from(storage.present)).toEqual(["static-js-assets"]);
  });

  it("ignores ordinary requests", async () => {
    reset(["pages"]);
    const { waited } = await dispatch("fetch", { request: { url: `${ORIGIN}/api/cleaner/jobs` } });
    expect(waited).toBe(0);
    expect(Array.from(storage.present)).toEqual(["pages"]);
  });

  it("clears on the page's request and ignores other messages", async () => {
    reset(["pages"]);
    expect((await dispatch("message", { data: { type: "something-else" } })).waited).toBe(0);
    expect(Array.from(storage.present)).toEqual(["pages"]);
    await dispatch("message", { data: { type: CLEAR_ACCOUNT_CACHES_MESSAGE } });
    expect(Array.from(storage.present)).toEqual([]);
  });
});

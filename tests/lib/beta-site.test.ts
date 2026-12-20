// @vitest-environment node
/**
 * Beta site (brief feature 2): the start-up guard keeps a beta site off the
 * production database and off any database not marked as a beta copy; the
 * refresh writes only an explicit beta target; migrations run beta first; and
 * on a beta site nothing leaves the system (email, SMS, push, worker, Xero,
 * payments), reported as not sent.
 */
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const beta = require("../../scripts/beta/beta-site.cjs");
const refresh = require("../../scripts/beta/refresh-beta.cjs");
const worker = require("../../scripts/embedded-worker.cjs");
const ROOT = resolve(__dirname, "../..");

const PROD = "db.prod.example:5432/sneek";
const BETA_URL = "postgresql://sneek:secret@db.beta.example:5432/sneek_beta?schema=public";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("database identity", () => {
  it("reads a URL or a host:port/database, without credentials or options", () => {
    expect(beta.databaseIdentity(BETA_URL)).toBe("db.beta.example:5432/sneek_beta");
    expect(beta.databaseIdentity("postgres://u:p@DB.Prod.Example/Sneek")).toBe("db.prod.example:5432/sneek");
    expect(beta.databaseIdentity("db.prod.example/sneek")).toBe(PROD);
    expect(beta.databaseIdentity("mysql://x/y")).toBeNull();
    expect(beta.databaseIdentity("")).toBeNull();
  });

  it("refuses when production's identity is unset, unreadable, or the same database", () => {
    expect(beta.identityRefusal({ DATABASE_URL: BETA_URL })).toMatch(/SNEEK_PRODUCTION_DATABASE_ID is not set/);
    expect(beta.identityRefusal({ DATABASE_URL: BETA_URL, SNEEK_PRODUCTION_DATABASE_ID: "nonsense" })).toMatch(/not readable/);
    expect(beta.identityRefusal({ DATABASE_URL: "postgresql://other:pw@db.prod.example:5432/sneek", SNEEK_PRODUCTION_DATABASE_ID: PROD })).toMatch(/points at the production database/);
    expect(beta.identityRefusal({ DATABASE_URL: BETA_URL, SNEEK_PRODUCTION_DATABASE_ID: PROD })).toBeNull();
  });
});

describe("start-up guard", () => {
  const env = { SNEEK_SITE_MODE: "beta", DATABASE_URL: BETA_URL, SNEEK_PRODUCTION_DATABASE_ID: PROD };

  it("does nothing on a site that is not beta", async () => {
    const readMark = vi.fn();
    expect(await beta.betaStartRefusal({ DATABASE_URL: "postgresql://x@db.prod.example/sneek" }, readMark)).toBeNull();
    expect(readMark).not.toHaveBeenCalled();
  });

  it("refuses the production database before reading it", async () => {
    const readMark = vi.fn();
    expect(await beta.betaStartRefusal({ ...env, DATABASE_URL: "postgresql://x:y@db.prod.example:5432/sneek" }, readMark)).toMatch(/production/);
    expect(readMark).not.toHaveBeenCalled();
  });

  it("starts only on a database marked as a beta copy", async () => {
    expect(await beta.betaStartRefusal(env, async () => null)).toMatch(/not marked as a beta copy/);
    expect(await beta.betaStartRefusal(env, async () => ({ mode: "live" }))).toMatch(/not marked/);
    expect(await beta.betaStartRefusal(env, async () => { throw new Error("connection refused"); })).toMatch(/could not be read \(connection refused\)/);
    expect(await beta.betaStartRefusal(env, async () => ({ mode: "beta", refreshedAt: "2026-12-20" }))).toBeNull();
    expect(await beta.betaStartRefusal(env, async () => '{"mode":"beta"}')).toBeNull();
  });

  it("stops `next start` on a beta site with no production identity", () => {
    const run = spawnSync(process.execPath, ["scripts/run-next.cjs", "start", "-p", "3999"], {
      cwd: ROOT,
      env: { PATH: process.env.PATH, SNEEK_SITE_MODE: "beta", DATABASE_URL: BETA_URL },
      encoding: "utf8",
      timeout: 30_000,
    });
    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(/REFUSING TO START THE BETA SITE/);
  });
});

describe("refresh", () => {
  it("needs --confirm, an explicit beta target, and never DATABASE_URL", () => {
    expect(refresh.parseArgs(["--confirm", "--backup-dir=backups/x", "--first-time"])).toEqual({ confirm: true, firstTime: true, backupDir: "backups/x" });
    const run = spawnSync(process.execPath, ["scripts/beta/refresh-beta.cjs", "--confirm"], {
      cwd: ROOT,
      env: { PATH: process.env.PATH, DATABASE_URL: "postgresql://x:y@db.prod.example:5432/sneek", SNEEK_PRODUCTION_DATABASE_ID: PROD },
      encoding: "utf8",
    });
    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(/BETA_DATABASE_URL is not set/);
    const intoProduction = spawnSync(process.execPath, ["scripts/beta/refresh-beta.cjs", "--confirm"], {
      cwd: ROOT,
      env: { PATH: process.env.PATH, BETA_DATABASE_URL: "postgresql://x:y@db.prod.example:5432/sneek", SNEEK_PRODUCTION_DATABASE_ID: PROD },
      encoding: "utf8",
    });
    expect(intoProduction.status).toBe(1);
    expect(intoProduction.stderr).toMatch(/BETA_DATABASE_URL points at the production database/);
  });

  it("overwrites only an empty database, a marked beta copy, or an unmarked one on --first-time", () => {
    expect(refresh.targetRefusal({ hasSettings: false, mark: null }, false)).toBeNull();
    expect(refresh.targetRefusal({ hasSettings: true, mark: { mode: "beta" } }, false)).toBeNull();
    expect(refresh.targetRefusal({ hasSettings: true, mark: null }, false)).toMatch(/not marked as a beta copy/);
    expect(refresh.targetRefusal({ hasSettings: true, mark: null }, true)).toBeNull();
  });

  it("picks the newest backup folder that has a database dump", () => {
    const root = mkdtempSync(join(tmpdir(), "beta-backups-"));
    for (const [name, dump] of [["2026-12-18T02-00-00", true], ["2026-12-19T02-00-00", true], ["2026-12-20T02-00-00", false]] as const) {
      mkdirSync(join(root, name));
      if (dump) writeFileSync(join(root, name, "database.dump"), "x");
    }
    expect(refresh.newestBackupDir(root)).toBe(join(root, "2026-12-19T02-00-00"));
    expect(refresh.newestBackupDir(join(root, "missing"))).toBeNull();
  });
});

describe("migrations run beta first", () => {
  function migrate(env: Record<string, string>) {
    return spawnSync("sh", ["scripts/migrate-once.sh"], { cwd: ROOT, env: { PATH: process.env.PATH ?? "", ...env }, encoding: "utf8", timeout: 30_000 });
  }

  it("refuses outside beta until the beta run is confirmed", () => {
    const run = migrate({ DATABASE_URL: "postgresql://x:y@127.0.0.1:1/none" });
    expect(run.status).toBe(1);
    expect(run.stdout).toMatch(/run this release's migrations on the beta site first/);
    expect(run.stdout).not.toMatch(/Running prisma migrate deploy/);
  });

  it("on a beta site, refuses a database it cannot confirm as a beta copy", () => {
    const run = migrate({ SNEEK_SITE_MODE: "beta", DATABASE_URL: BETA_URL });
    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(/SNEEK_PRODUCTION_DATABASE_ID is not set/);
    expect(run.stdout).not.toMatch(/Running prisma migrate deploy/);
  });
});

describe("nothing leaves a beta site", () => {
  it("runs no automation worker", () => {
    expect(worker.embeddedWorkerDecision({ SNEEK_SITE_MODE: "Beta", SNEEK_WORKERS_ENABLED: "true" })).toEqual({ run: false, reason: expect.stringMatching(/beta/) });
  });

  it("sends no email, and says not sent", async () => {
    vi.stubEnv("SNEEK_SITE_MODE", "beta");
    vi.stubEnv("RESEND_API_KEY", "re_test_key");
    const send = vi.fn();
    vi.doMock("resend", () => ({ Resend: vi.fn(() => ({ emails: { send } })) }));
    const { sendEmailDetailed } = await import("@/lib/notifications/email");
    const result = await sendEmailDetailed({ to: "owner@example.com", subject: "Hello", html: "<p>Hi</p>" } as never);
    expect(result).toMatchObject({ ok: false, acceptance: "NOT_ACCEPTED", skipped: true, retryable: false });
    expect(result.error).toMatch(/beta site/);
    expect(send).not.toHaveBeenCalled();
    vi.doUnmock("resend");
  });

  it("sends no SMS", async () => {
    vi.stubEnv("SNEEK_SITE_MODE", "beta");
    const { sendSmsDetailed } = await import("@/lib/notifications/sms");
    expect(await sendSmsDetailed("+61400000000", "Hello")).toMatchObject({ ok: false, status: "disabled", error: expect.stringMatching(/beta site/) });
  });

  it("sends no mobile push", async () => {
    vi.stubEnv("SNEEK_SITE_MODE", "beta");
    const { deliverMobilePushNotification } = await import("@/lib/notifications/mobile-push");
    const prisma = { user: { findUnique: vi.fn() } };
    expect(await deliverMobilePushNotification(prisma as never, { userId: "u-1" } as never, "jobs" as never)).toBe("SKIPPED");
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it("makes no Xero call and no payment", async () => {
    vi.stubEnv("SNEEK_SITE_MODE", "beta");
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const { exchangeXeroCode, disconnectXero } = await import("@/lib/xero/client");
    await expect(exchangeXeroCode("code", "https://beta.example/callback")).rejects.toMatchObject({ code: "BETA_SITE" });
    await expect(disconnectXero()).rejects.toMatchObject({ code: "BETA_SITE" });
    const { createPaymentAdapter } = await import("@/lib/payments/service");
    expect(() => createPaymentAdapter({ provider: "STRIPE", credentials: {} } as never)).toThrow(/beta site/);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("is off when the mode is anything but beta", async () => {
    const { isBetaSite } = await import("@/lib/site/beta");
    expect(isBetaSite({ SNEEK_SITE_MODE: " BETA " } as never)).toBe(true);
    expect(isBetaSite({ SNEEK_SITE_MODE: "production" } as never)).toBe(false);
    expect(isBetaSite({} as never)).toBe(false);
  });
});

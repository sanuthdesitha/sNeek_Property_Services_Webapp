// @vitest-environment node
/**
 * Security review batch 2 (2026-12-14): sign-in hardening, with an in-memory
 * stand-in for the shared database counters.
 *  - lockouts count every attempt before it is checked, per account and address;
 *  - an authenticator code and a two-step proof cookie each work once;
 *  - passwords: 10-character minimum, cost-12 hashes, old hashes re-hashed;
 *  - invitation links are signed, the database keeps only an id;
 *  - passkeys take the site from configuration, not request headers;
 *  - the client address is read from the trusted end of X-Forwarded-For.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";
import { authenticator } from "otplib";

const counters = vi.hoisted(() => new Map<string, number>());
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/security/shared-rate-limit", () => ({
  sharedRateLimit: async (key: string, opts: { limit: number; windowMs: number }, now = new Date()) => {
    const windowKey = `${key}|${Math.floor(now.getTime() / opts.windowMs)}`;
    const count = (counters.get(windowKey) ?? 0) + 1;
    counters.set(windowKey, count);
    return { ok: count <= opts.limit, count, retryAfterSec: count <= opts.limit ? 0 : 60 };
  },
  peekSharedRateLimit: async () => ({ ok: true, count: 0, retryAfterSec: 0 }),
  resetSharedRateLimit: async (keys: string[]) => {
    for (const stored of [...counters.keys()]) if (keys.some((key) => stored.startsWith(`${key}|`))) counters.delete(stored);
  },
}));

import { ACCOUNT_MAX_ATTEMPTS, LOGIN_MAX_ATTEMPTS, claimAttempt, clearFailedAttempts, loginKey } from "@/lib/auth/login-lockout";
import { claimTotpCode } from "@/lib/auth/totp-secrets";
import { claimTwoStepProof } from "@/lib/auth/two-step-proof";
import { totpMatchStep } from "@/lib/auth/twofactor";
import { PASSWORD_HASH_ROUNDS, PASSWORD_MIN_LENGTH, hashPassword, passwordNeedsRehash } from "@/lib/auth/password-policy";
import { generateInvitationToken, invitationLinkToken, storedInvitationToken } from "@/lib/auth/invitations";
import { getRelyingParty } from "@/lib/auth/webauthn";
import { clientIpFromHeaders } from "@/lib/security/rate-limit";
import { registerSchema } from "@/lib/validations/user";

beforeEach(() => {
  counters.clear();
  vi.stubEnv("NEXTAUTH_SECRET", "test-secret-0123456789-abcdefghij");
});
afterEach(() => vi.unstubAllEnvs());

describe("sign-in lockout", () => {
  it("refuses the attempt after the limit from one address, before any password is checked", async () => {
    const key = loginKey("Person@Example.invalid");
    for (let i = 0; i < LOGIN_MAX_ATTEMPTS; i += 1) expect((await claimAttempt(key, "203.0.113.5")).ok).toBe(true);
    const refused = await claimAttempt(key, "203.0.113.5");
    expect(refused.ok).toBe(false);
    // Another address still gets its own allowance.
    expect((await claimAttempt(key, "198.51.100.7")).ok).toBe(true);
  });

  it("limits one account across many addresses", async () => {
    const key = loginKey("target@example.invalid");
    for (let i = 0; i < ACCOUNT_MAX_ATTEMPTS; i += 1) await claimAttempt(key, `192.0.2.${i}`);
    expect((await claimAttempt(key, "192.0.2.250")).ok).toBe(false);
  });

  it("a right password clears both counters", async () => {
    const key = loginKey("me@example.invalid");
    for (let i = 0; i < LOGIN_MAX_ATTEMPTS; i += 1) await claimAttempt(key, "203.0.113.9");
    await clearFailedAttempts(key, "203.0.113.9");
    expect((await claimAttempt(key, "203.0.113.9")).ok).toBe(true);
  });
});

describe("one-time codes", () => {
  it("an authenticator code signs in once", async () => {
    const secret = authenticator.generateSecret();
    const code = authenticator.generate(secret);
    expect(totpMatchStep(code, secret)).not.toBeNull();
    expect(await claimTotpCode("u1", code, secret)).toBe(true);
    expect(await claimTotpCode("u1", code, secret)).toBe(false);
    // A wrong code never claims.
    expect(await claimTotpCode("u2", "000000" === code ? "111111" : "000000", secret)).toBe(false);
  });

  it("a two-step proof cookie signs in once", async () => {
    expect(await claimTwoStepProof("a@x.invalid.123.sig")).toBe(true);
    expect(await claimTwoStepProof("a@x.invalid.123.sig")).toBe(false);
    expect(await claimTwoStepProof("a@x.invalid.124.sig")).toBe(true);
  });
});

describe("passwords", () => {
  it("needs 10 characters when chosen", () => {
    expect(PASSWORD_MIN_LENGTH).toBe(10);
    const base = { name: "Pat Example", email: "pat@example.invalid", role: "CLEANER" };
    expect(registerSchema.safeParse({ ...base, password: "short-pw1" }).success).toBe(false);
    expect(registerSchema.safeParse({ ...base, password: "long-enough" }).success).toBe(true);
  });

  it("hashes at cost 12 and replaces older cost-10 hashes", async () => {
    const hash = await hashPassword("a-long-password");
    expect(bcrypt.getRounds(hash)).toBe(PASSWORD_HASH_ROUNDS);
    expect(passwordNeedsRehash(hash)).toBe(false);
    expect(passwordNeedsRehash(await bcrypt.hash("a-long-password", 10))).toBe(true);
    expect(passwordNeedsRehash("not-a-hash")).toBe(false);
  });
});

describe("invitation links", () => {
  it("the database value alone cannot be used as a link", () => {
    const issued = generateInvitationToken();
    expect(issued.storedToken.startsWith("inv1:")).toBe(true);
    expect(issued.linkToken).not.toContain(issued.storedToken);
    expect(storedInvitationToken(issued.linkToken)).toBe(issued.storedToken);
    expect(storedInvitationToken(issued.storedToken)).toBeNull();
    expect(storedInvitationToken(issued.storedToken.slice(5))).toBeNull();
  });

  it("refuses a changed signature and keeps older links working", () => {
    const issued = generateInvitationToken();
    const last = issued.linkToken.slice(-1);
    expect(storedInvitationToken(`${issued.linkToken.slice(0, -1)}${last === "A" ? "B" : "A"}`)).toBeNull();
    const legacy = "a".repeat(32);
    expect(storedInvitationToken(legacy)).toBe(legacy);
    expect(invitationLinkToken(legacy)).toBe(legacy);
  });

  it("the office can rebuild a pending link from the stored value", () => {
    const issued = generateInvitationToken();
    expect(invitationLinkToken(issued.storedToken)).toBe(issued.linkToken);
  });

  it("a changed server secret stops pending links", () => {
    const issued = generateInvitationToken();
    vi.stubEnv("NEXTAUTH_SECRET", "a-different-secret-0123456789-xyz");
    expect(storedInvitationToken(issued.linkToken)).toBeNull();
  });
});

describe("passkey site identity", () => {
  it("uses the configured site, ignoring a forged host header", () => {
    vi.stubEnv("APP_BASE_URL", "https://app.example.invalid");
    const party = getRelyingParty(new Headers({ host: "evil.invalid", "x-forwarded-proto": "https" }));
    expect(party.rpID).toBe("app.example.invalid");
    expect(party.allowedOrigins).toEqual(["https://app.example.invalid"]);
  });

  it("accepts a sub-domain of the configured site", () => {
    vi.stubEnv("APP_BASE_URL", "https://example.invalid");
    const party = getRelyingParty(new Headers({ host: "www.example.invalid", "x-forwarded-proto": "https" }));
    expect(party.rpID).toBe("example.invalid");
    expect(party.allowedOrigins).toEqual(["https://example.invalid", "https://www.example.invalid"]);
  });

  it("falls back to the request on a local address", () => {
    vi.stubEnv("APP_BASE_URL", "http://localhost:3000");
    vi.stubEnv("APP_URL", "");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
    vi.stubEnv("NEXTAUTH_URL", "");
    const party = getRelyingParty(new Headers({ host: "localhost:3021" }));
    expect(party.rpID).toBe("localhost");
    expect(party.allowedOrigins).toEqual(["http://localhost:3021"]);
  });
});

describe("client address", () => {
  const headers = (values: Record<string, string>) => (name: string) => values[name.toLowerCase()] ?? null;

  it("reads the address the trusted proxy added, not one the caller typed", () => {
    expect(clientIpFromHeaders(headers({ "x-forwarded-for": "6.6.6.6, 203.0.113.5" }))).toBe("203.0.113.5");
  });

  it("honours more trusted proxy hops", () => {
    vi.stubEnv("TRUSTED_PROXY_HOPS", "2");
    expect(clientIpFromHeaders(headers({ "x-forwarded-for": "6.6.6.6, 203.0.113.5, 10.0.0.2" }))).toBe("203.0.113.5");
  });

  it("falls back to x-real-ip and then unknown", () => {
    expect(clientIpFromHeaders(headers({ "x-real-ip": "198.51.100.1" }))).toBe("198.51.100.1");
    expect(clientIpFromHeaders(headers({}))).toBe("unknown");
  });
});

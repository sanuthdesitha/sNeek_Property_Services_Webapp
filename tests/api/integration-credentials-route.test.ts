import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ stored: null as Record<string, unknown> | null, audits: [] as unknown[] }));

vi.mock("@/lib/auth/session", () => ({ requireRole: vi.fn(async () => ({ user: { id: "admin-1", role: "ADMIN" } })) }));
vi.mock("bcryptjs", () => ({ default: { compare: vi.fn(async (password: string) => password === "right-password") } }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/db", () => ({
  db: {
    appSetting: {
      findUnique: vi.fn(async () => (state.stored ? { key: "integrationCredentials", value: state.stored } : null)),
      upsert: vi.fn(async ({ update }: { update: { value: Record<string, unknown> } }) => {
        state.stored = update.value;
        return null;
      }),
    },
    user: { findUnique: vi.fn(async () => ({ passwordHash: "hash" })) },
    auditLog: { create: vi.fn(async ({ data }: { data: unknown }) => { state.audits.push(data); return null; }) },
  },
}));

import { GET, PATCH } from "@/app/api/admin/integrations/credentials/route";
import { openIntegrationSecret, sealIntegrationSecret } from "@/lib/integrations/credentials-store";

const ORIGINAL_KEY = process.env.ENCRYPTION_KEY;

function patch(body: Record<string, unknown>) {
  return PATCH(new Request("http://localhost/api/admin/integrations/credentials", { method: "PATCH", body: JSON.stringify(body) }) as never);
}

beforeEach(() => {
  process.env.ENCRYPTION_KEY = "route-test-key";
  state.stored = null;
  state.audits = [];
});

afterEach(() => {
  if (ORIGINAL_KEY === undefined) delete process.env.ENCRYPTION_KEY;
  else process.env.ENCRYPTION_KEY = ORIGINAL_KEY;
});

describe("integration credentials route", () => {
  it("GET reports secrets as set / not set and never returns any part of them", async () => {
    state.stored = { stripeSecretKey: sealIntegrationSecret("sk_live_supersecret_1234"), googleMapsApiKey: "AIzaLegacyPlaintextKey", xeroClientId: "client-id-123456" };
    const response = await GET();
    const body = await response.json();
    const text = JSON.stringify(body);
    expect(text).not.toContain("supersecret");
    expect(text).not.toContain("1234");
    expect(text).not.toContain("AIza");
    expect(text).not.toContain("enc:v");
    expect(body.secrets.stripeSecretKey).toBe(true);
    expect(body.secrets.googleMapsApiKey).toBe(true);
    expect(body.secrets.twilioAuthToken).toBe(false);
    expect(body.masked.stripeSecretKey).toBe("");
    expect(body.encryptionAvailable).toBe(true);
  });

  it("PATCH stores a new secret encrypted after the password check", async () => {
    const response = await patch({ stripeSecretKey: "sk_new_value", _password: "right-password" });
    expect(response.status).toBe(200);
    expect(String(state.stored?.stripeSecretKey).startsWith("enc:v2:")).toBe(true);
    expect(openIntegrationSecret("stripeSecretKey", state.stored?.stripeSecretKey)).toBe("sk_new_value");
    expect(JSON.stringify(state.audits)).not.toContain("sk_new_value");
  });

  it("PATCH with an empty secret keeps the stored one and needs no password", async () => {
    const sealed = sealIntegrationSecret("sk_keep");
    state.stored = { stripeSecretKey: sealed };
    const response = await patch({ stripeSecretKey: "", emailFrom: "noreply@example.com" });
    expect(response.status).toBe(200);
    expect(state.stored?.stripeSecretKey).toBe(sealed);
    expect(state.stored?.emailFrom).toBe("noreply@example.com");
  });

  it("PATCH clears a secret only when asked, and only with the password", async () => {
    state.stored = { stripeSecretKey: sealIntegrationSecret("sk_clear") };
    const refused = await patch({ _clear: ["stripeSecretKey"], _password: "wrong" });
    expect(refused.status).toBe(403);
    expect(openIntegrationSecret("stripeSecretKey", state.stored?.stripeSecretKey)).toBe("sk_clear");

    const cleared = await patch({ _clear: ["stripeSecretKey"], _password: "right-password" });
    expect(cleared.status).toBe(200);
    expect(state.stored?.stripeSecretKey).toBe("");
  });

  it("PATCH encrypts legacy plaintext secrets on any save", async () => {
    state.stored = { twilioAuthToken: "legacy-token" };
    await patch({ emailFrom: "a@example.com" });
    expect(String(state.stored?.twilioAuthToken).startsWith("enc:v2:")).toBe(true);
    expect(openIntegrationSecret("twilioAuthToken", state.stored?.twilioAuthToken)).toBe("legacy-token");
  });
});

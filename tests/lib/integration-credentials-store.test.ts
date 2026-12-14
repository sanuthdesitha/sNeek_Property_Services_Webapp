import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: { appSetting: { findUnique: vi.fn() } } }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

import { db } from "@/lib/db";
import {
  applyIntegrationCredentialPatch,
  openIntegrationSecret,
  readIntegrationCredentials,
  sealIntegrationSecret,
} from "@/lib/integrations/credentials-store";

/**
 * Security review 2026-12-14: integration secrets were stored unencrypted in
 * AppSetting `integrationCredentials`. They are now sealed with enc:v2, read
 * back only on the server, legacy plaintext still reads and is sealed on the
 * next save, and an empty field never wipes a stored secret.
 */

const ORIGINAL_KEY = process.env.ENCRYPTION_KEY;
const KEYS = ["stripeSecretKey", "stripeWebhookSecret", "xeroClientId", "paypalSandbox"];

afterEach(() => {
  if (ORIGINAL_KEY === undefined) delete process.env.ENCRYPTION_KEY;
  else process.env.ENCRYPTION_KEY = ORIGINAL_KEY;
  vi.mocked(db.appSetting.findUnique).mockReset();
});

describe("sealing integration secrets", () => {
  it("stores enc:v2 and reads the value back with the key", () => {
    process.env.ENCRYPTION_KEY = "test-key-not-real";
    const sealed = sealIntegrationSecret("sk_live_abc123");
    expect(sealed.startsWith("enc:v2:")).toBe(true);
    expect(sealed).not.toContain("sk_live_abc123");
    expect(openIntegrationSecret("stripeSecretKey", sealed)).toBe("sk_live_abc123");
  });

  it("reads legacy plaintext as is", () => {
    process.env.ENCRYPTION_KEY = "test-key-not-real";
    expect(openIntegrationSecret("stripeSecretKey", "sk_legacy")).toBe("sk_legacy");
  });

  it("keeps the old plaintext behaviour without a key, like authenticator secrets", () => {
    delete process.env.ENCRYPTION_KEY;
    expect(sealIntegrationSecret("sk_live_abc123")).toBe("sk_live_abc123");
  });

  it("treats a ciphertext it cannot open as not set (never the ciphertext)", () => {
    process.env.ENCRYPTION_KEY = "test-key-not-real";
    const sealed = sealIntegrationSecret("sk_live_abc123");
    process.env.ENCRYPTION_KEY = "a-different-key";
    expect(openIntegrationSecret("stripeSecretKey", sealed)).toBe("");
    delete process.env.ENCRYPTION_KEY;
    expect(openIntegrationSecret("stripeSecretKey", sealed)).toBe("");
  });

  it("readIntegrationCredentials decrypts secrets and leaves other fields", async () => {
    process.env.ENCRYPTION_KEY = "test-key-not-real";
    vi.mocked(db.appSetting.findUnique).mockResolvedValue({
      key: "integrationCredentials",
      value: { xeroClientId: "client-1", xeroClientSecret: sealIntegrationSecret("xero-secret"), googleMapsApiKey: "AIza-legacy", paypalSandbox: true },
    } as never);
    await expect(readIntegrationCredentials()).resolves.toEqual({
      xeroClientId: "client-1",
      xeroClientSecret: "xero-secret",
      googleMapsApiKey: "AIza-legacy",
      paypalSandbox: true,
    });
  });
});

describe("applyIntegrationCredentialPatch", () => {
  it("encrypts a new secret and reports it as changed", () => {
    process.env.ENCRYPTION_KEY = "test-key-not-real";
    const { next, changedSecrets } = applyIntegrationCredentialPatch({}, { stripeSecretKey: "sk_new" }, KEYS);
    expect(changedSecrets).toEqual(["stripeSecretKey"]);
    expect(String(next.stripeSecretKey).startsWith("enc:v2:")).toBe(true);
    expect(openIntegrationSecret("stripeSecretKey", next.stripeSecretKey)).toBe("sk_new");
  });

  it("an empty or masked secret keeps the stored value", () => {
    process.env.ENCRYPTION_KEY = "test-key-not-real";
    const stored = { stripeSecretKey: sealIntegrationSecret("sk_kept") };
    for (const value of ["", "   ", "••••"]) {
      const { next, changedSecrets } = applyIntegrationCredentialPatch(stored, { stripeSecretKey: value }, KEYS);
      expect(changedSecrets).toEqual([]);
      expect(next.stripeSecretKey).toBe(stored.stripeSecretKey);
    }
  });

  it("removes a secret only when it is named in clear", () => {
    process.env.ENCRYPTION_KEY = "test-key-not-real";
    const stored = { stripeSecretKey: sealIntegrationSecret("sk_gone") };
    const { next, changedSecrets } = applyIntegrationCredentialPatch(stored, {}, KEYS, ["stripeSecretKey", "notAKnownKey"]);
    expect(changedSecrets).toEqual(["stripeSecretKey"]);
    expect(next.stripeSecretKey).toBe("");
    expect(next).not.toHaveProperty("notAKnownKey");
  });

  it("re-sending the same secret is not a change", () => {
    process.env.ENCRYPTION_KEY = "test-key-not-real";
    const stored = { stripeSecretKey: sealIntegrationSecret("sk_same") };
    expect(applyIntegrationCredentialPatch(stored, { stripeSecretKey: "sk_same" }, KEYS).changedSecrets).toEqual([]);
  });

  it("encrypts legacy plaintext secrets on the next save, without counting it as a change", () => {
    process.env.ENCRYPTION_KEY = "test-key-not-real";
    const { next, changedSecrets } = applyIntegrationCredentialPatch(
      { stripeWebhookSecret: "whsec_legacy", minutClientSecret: "minut-legacy" },
      { xeroClientId: "client-2" },
      KEYS,
    );
    expect(changedSecrets).toEqual([]);
    expect(String(next.stripeWebhookSecret).startsWith("enc:v2:")).toBe(true);
    expect(String(next.minutClientSecret).startsWith("enc:v2:")).toBe(true);
    expect(openIntegrationSecret("minutClientSecret", next.minutClientSecret)).toBe("minut-legacy");
    expect(next.xeroClientId).toBe("client-2");
  });

  it("saves non-secret text and switches as before", () => {
    const { next, changedFields } = applyIntegrationCredentialPatch({ paypalSandbox: false }, { paypalSandbox: true, xeroClientId: "abc" }, KEYS);
    expect(next.paypalSandbox).toBe(true);
    expect(next.xeroClientId).toBe("abc");
    expect(changedFields.sort()).toEqual(["paypalSandbox", "xeroClientId"]);
  });
});

import { db } from "@/lib/db";
import { logger } from "@/lib/logger";
import { decryptSecret, encryptSecret, isEncrypted } from "@/lib/security/encryption";

/**
 * Integration credentials kept in AppSetting `integrationCredentials`
 * (security review 2026-12-14).
 *
 * Secret fields are stored encrypted (`enc:v2:`, lib/security/encryption) and
 * decrypted only on the server where a provider client is built. The settings
 * API reports a secret as set or not set and never returns its value.
 *
 * Without ENCRYPTION_KEY a secret is stored as before (plaintext), like the
 * authenticator secrets in lib/auth/totp-secrets.ts, with a warning logged and
 * `encryptionAvailable: false` shown in Settings. Plaintext values written
 * before this change still read, and are encrypted on the next save.
 */

export const INTEGRATION_CREDENTIALS_KEY = "integrationCredentials";

/** Fields that hold secrets. Changing or clearing one needs the account password. */
export const INTEGRATION_SECRET_KEYS: ReadonlySet<string> = new Set([
  "resendApiKey",
  "twilioAuthToken",
  "cellcastAppKey",
  "awsSecretAccessKey",
  "stripeSecretKey",
  "stripeWebhookSecret",
  "squareAccessToken",
  "paypalClientSecret",
  "xeroClientSecret",
  "minutClientSecret",
  "googleMapsApiKey",
  "bootstrapAdminPassword",
  "vapidPrivateKey",
]);

export type StoredIntegrationCredentials = Record<string, unknown>;

/** Credentials with every secret decrypted. Server only; never send to a browser. */
export type OpenIntegrationCredentials = Record<string, string | boolean>;

export function isIntegrationSecretKey(key: string): boolean {
  return INTEGRATION_SECRET_KEYS.has(key);
}

export function integrationEncryptionAvailable(): boolean {
  return Boolean(process.env.ENCRYPTION_KEY?.trim());
}

let plaintextWarned = false;

/** Encrypt a secret for storage. Empty stays empty. Without a key the value is kept as is (logged). */
export function sealIntegrationSecret(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (isEncrypted(trimmed)) return trimmed;
  if (!integrationEncryptionAvailable()) {
    if (!plaintextWarned) {
      plaintextWarned = true;
      logger.warn("ENCRYPTION_KEY is not set: integration secrets are stored without encryption until it is.");
    }
    return trimmed;
  }
  return encryptSecret(trimmed) ?? "";
}

/**
 * The usable secret. Legacy plaintext passes through. A ciphertext that cannot
 * be decrypted (no key, wrong key, changed value) reads as "" and is logged by
 * field name only, so callers fall back to their environment value or report
 * the provider as not configured.
 */
export function openIntegrationSecret(field: string, stored: unknown): string {
  if (typeof stored !== "string" || !stored) return "";
  if (!isEncrypted(stored)) return stored;
  const opened = integrationEncryptionAvailable() ? decryptSecret(stored) : null;
  if (!opened || isEncrypted(opened)) {
    logger.warn({ field }, "A stored integration secret could not be decrypted; it is treated as not set.");
    return "";
  }
  return opened;
}

/** Decrypt every secret field of a stored credentials object. */
export function openIntegrationCredentials(stored: StoredIntegrationCredentials | null | undefined): OpenIntegrationCredentials {
  const out: OpenIntegrationCredentials = {};
  for (const [key, value] of Object.entries(stored ?? {})) {
    if (isIntegrationSecretKey(key)) out[key] = openIntegrationSecret(key, value);
    else if (typeof value === "string" || typeof value === "boolean") out[key] = value;
  }
  return out;
}

/** Read the integration credentials with secrets decrypted (server only). */
export async function readIntegrationCredentials(): Promise<OpenIntegrationCredentials> {
  const row = await db.appSetting.findUnique({ where: { key: INTEGRATION_CREDENTIALS_KEY } });
  return openIntegrationCredentials((row?.value as StoredIntegrationCredentials | null) ?? null);
}

/** The text fields only (secrets decrypted), for callers that build provider clients. */
export async function readIntegrationStrings(): Promise<Record<string, string>> {
  const creds = await readIntegrationCredentials();
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(creds)) {
    if (typeof value === "string") out[key] = value;
  }
  return out;
}

/** Whether a secret is stored (encrypted or legacy plaintext). Never reveals the value. */
export function integrationSecretIsSet(stored: unknown): boolean {
  return typeof stored === "string" && stored.trim().length > 0;
}

/** Seal any legacy plaintext secrets so the next save leaves nothing in the clear (when a key exists). */
export function sealStoredIntegrationSecrets(stored: StoredIntegrationCredentials): StoredIntegrationCredentials {
  const out: StoredIntegrationCredentials = { ...stored };
  for (const key of Array.from(INTEGRATION_SECRET_KEYS)) {
    const value = out[key];
    if (typeof value === "string" && value && !isEncrypted(value)) out[key] = sealIntegrationSecret(value);
  }
  return out;
}

export type IntegrationCredentialPatch = {
  /** The stored object after the change (secrets sealed). */
  next: StoredIntegrationCredentials;
  /** Secret fields whose stored value changes (new value or cleared). */
  changedSecrets: string[];
  /** Non-secret fields whose value changes. */
  changedFields: string[];
};

/**
 * Apply an edit from the settings screen.
 *
 * - A secret sent as "" (or as the old masked "•" text) keeps the stored value.
 *   Only a key named in `clear` removes it.
 * - A non-secret value replaces the stored one; a masked value keeps it.
 * - `allowedKeys` limits the edit to the known fields.
 */
export function applyIntegrationCredentialPatch(
  stored: StoredIntegrationCredentials,
  body: Record<string, unknown>,
  allowedKeys: readonly string[],
  clear: readonly string[] = [],
): IntegrationCredentialPatch {
  const next: StoredIntegrationCredentials = { ...stored };
  const changedSecrets: string[] = [];
  const changedFields: string[] = [];
  const clearSet = new Set(clear.filter((key) => allowedKeys.includes(key) && isIntegrationSecretKey(key)));

  for (const key of allowedKeys) {
    if (clearSet.has(key)) {
      if (integrationSecretIsSet(stored[key])) changedSecrets.push(key);
      next[key] = "";
      continue;
    }
    if (!(key in body)) continue;
    const value = body[key];
    if (isIntegrationSecretKey(key)) {
      if (typeof value !== "string") continue;
      const trimmed = value.trim();
      if (!trimmed || trimmed.includes("•")) continue;
      if (openIntegrationSecret(key, stored[key]) === trimmed) continue;
      next[key] = sealIntegrationSecret(trimmed);
      changedSecrets.push(key);
      continue;
    }
    if (typeof value === "boolean") {
      if (stored[key] !== value) changedFields.push(key);
      next[key] = value;
    } else if (typeof value === "string" && !value.includes("•")) {
      if (stored[key] !== value) changedFields.push(key);
      next[key] = value;
    }
  }

  return { next: sealStoredIntegrationSecrets(next), changedSecrets, changedFields };
}

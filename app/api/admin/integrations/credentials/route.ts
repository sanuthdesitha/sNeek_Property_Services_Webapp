import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { Role } from "@prisma/client";
import { requireRole } from "@/lib/auth/session";
import { db } from "@/lib/db";
import {
  INTEGRATION_CREDENTIALS_KEY as CREDENTIAL_KEY,
  applyIntegrationCredentialPatch,
  integrationEncryptionAvailable,
  integrationSecretIsSet,
  isIntegrationSecretKey,
  type StoredIntegrationCredentials,
} from "@/lib/integrations/credentials-store";

/**
 * Secret fields (lib/integrations/credentials-store.ts) are stored encrypted,
 * reported only as set / not set, and changing or clearing one requires the
 * admin to re-enter their account password. They are redacted from audit logs.
 * The truly system-critical values (DATABASE_URL, auth secret) are NOT editable
 * here at all; they live in the environment and are shown read-only.
 */
function redactSensitive(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = isIntegrationSecretKey(k) ? (v ? "•••set•••" : "") : v;
  }
  return out;
}

const DEFAULTS = {
  // Email
  resendApiKey: "",
  emailFrom: "",

  // SMS – Twilio
  twilioAccountSid: "",
  twilioAuthToken: "",
  twilioPhoneNumber: "",

  // SMS – Cellcast
  cellcastAppKey: "",
  cellcastFrom: "",

  // Storage – S3 / R2
  s3BucketName: "",
  s3Region: "",
  s3Endpoint: "",
  awsAccessKeyId: "",
  awsSecretAccessKey: "",
  s3PublicBaseUrl: "",

  // Payments – Stripe
  stripeSecretKey: "",
  stripeWebhookSecret: "",

  // Payments – Square
  squareAccessToken: "",
  squareLocationId: "",

  // Payments – PayPal
  paypalClientId: "",
  paypalClientSecret: "",
  paypalSandbox: false,

  // Xero
  xeroClientId: "",
  xeroClientSecret: "",

  // Minut noise sensors (2026-11-20; set from Settings › Ring and Minut devices)
  minutClientId: "",
  minutClientSecret: "",

  // Maps
  googleMapsApiKey: "",

  // Web Push (VAPID)
  vapidPublicKey: "",
  vapidPrivateKey: "",
  vapidSubject: "",

  // Bootstrap admin
  bootstrapAdminEmail: "",
  bootstrapAdminPassword: "",
  bootstrapAdminName: "",
};

export async function GET() {
  try {
    await requireRole([Role.ADMIN]);
    const row = await db.appSetting.findUnique({ where: { key: CREDENTIAL_KEY } });
    const creds: StoredIntegrationCredentials = { ...DEFAULTS, ...((row?.value as StoredIntegrationCredentials | null) ?? {}) };

    // Non-secret values are masked (first 4 + last 4). Secrets are never
    // returned in any form: `secrets` says only whether each one is set.
    const masked: Record<string, string | boolean> = {};
    const secrets: Record<string, boolean> = {};
    for (const key of Object.keys(DEFAULTS)) {
      const value = creds[key];
      if (isIntegrationSecretKey(key)) {
        secrets[key] = integrationSecretIsSet(value);
        masked[key] = "";
      } else if (typeof value === "boolean") {
        masked[key] = value;
      } else if (typeof value === "string" && value.length > 8) {
        masked[key] = `${value.slice(0, 4)}${"•".repeat(Math.min(value.length - 8, 20))}${value.slice(-4)}`;
      } else if (typeof value === "string") {
        masked[key] = value ? "••••" : "";
      }
    }

    return NextResponse.json({
      masked,
      secrets,
      encryptionAvailable: integrationEncryptionAvailable(),
      locked: {
        databaseUrl: !!process.env.DATABASE_URL,
        nextAuthSecret: !!(process.env.NEXTAUTH_SECRET || process.env.AUTH_SECRET),
      },
    });
  } catch (err: any) {
    const status = err.message === "UNAUTHORIZED" ? 401 : err.message === "FORBIDDEN" ? 403 : 400;
    return NextResponse.json({ error: err.message }, { status });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const session = await requireRole([Role.ADMIN]);
    const body = await req.json();

    const existing = await db.appSetting.findUnique({ where: { key: CREDENTIAL_KEY } });
    const current: StoredIntegrationCredentials = { ...DEFAULTS, ...((existing?.value as StoredIntegrationCredentials | null) ?? {}) };
    const clear = Array.isArray(body?._clear) ? body._clear.filter((key: unknown): key is string => typeof key === "string") : [];

    // Secrets: a new value is encrypted; "" keeps the stored one; `_clear`
    // removes it. Legacy plaintext secrets are encrypted on this save.
    const { next: merged, changedSecrets } = applyIntegrationCredentialPatch(current, body ?? {}, Object.keys(DEFAULTS), clear);

    // Password gate: any actual change to a sensitive credential (including
    // clearing/deleting one) requires the admin to re-enter their account
    // password. This is what stops someone walking up to an unlocked session and
    // wiping the Stripe key, Xero secret, etc.
    const sensitiveChanged = changedSecrets.length > 0;
    if (sensitiveChanged) {
      const password = typeof body._password === "string" ? body._password : "";
      const user = await db.user.findUnique({
        where: { id: session.user.id },
        select: { passwordHash: true },
      });
      if (!user?.passwordHash) {
        return NextResponse.json(
          { error: "Set an account password before editing sensitive credentials.", needsPassword: true },
          { status: 403 },
        );
      }
      const ok = !!password && (await bcrypt.compare(password, user.passwordHash));
      if (!ok) {
        return NextResponse.json(
          { error: "Incorrect password — sensitive credentials were not changed.", needsPassword: true },
          { status: 403 },
        );
      }
    }

    await db.appSetting.upsert({
      where: { key: CREDENTIAL_KEY },
      create: { key: CREDENTIAL_KEY, value: merged as any },
      update: { value: merged as any },
    });

    await db.auditLog.create({
      data: {
        userId: session.user.id,
        action: "INTEGRATION_CREDENTIALS_UPDATE",
        entity: "AppSetting",
        entityId: CREDENTIAL_KEY,
        before: redactSensitive(current) as any,
        after: redactSensitive(merged) as any,
        ipAddress: req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || null,
      },
    });

    return NextResponse.json({ ok: true });
  } catch (err: any) {
    const status = err.message === "UNAUTHORIZED" ? 401 : err.message === "FORBIDDEN" ? 403 : 400;
    return NextResponse.json({ error: err.message }, { status });
  }
}

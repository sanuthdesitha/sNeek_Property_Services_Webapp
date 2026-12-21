import twilio from "twilio";
import { logger } from "@/lib/logger";
import { db } from "@/lib/db";
import { getAppSettings, type SmsProvider } from "@/lib/settings";
import {
  audienceForRole,
  isChannelAllowed,
  type NotificationAudience,
} from "@/lib/notifications/audience-controls";
import { guardOutbound, recordOutboundOutcome, type SafeguardMeta } from "@/lib/notifications/safeguards/gate";
import { notSentText, type SuppressionReason } from "@/lib/notifications/safeguards/config";
import { checkPersonalSend } from "@/lib/notifications/personal/enforce";
import { BETA_NOT_SENT, isBetaSite } from "@/lib/site/beta";

/** "suppressed": not sent by the sending safeguards (never a delivery). */
export type SmsSendStatus = "sent" | "disabled" | "not_configured" | "failed" | "suppressed";

export interface SmsSendResult {
  ok: boolean;
  status: SmsSendStatus;
  provider: SmsProvider;
  error?: string;
  suppressed?: { reason: SuppressionReason; held: boolean };
  /**
   * Not sent because the recipient switched these notifications off (never a
   * delivery). The status is then "disabled", so every caller already treats
   * it as not sent; this carries the reason.
   */
  personalSkip?: { text: string };
}

// Hard cap on outbound SMS length. GSM-7 concatenated messages carry ~153 chars
// per segment; 459 keeps any single notification to at most ~3 segments so a
// caller passing an unbounded free-text body can't rack up huge per-message
// billing or get rejected by the provider for over-length payloads.
const MAX_SMS_BODY_CHARS = 459;

function clampSmsBody(body: string): string {
  const text = String(body ?? "");
  if (text.length <= MAX_SMS_BODY_CHARS) return text;
  return `${text.slice(0, MAX_SMS_BODY_CHARS - 1).trimEnd()}…`;
}

function normalizeSmsDestination(to: string) {
  const compact = String(to ?? "").replace(/[\s()-]/g, "").trim();
  if (!compact) return null;
  if (compact.startsWith("+")) {
    return /^\+\d{8,15}$/.test(compact) ? compact : null;
  }
  if (/^04\d{8}$/.test(compact)) {
    return `+61${compact.slice(1)}`;
  }
  if (/^61\d{9}$/.test(compact)) {
    return `+${compact}`;
  }
  if (/^\d{8,15}$/.test(compact)) {
    return `+${compact}`;
  }
  return null;
}

function getConfiguredSmsProvider(provider: SmsProvider) {
  if (provider === "twilio") {
    return Boolean(
      process.env.TWILIO_ACCOUNT_SID?.trim() &&
        process.env.TWILIO_AUTH_TOKEN?.trim() &&
        process.env.TWILIO_PHONE_NUMBER?.trim()
    );
  }
  if (provider === "cellcast") {
    return Boolean(process.env.CELLCAST_APPKEY?.trim());
  }
  return true;
}

async function sendViaTwilio(to: string, body: string): Promise<SmsSendResult> {
  if (!getConfiguredSmsProvider("twilio")) {
    return { ok: false, status: "not_configured", provider: "twilio", error: "Twilio is not configured." };
  }
  const normalizedTo = normalizeSmsDestination(to);
  if (!normalizedTo) {
    return { ok: false, status: "failed", provider: "twilio", error: "Invalid SMS recipient number." };
  }

  try {
    const client = twilio(
      process.env.TWILIO_ACCOUNT_SID?.trim(),
      process.env.TWILIO_AUTH_TOKEN?.trim()
    );
    await client.messages.create({
      from: process.env.TWILIO_PHONE_NUMBER!.trim(),
      to: normalizedTo,
      body,
    });
    return { ok: true, status: "sent", provider: "twilio" };
  } catch (err) {
    logger.error({ err, to: normalizedTo }, "Failed to send SMS via Twilio");
    return { ok: false, status: "failed", provider: "twilio", error: "Twilio failed to send SMS." };
  }
}

async function sendViaCellcast(to: string, body: string): Promise<SmsSendResult> {
  const appKey = process.env.CELLCAST_APPKEY?.trim();
  if (!appKey) {
    return { ok: false, status: "not_configured", provider: "cellcast", error: "Cellcast is not configured." };
  }

  const endpoint = process.env.CELLCAST_API_URL?.trim() || "https://cellcast.com.au/api/v3/send-sms";
  const normalizedTo = normalizeSmsDestination(to);
  if (!normalizedTo) {
    return { ok: false, status: "failed", provider: "cellcast", error: "Invalid SMS recipient number." };
  }

  try {
    const configuredFrom = process.env.CELLCAST_FROM?.trim();
    const payload: Record<string, unknown> = {
      sms_text: body,
      numbers: [normalizedTo],
    };

    // Cellcast sender IDs are heavily constrained. If no explicit sender is configured,
    // omit `from` and let Cellcast use the account's regular ID.
    if (configuredFrom) {
      const isNumericSender = /^\d{1,16}$/.test(configuredFrom);
      const isAlphaNumericSender = /^[A-Za-z0-9 -]{1,11}$/.test(configuredFrom);
      if (isNumericSender || isAlphaNumericSender) {
        payload.from = configuredFrom;
      } else {
        logger.warn(
          { from: configuredFrom },
          "Ignoring CELLCAST_FROM because it does not match Cellcast sender ID rules"
        );
      }
    }

    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        APPKEY: appKey,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      cache: "no-store",
    });

    const text = await response.text();
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      parsed = null;
    }

    if (!response.ok) {
      const error =
        typeof parsed?.msg === "string"
          ? parsed.msg
          : typeof parsed?.error === "string"
            ? parsed.error
            : `Cellcast HTTP ${response.status}`;
      logger.error({ to: normalizedTo, status: response.status, error }, "Failed to send SMS via Cellcast");
      return { ok: false, status: "failed", provider: "cellcast", error };
    }

    const meta = parsed?.meta && typeof parsed.meta === "object" ? (parsed.meta as Record<string, unknown>) : null;
    const data = parsed?.data && typeof parsed.data === "object" ? (parsed.data as Record<string, unknown>) : null;
    const messages = Array.isArray(data?.messages) ? data.messages : [];
    const isSuccess =
      meta?.status === "SUCCESS" ||
      meta?.code === 200 ||
      parsed?.success === true ||
      messages.length > 0;

    if (!isSuccess) {
      const error =
        typeof parsed?.message === "string"
          ? parsed.message
          : typeof parsed?.msg === "string"
            ? parsed.msg
          : typeof parsed?.error === "string"
            ? parsed.error
            : "Cellcast did not accept the SMS.";
      logger.warn({ to: normalizedTo, response: parsed }, "Cellcast rejected SMS");
      return { ok: false, status: "failed", provider: "cellcast", error };
    }

    return { ok: true, status: "sent", provider: "cellcast" };
  } catch (err) {
    logger.error({ err, to: normalizedTo }, "Failed to send SMS via Cellcast");
    return { ok: false, status: "failed", provider: "cellcast", error: "Cellcast failed to send SMS." };
  }
}

export async function getSmsProviderState() {
  const settings = await getAppSettings();
  const provider = settings.smsProvider;
  return {
    provider,
    configured: getConfiguredSmsProvider(provider),
  };
}

/**
 * Resolve the audience for a phone number by looking up the matching user's
 * role. No matching account → PUBLIC. Best-effort / fail-open.
 */
async function resolveAudienceForPhone(to: string): Promise<NotificationAudience> {
  try {
    const user = await db.user.findFirst({
      where: { phone: to },
      select: { role: true },
    });
    return audienceForRole(user?.role ?? null);
  } catch {
    return audienceForRole(null);
  }
}

/**
 * @param audience Pre-resolved recipient audience (callers that know the role,
 *   e.g. delivery.ts, pass it to skip the phone lookup). When omitted the
 *   audience is resolved by phone→user lookup.
 */
export async function sendSmsDetailed(
  to: string,
  body: string,
  audience?: NotificationAudience,
  safeguard?: SafeguardMeta
): Promise<SmsSendResult> {
  // Beta site: nothing is sent, whatever the copied settings say.
  if (isBetaSite()) {
    logger.info({ audience }, "SMS not sent: beta site");
    return { ok: false, status: "disabled", provider: "none", error: BETA_NOT_SENT };
  }
  const { provider } = await getSmsProviderState();

  if (provider === "none") {
    logger.info({ to }, "SMS sending skipped because provider is disabled");
    return { ok: false, status: "disabled", provider: "none", error: "SMS delivery is disabled." };
  }

  // Audience-level gating (global sms master + per-audience sms toggle).
  const settings = await getAppSettings();
  const resolvedAudience = audience ?? (await resolveAudienceForPhone(to));
  if (!isChannelAllowed(settings.notificationAudienceControls, resolvedAudience, "sms")) {
    logger.info(
      { to, audience: resolvedAudience },
      "SMS skipped — audience has SMS disabled"
    );
    return { ok: false, status: "disabled", provider, error: "SMS disabled for this audience." };
  }

  const clamped = clampSmsBody(body);

  // The recipient's own notification switches (lib/notifications/personal),
  // before the sending safeguards count anything.
  const personal = await checkPersonalSend({ transport: "SMS", address: to, meta: safeguard ?? null });
  if (!personal.allowed) {
    return { ok: false, status: "disabled", provider, error: personal.text, personalSkip: { text: personal.text } };
  }

  // The sending safeguards (lib/notifications/safeguards/gate.ts).
  const decision = await guardOutbound({
    transport: "SMS", recipient: to, meta: safeguard ?? null, content: clamped,
    holdPayload: { transport: "SMS", to, body: clamped },
  });
  if (!decision.allowed) {
    return { ok: false, status: "suppressed", provider, error: notSentText(decision.reason), suppressed: { reason: decision.reason, held: decision.held } };
  }

  // Non-production only: SNEEK_OUTBOUND_SANDBOX_SMS=off records the decision but sends nothing.
  if (process.env.SNEEK_OUTBOUND_SANDBOX_SMS?.trim().toLowerCase() === "off") {
    await recordOutboundOutcome(decision.eventId, "NOT_ACCEPTED");
    return { ok: false, status: "disabled", provider, error: "SMS sandbox: not sent outside production." };
  }

  const result = provider === "cellcast" ? await sendViaCellcast(to, clamped) : await sendViaTwilio(to, clamped);
  await recordOutboundOutcome(decision.eventId, result.ok ? "ACCEPTED" : result.status === "failed" ? "UNCERTAIN" : "NOT_ACCEPTED");
  return result;
}

export async function sendSms(
  to: string,
  body: string,
  audience?: NotificationAudience,
  safeguard?: SafeguardMeta
): Promise<boolean> {
  const result = await sendSmsDetailed(to, body, audience, safeguard);
  return result.ok;
}

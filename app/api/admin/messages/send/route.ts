import { NextRequest, NextResponse } from "next/server";
import { capabilityRefusal } from "@/lib/rbac/capability-http";
import { Role } from "@prisma/client";
import { z } from "zod";
import { requireRole } from "@/lib/auth/session";
import { canOverrideSafeguards, readSafeguardOverride, safeguardRefusalBody } from "@/lib/notifications/safeguards/override";
import type { SuppressionReason } from "@/lib/notifications/safeguards/config";
import { resolveTemplate, type VariableContext } from "@/lib/messages/variables";
import { sendEmailDetailed } from "@/lib/notifications/email";
import { sendSmsDetailed } from "@/lib/notifications/sms";
import { db } from "@/lib/db";

/**
 * Records a composer send in the delivery log (notifications area) with the
 * provider's truthful result. No user is attached: the recipient here is a
 * typed address, and the optional recipientUserId is not verified. Best-effort:
 * a failed record never changes the send's response.
 */
async function recordComposerSend(channel: "EMAIL" | "SMS", subject: string | undefined, ok: boolean, error: string | undefined, externalId?: string | null) {
  await db.notification.create({ data: {
    userId: null, channel, subject: subject ?? "Composer message", body: "Sent from the message composer.",
    status: ok ? "SENT" : "FAILED", sentAt: ok ? new Date() : undefined, errorMsg: ok ? undefined : error ?? "Delivery failed.",
    externalId: externalId ?? undefined, deliveryStatus: ok && externalId ? "PENDING" : undefined,
  } }).catch(() => undefined);
}

const schema = z.object({
  templateId: z.string().optional(),
  channel: z.enum(["EMAIL", "SMS"]),
  recipientUserId: z.string().optional(),
  recipientEmail: z.string().email().optional(),
  recipientPhone: z.string().optional(),
  subject: z.string().optional(),
  body: z.string().min(1, "Body is required"),
  context: z
    .object({
      clientId: z.string().optional(),
      cleanerId: z.string().optional(),
      jobId: z.string().optional(),
      propertyId: z.string().optional(),
      quoteId: z.string().optional(),
    })
    .optional(),
});

/** Not sent by a safeguard: still "skipped" for the composer, with the "Send anyway?" block. */
function safeguardRefused(channel: "EMAIL" | "SMS", reason: SuppressionReason, session: Parameters<typeof canOverrideSafeguards>[0]) {
  return NextResponse.json(
    { ok: false, channel, skipped: true, ...safeguardRefusalBody(reason, canOverrideSafeguards(session)) },
    { status: 409 },
  );
}

export async function POST(req: NextRequest) {
  let session;
  try {
    session = await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
  } catch {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const refusal = await capabilityRefusal(session, ["messages.compose_send"]);
  if (refusal) return refusal;

  let payload: unknown;
  try {
    payload = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid input", details: parsed.error.format() },
      { status: 400 },
    );
  }

  const { channel, recipientEmail, recipientPhone, subject, body, context } =
    parsed.data;
  // "Send anyway": honoured only for a live ADMIN or OPS_MANAGER acting as themselves.
  const safeguardOverride = readSafeguardOverride(payload, session);

  const ctx: VariableContext = {
    client: context?.clientId ? { id: context.clientId } : undefined,
    cleaner: context?.cleanerId ? { id: context.cleanerId } : undefined,
    job: context?.jobId ? { id: context.jobId } : undefined,
    property: context?.propertyId ? { id: context.propertyId } : undefined,
    quote: context?.quoteId ? { id: context.quoteId } : undefined,
  };

  const resolvedBody = await resolveTemplate(body, ctx);
  const resolvedSubject = subject
    ? await resolveTemplate(subject, ctx)
    : undefined;

  if (channel === "EMAIL") {
    if (!recipientEmail) {
      return NextResponse.json(
        { error: "Email recipient required" },
        { status: 400 },
      );
    }
    const result = await sendEmailDetailed({
      to: recipientEmail,
      subject: resolvedSubject ?? "(no subject)",
      html: resolvedBody.replace(/\n/g, "<br/>"),
      // A person composed and sent this one message.
      safeguard: { typeKey: "client.office_messages", officeDecision: true, override: safeguardOverride },
    });
    if (!result.skipped) await recordComposerSend("EMAIL", resolvedSubject, result.ok, result.error, result.externalId);
    // A safeguard stopped it: say which, so the sender can be asked "Send anyway?".
    if (result.suppressed) return safeguardRefused("EMAIL", result.suppressed.reason, session);
    return NextResponse.json({
      ok: result.ok,
      channel: "EMAIL",
      externalId: result.externalId ?? null,
      error: result.error,
      skipped: result.skipped ?? false,
      resolvedSubject,
      resolvedBody,
    });
  }

  // SMS
  if (!recipientPhone) {
    return NextResponse.json(
      { error: "Phone recipient required" },
      { status: 400 },
    );
  }
  const smsResult = await sendSmsDetailed(recipientPhone, resolvedBody, undefined, { typeKey: "client.office_messages", officeDecision: true, override: safeguardOverride });
  if (smsResult.status === "sent" || smsResult.status === "failed") await recordComposerSend("SMS", resolvedSubject, smsResult.ok, smsResult.error);
  if (smsResult.suppressed) return safeguardRefused("SMS", smsResult.suppressed.reason, session);
  return NextResponse.json({
    ok: smsResult.ok,
    channel: "SMS",
    provider: smsResult.provider,
    status: smsResult.status,
    error: smsResult.error,
    resolvedBody,
  });
}

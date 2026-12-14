import { NextRequest, NextResponse } from "next/server";
import { formatQuoteReference } from "@/lib/quotes/quote-reference";
import { db } from "@/lib/db";
import { logger } from "@/lib/logger";
import { getAppSettings } from "@/lib/settings";
import { sendEmailDetailed } from "@/lib/notifications/email";
import { recordQuoteEvent } from "@/lib/quotes/events";
import { findQuoteByToken, isQuoteExpired } from "../../_lib";
import { loadNotificationWording } from "@/lib/notifications/wording/render";
import { limitPublicRequest } from "@/lib/security/public-rate-limit";

export const dynamic = "force-dynamic";

function escapeHtml(value: unknown) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Client Accept / Decline for a shared quote. Token-scoped, no auth.
 * Valid only while the quote is still SENT and not past validUntil.
 */
export async function POST(req: NextRequest, { params }: { params: { token: string } }) {
  try {
    const limited = await limitPublicRequest(req, "quoteRespond", params.token.slice(0, 24));
    if (limited) return limited;
    const body = await req.json().catch(() => ({}));
    const decision = body?.decision === "ACCEPT" || body?.decision === "DECLINE" ? body.decision : null;
    const note =
      typeof body?.note === "string" ? body.note.trim().slice(0, 2000) : "";
    if (!decision) {
      return NextResponse.json({ error: "Invalid decision." }, { status: 400 });
    }

    const quote = await findQuoteByToken(params.token);
    if (!quote) {
      return NextResponse.json({ error: "Quote not found." }, { status: 404 });
    }
    if (quote.status !== "SENT") {
      return NextResponse.json(
        { error: "This quote has already been responded to.", status: quote.status },
        { status: 409 }
      );
    }
    if (isQuoteExpired(quote)) {
      return NextResponse.json(
        { error: "This quote has expired. Please contact us for an updated quote." },
        { status: 410 }
      );
    }

    const now = new Date();
    const accepted = decision === "ACCEPT";
    // Guard the status transition in the WHERE so two concurrent responses
    // can't both win (updateMany returns the affected count).
    const result = await db.quote.updateMany({
      where: { id: quote.id, status: "SENT" },
      data: accepted
        ? { status: "ACCEPTED", acceptedAt: now, viewedAt: quote.viewedAt ?? now }
        : { status: "DECLINED", declinedAt: now, viewedAt: quote.viewedAt ?? now },
    });
    if (result.count === 0) {
      return NextResponse.json(
        { error: "This quote has already been responded to." },
        { status: 409 }
      );
    }

    const recipient = quote.client?.name ?? quote.lead?.name ?? "Client";

    // Timeline: client accepted / declined. Best-effort, never blocks.
    await recordQuoteEvent(
      quote.id,
      accepted ? "ACCEPTED" : "DECLINED",
      note ? { note } : undefined
    );

    // AuditLog.userId is required (public visitors have no user), so journal
    // the response via the structured app log instead — same pattern as the
    // other public endpoints.
    logger.info(
      {
        action: "QUOTE_CLIENT_RESPONSE",
        entity: "Quote",
        entityId: quote.id,
        decision,
        note: note || undefined,
        recipient,
      },
      "Client responded to a public quote link"
    );

    // Best-effort notification to the accounts inbox — the response itself is
    // already committed, so email failures never surface to the client.
    try {
      const settings = await getAppSettings();
      if (settings.accountsEmail) {
        const shortRef = formatQuoteReference(quote.quoteNumber) ?? String(quote.id).slice(-7).toUpperCase();
        const verdict = accepted ? "ACCEPTED" : "DECLINED";
        const wording = await loadNotificationWording("leads.alerts");
        const email = wording.render("response", "EMAIL", {
          quoteRef: shortRef,
          verdict: verdict.toLowerCase(),
          clientName: recipient,
          serviceType: String(quote.serviceType).replace(/_/g, " ").toLowerCase(),
          total: `$${Number(quote.totalAmount).toFixed(2)}`,
          clientNoteParagraph: wording.line("client-note", "EMAIL", { note }, Boolean(note)),
          quoteId: quote.id,
        });
        await sendEmailDetailed({
          kind: "lead_alert",
          to: settings.accountsEmail,
          subject: email.subject,
          html: email.html,
        });
      }
    } catch (err) {
      logger.warn({ err, quoteId: quote.id }, "Failed to email accounts about a quote response");
    }

    return NextResponse.json({
      ok: true,
      status: accepted ? "ACCEPTED" : "DECLINED",
      respondedAt: now.toISOString(),
    });
  } catch (err: any) {
    return NextResponse.json({ error: "Could not record your response." }, { status: 500 });
  }
}

import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { sendEmailDetailed } from "@/lib/notifications/email";
import { z } from "zod";
import { loadNotificationWording } from "@/lib/notifications/wording/render";
import { newFeedbackToken } from "@/lib/public-site/feedback-token";

const schema = z.object({
  jobId: z.string().min(1),
  expiresInHours: z.number().int().min(1).max(168).default(72),
});

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * V2 client self-QA invites.
 *
 * Lets ADMIN / OPS_MANAGER issue a tokenized review link to a job's client.
 * Reuses the existing `JobFeedback` model — one feedback per job (jobId is unique),
 * so calling this endpoint repeatedly on the same job refreshes the token and
 * extends the expiry window. The link lands on /feedback/[token], handled by
 * the existing public feedback page + /api/public/feedback POST.
 */
export async function POST(req: NextRequest) {
  try {
    await requireRole(["ADMIN", "OPS_MANAGER"]);
  } catch (err) {
    const message = err instanceof Error ? err.message : "FORBIDDEN";
    return NextResponse.json({ error: message }, { status: message === "UNAUTHORIZED" ? 401 : 403 });
  }
  const parsed = schema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
  }

  const job = await db.job.findUnique({
    where: { id: parsed.data.jobId },
    include: { property: { include: { client: true } } },
  });
  if (!job || !job.property?.client) {
    return NextResponse.json({ error: "Job or client not found" }, { status: 404 });
  }
  const client = job.property.client;
  const expiresAt = new Date(Date.now() + parsed.data.expiresInHours * 60 * 60 * 1000);

  // Upsert keyed on the job. Prisma generates a fresh cuid token on create;
  // on update we rotate the token so previously-sent links can no longer be used.
  const existing = await db.jobFeedback.findUnique({ where: { jobId: job.id } });

  let feedback;
  if (!existing) {
    feedback = await db.jobFeedback.create({
      data: {
        jobId: job.id,
        clientId: client.id,
        token: newFeedbackToken(),
        tokenExpiresAt: expiresAt,
      },
    });
  } else {
    // Rotate the token by setting it to a new cuid value via the cuid default.
    // Prisma doesn't expose the default on update, so generate one manually.
    const newToken = newFeedbackToken();
    feedback = await db.jobFeedback.update({
      where: { jobId: job.id },
      data: {
        token: newToken,
        tokenExpiresAt: expiresAt,
        // Clear any prior submission so the client can re-rate after refresh.
        submittedAt: null,
        rating: null,
        comment: null,
      },
    });
  }

  const baseUrl =
    process.env.APP_BASE_URL ||
    process.env.NEXTAUTH_URL ||
    "http://localhost:3000";
  const link = `${baseUrl.replace(/\/$/, "")}/feedback/${feedback.token}`;

  let emailed = false;
  let emailError: string | null = null;
  if (client.email) {
    const invite = (await loadNotificationWording("client.post_job")).render("qa-invite", "EMAIL", {
      clientName: client.name ?? "there",
      propertyName: job.property?.name ?? "your property",
      link,
      hours: parsed.data.expiresInHours,
    });
    const result = await sendEmailDetailed({
      kind: "client_automation",
      to: client.email,
      subject: invite.subject,
      html: invite.html,
      transactional: true,
      // A person sent this invitation.
      safeguard: { typeKey: "client.post_job", officeDecision: true },
    });
    emailed = !!result.ok;
    if (!result.ok) emailError = result.error ?? "Email failed";
  }

  return NextResponse.json({
    ok: true,
    token: feedback.token,
    expiresAt: feedback.tokenExpiresAt,
    link,
    emailed,
    emailError,
  });
}

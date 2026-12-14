import { NextRequest, NextResponse } from "next/server";
import { hashPassword } from "@/lib/auth/password-policy";
import { db } from "@/lib/db";
import { registerSchema } from "@/lib/validations/user";
import { issueSignupOtp } from "@/lib/auth/registration-otp";
import { upsertAuthUserState } from "@/lib/auth/account-state";
import { getValidationErrorMessage } from "@/lib/validations/errors";
import { getClientIp } from "@/lib/security/rate-limit";
import { sharedRateLimit } from "@/lib/security/shared-rate-limit";
import { logger } from "@/lib/logger";

/**
 * The same answer whether or not the email already has an account (security
 * review 2026-12-14), so registration cannot be used to find out who is a
 * customer or staff member. A verified account gets no new code; its owner
 * signs in or uses Forgot password.
 */
const CODE_SENT_MESSAGE = "Check your email for the 6-digit code.";

function codeSentReply(email: string) {
  return NextResponse.json({ ok: true, requiresVerification: true, email, message: CODE_SENT_MESSAGE }, { status: 201 });
}

export async function POST(req: NextRequest) {
  try {
    const ip = getClientIp(req);
    const { ok } = await sharedRateLimit(`register:${ip}`, { limit: 5, windowMs: 15 * 60 * 1000 });
    if (!ok) {
      return NextResponse.json({ error: "Too many requests. Please try again shortly." }, { status: 429 });
    }

    const payload = registerSchema.parse(await req.json());
    const email = payload.email.toLowerCase();

    const existing = await db.user.findUnique({ where: { email } });
    if (existing) {
      if (existing.emailVerified) return codeSentReply(email);
      // A pending registration gets a fresh code; a cooldown is not reported.
      await issueSignupOtp(email, { enforceCooldown: true });
      return codeSentReply(email);
    }

    let clientId: string | undefined;
    if (payload.role === "CLIENT") {
      const existingClient = await db.client.findFirst({
        where: { email, isActive: true },
        select: { id: true },
      });
      if (existingClient) {
        clientId = existingClient.id;
      } else {
        const newClient = await db.client.create({
          data: {
            name: payload.clientName ?? payload.name,
            email,
            phone: payload.phone || undefined,
            address: payload.clientAddress || undefined,
          },
          select: { id: true },
        });
        clientId = newClient.id;
      }
    }

    const passwordHash = await hashPassword(payload.password);
    const user = await db.user.create({
      data: {
        name: payload.name,
        email,
        passwordHash,
        role: payload.role,
        phone: payload.phone || undefined,
        isActive: false,
        clientId,
      },
      select: { id: true, email: true, role: true },
    });
    await upsertAuthUserState(user.id, {
      requiresOnboarding: true,
      tutorialSeen: false,
      requiresPasswordReset: false,
      welcomeEmailSent: false,
    });

    const otp = await issueSignupOtp(email);
    if (!otp.ok) {
      await db.user.delete({ where: { id: user.id } });
      // The provider's reason stays in the log; the public page gets a fixed sentence (security review 2026-12-14).
      logger.warn({ reason: otp.error }, "registration: the confirmation code could not be sent");
      return NextResponse.json({ error: "We could not send the confirmation email. Please try again later." }, { status: 502 });
    }

    return codeSentReply(user.email);
  } catch (err: any) {
    return NextResponse.json({ error: getValidationErrorMessage(err, "Registration failed.") }, { status: 400 });
  }
}

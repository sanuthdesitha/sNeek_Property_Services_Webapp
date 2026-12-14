import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { issueSignupOtp } from "@/lib/auth/registration-otp";
import { readSignupCodeUse } from "@/lib/auth/signup-pending";
import { logger } from "@/lib/logger";

const resendOtpSchema = z.object({
  email: z.string().trim().email(),
});

export async function POST(req: NextRequest) {
  try {
    const body = resendOtpSchema.parse(await req.json());
    const email = body.email.toLowerCase();

    const user = await db.user.findUnique({
      where: { email },
      select: { id: true, emailVerified: true, isActive: true },
    });
    // Same answer whether or not a pending registration exists (security
    // review 2026-12-14): only a pending registration is actually sent a code.
    if (!user || (user.emailVerified && user.isActive)) return NextResponse.json({ ok: true });
    // A disabled account that is not a fresh registration gets no code.
    if ((await readSignupCodeUse(user)) === "REFUSE") return NextResponse.json({ ok: true });

    const sent = await issueSignupOtp(email, { enforceCooldown: true });
    if (!sent.ok) {
      // The provider's reason stays in the log; the public page gets a fixed sentence (security review 2026-12-14).
      logger.warn({ reason: sent.error }, "registration: the confirmation code could not be resent");
      return NextResponse.json({ error: "We could not send a new code just now. Please wait a minute and try again." }, { status: 429 });
    }

    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 });
  }
}

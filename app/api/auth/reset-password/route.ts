import { NextRequest, NextResponse } from "next/server";
import { hashPassword } from "@/lib/auth/password-policy";
import { z } from "zod";
import { db } from "@/lib/db";
import { consumeRecoveryToken } from "@/lib/auth/recovery";
import { upsertAuthUserState } from "@/lib/auth/account-state";
import { endSessionsAfterPasswordChange } from "@/lib/auth/sign-in-records";

const schema = z.object({
  email: z.string().email(),
  token: z.string().min(10),
  password: z.string().min(10),
});

export async function POST(req: NextRequest) {
  try {
    const { email, token, password } = schema.parse(await req.json());
    const lower = email.toLowerCase();

    const valid = await consumeRecoveryToken("pwreset", lower, token);
    if (!valid) {
      return NextResponse.json({ error: "This reset link is invalid or has expired. Request a new one." }, { status: 400 });
    }

    const user = await db.user.findUnique({ where: { email: lower }, select: { id: true } });
    if (!user) {
      return NextResponse.json({ error: "Account not found." }, { status: 400 });
    }

    const passwordHash = await hashPassword(password);
    // A reset is often used after an account was taken over, so every
    // browser that was signed in is signed out with it.
    await db.$transaction(async (tx) => {
      await tx.user.update({ where: { id: user.id }, data: { passwordHash } });
      await endSessionsAfterPasswordChange(tx, { userId: user.id, keepSignInId: null, revokedById: user.id });
    });
    // Clear any forced-reset flag so they're not bounced after signing in.
    await upsertAuthUserState(user.id, { requiresPasswordReset: false });

    return NextResponse.json({ ok: true });
  } catch (err: any) {
    if (err?.issues) return NextResponse.json({ error: "Password must be at least 10 characters." }, { status: 400 });
    return NextResponse.json({ error: "Could not reset password." }, { status: 400 });
  }
}

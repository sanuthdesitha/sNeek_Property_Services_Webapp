import { NextRequest, NextResponse } from "next/server";
import { hashPassword, PASSWORD_MIN_MESSAGE } from "@/lib/auth/password-policy";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { requireSession } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { upsertAuthUserState } from "@/lib/auth/account-state";
import { endSessionsAfterPasswordChange } from "@/lib/auth/sign-in-records";

const schema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(10),
});

export async function POST(req: NextRequest) {
  try {
    const session = await requireSession();
    // Your own password only: never another person's while testing as them.
    if (session.impersonation) {
      return NextResponse.json({ error: "Stop testing as someone else to change your own password.", code: "ACTUAL_ACTOR_REQUIRED" }, { status: 403 });
    }
    const { currentPassword, newPassword } = schema.parse(await req.json());

    const user = await db.user.findUnique({
      where: { id: session.user.id },
      select: { id: true, passwordHash: true },
    });

    if (!user || !user.passwordHash) {
      return NextResponse.json({ error: "Password login is not configured for this account." }, { status: 400 });
    }

    const matches = await bcrypt.compare(currentPassword, user.passwordHash);
    if (!matches) {
      return NextResponse.json({ error: "Current password is incorrect." }, { status: 400 });
    }

    const newHash = await hashPassword(newPassword);
    // The new password signs out every other browser and removes "remember
    // this device" tokens, so a device the person is locking out stops
    // working. This browser stays signed in. (Passkeys are a deliberate second
    // factor the person set up, so they are left in place.)
    await db.$transaction(async (tx) => {
      await tx.user.update({ where: { id: user.id }, data: { passwordHash: newHash } });
      await endSessionsAfterPasswordChange(tx, {
        userId: user.id,
        keepSignInId: session.signInId ?? null,
        revokedById: user.id,
      });
    });
    await upsertAuthUserState(user.id, { requiresPasswordReset: false });
    await db.auditLog.create({ data: { userId: user.id, action: "OWN_PASSWORD_CHANGED", entity: "User", entityId: user.id } });

    return NextResponse.json({ ok: true });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "";
    if (message === "UNAUTHORIZED") return NextResponse.json({ error: "Sign in again." }, { status: 401 });
    if (message === "FORBIDDEN") return NextResponse.json({ error: "Not allowed." }, { status: 403 });
    if (err instanceof z.ZodError) return NextResponse.json({ error: PASSWORD_MIN_MESSAGE }, { status: 400 });
    // Fixed wording: internal error text is never sent back (security review 2026-12-14).
    return NextResponse.json({ error: "Your password could not be changed. Try again." }, { status: 400 });
  }
}

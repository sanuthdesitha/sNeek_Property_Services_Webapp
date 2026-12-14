import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/auth/session";
import { cancelOwnEmailChange, confirmOwnEmailChange, EmailChangeError, pendingEmailChange } from "@/lib/accounts/own-email-change";

const NO_STORE = { "Cache-Control": "private, no-store" };

function sessionError(err: unknown) {
  const message = err instanceof Error ? err.message : "";
  if (message === "UNAUTHORIZED") return NextResponse.json({ error: "Sign in again." }, { status: 401 });
  if (message === "FORBIDDEN") return NextResponse.json({ error: "Not allowed." }, { status: 403 });
  return null;
}

async function ownSession() {
  const session = await requireSession();
  if (session.impersonation) throw new EmailChangeError(403, "Stop testing as someone else to change your own email.");
  return session;
}

/** The pending new sign-in email, if any. */
export async function GET() {
  try {
    const session = await ownSession();
    return NextResponse.json({ pendingEmail: await pendingEmailChange(session.user.id) }, { headers: NO_STORE });
  } catch (err) {
    if (err instanceof EmailChangeError) return NextResponse.json({ error: err.message }, { status: err.status });
    return sessionError(err) ?? NextResponse.json({ error: "Could not read the email change." }, { status: 500 });
  }
}

/** Confirm with the code sent to the new address. */
export async function POST(req: NextRequest) {
  try {
    const session = await ownSession();
    const body = (await req.json().catch(() => ({}))) as { code?: unknown };
    const code = typeof body.code === "string" ? body.code : "";
    const email = await confirmOwnEmailChange(session.user.id, code);
    return NextResponse.json({ ok: true, email }, { headers: NO_STORE });
  } catch (err) {
    if (err instanceof EmailChangeError) return NextResponse.json({ error: err.message }, { status: err.status });
    return sessionError(err) ?? NextResponse.json({ error: "The email could not be changed. Try again." }, { status: 500 });
  }
}

/** Withdraw a pending change. */
export async function DELETE() {
  try {
    const session = await ownSession();
    await cancelOwnEmailChange(session.user.id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof EmailChangeError) return NextResponse.json({ error: err.message }, { status: err.status });
    return sessionError(err) ?? NextResponse.json({ error: "Could not withdraw the change." }, { status: 500 });
  }
}

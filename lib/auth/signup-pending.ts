/**
 * Which accounts a signup code may switch on.
 *
 * Self-registration creates the account disabled. The emailed code confirms
 * the address; since 2026-12-14 (owner decision) the account then waits for an
 * administrator to switch it on ("ENABLE_ACCOUNT" now means "confirm a fresh
 * registration", see lib/auth/signup-approval.ts). Disabling an account later also only clears `isActive`, so without this
 * rule a person the office had disabled could request a new signup code and
 * enable themselves again (security review 2026-12-14).
 *
 * A signup code enables an account only while it is still a fresh
 * registration: never verified, never signed in, never invited, and never
 * changed by the office. Anything else stays disabled until the office
 * enables it.
 */
import { db } from "@/lib/db";

export const SIGNUP_NOT_PENDING_MESSAGE = "This account cannot be verified here. Contact the office.";

export interface SignupAccountFacts {
  isActive: boolean;
  emailVerified: Date | null;
  signInCount: number;
  hasInvitation: boolean;
  officeChangeCount: number;
}

export type SignupCodeUse = "ENABLE_ACCOUNT" | "VERIFY_EMAIL_ONLY" | "REFUSE";

/** What a correct signup code may do for this account. */
export function signupCodeUse(facts: SignupAccountFacts): SignupCodeUse {
  if (facts.isActive) {
    return facts.emailVerified ? "REFUSE" : "VERIFY_EMAIL_ONLY";
  }
  const freshRegistration =
    facts.emailVerified === null &&
    facts.signInCount === 0 &&
    !facts.hasInvitation &&
    facts.officeChangeCount === 0;
  return freshRegistration ? "ENABLE_ACCOUNT" : "REFUSE";
}

/** Reads the facts and decides. A failed read throws; it is never treated as pending. */
export async function readSignupCodeUse(user: { id: string; isActive: boolean; emailVerified: Date | null }): Promise<SignupCodeUse> {
  if (user.isActive) {
    return signupCodeUse({ isActive: true, emailVerified: user.emailVerified, signInCount: 0, hasInvitation: false, officeChangeCount: 0 });
  }
  const [signInCount, invitationCount, officeChangeCount] = await Promise.all([
    db.userSignIn.count({ where: { userId: user.id } }),
    db.userInvitation.count({ where: { userId: user.id } }),
    db.auditLog.count({ where: { entity: "User", entityId: user.id, action: "UPDATE_USER_ACCOUNT" } }),
  ]);
  return signupCodeUse({
    isActive: false,
    emailVerified: user.emailVerified,
    signInCount,
    hasInvitation: invitationCount > 0,
    officeChangeCount,
  });
}

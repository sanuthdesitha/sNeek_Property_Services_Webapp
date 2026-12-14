import { describe, expect, it } from "vitest";
import { signupCodeUse, type SignupAccountFacts } from "@/lib/auth/signup-pending";

const fresh: SignupAccountFacts = {
  isActive: false,
  emailVerified: null,
  signInCount: 0,
  hasInvitation: false,
  officeChangeCount: 0,
};

describe("signupCodeUse", () => {
  it("enables a fresh registration", () => {
    expect(signupCodeUse(fresh)).toBe("ENABLE_ACCOUNT");
  });

  it("never enables an account the office disabled after it was verified", () => {
    expect(signupCodeUse({ ...fresh, emailVerified: new Date() })).toBe("REFUSE");
  });

  it("never enables a disabled account that has signed in before", () => {
    expect(signupCodeUse({ ...fresh, signInCount: 1 })).toBe("REFUSE");
  });

  it("never enables a disabled invited account", () => {
    expect(signupCodeUse({ ...fresh, hasInvitation: true })).toBe("REFUSE");
  });

  it("never enables a pending registration the office has changed", () => {
    expect(signupCodeUse({ ...fresh, officeChangeCount: 1 })).toBe("REFUSE");
  });

  it("only verifies the email of an account that is already enabled", () => {
    expect(signupCodeUse({ ...fresh, isActive: true })).toBe("VERIFY_EMAIL_ONLY");
  });

  it("refuses an enabled, verified account", () => {
    expect(signupCodeUse({ ...fresh, isActive: true, emailVerified: new Date() })).toBe("REFUSE");
  });
});

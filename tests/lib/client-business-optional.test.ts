// @vitest-environment node
/**
 * Clients may be households (2026-12-18): business name and ABN are optional
 * for CLIENT and still required for LAUNDRY partners, who invoice as a business.
 */
import { describe, expect, it } from "vitest";
import { Role } from "@prisma/client";
import { getMissingRequiredProfileFields } from "@/lib/auth/account-state";
import { registerSchema } from "@/lib/validations/user";
import { firstStepWithMissing, onboardingSteps, roleBusinessOptional } from "@/lib/onboarding/steps";

const household = { contactNumber: "0400 000 000", address: "77 Cowley Cres, Prospect" };

describe("client business details are optional", () => {
  it("does not ask a client for a business name or ABN", () => {
    expect(getMissingRequiredProfileFields(Role.CLIENT, household as never)).toEqual([]);
  });

  it("still asks a client for phone and address", () => {
    expect(getMissingRequiredProfileFields(Role.CLIENT, {} as never)).toEqual(["contactNumber", "address"]);
  });

  it("still asks a laundry partner for both", () => {
    expect(getMissingRequiredProfileFields(Role.LAUNDRY, household as never)).toEqual(expect.arrayContaining(["businessName", "abn"]));
  });

  it("labels the client's business step optional and never sends them back to it", () => {
    const steps = onboardingSteps("CLIENT");
    expect(steps.find((step) => step.key === "business")?.label).toBe("Business (optional)");
    expect(roleBusinessOptional("CLIENT")).toBe(true);
    expect(roleBusinessOptional("LAUNDRY")).toBe(false);
    expect(onboardingSteps("LAUNDRY").find((step) => step.key === "business")?.label).toBe("Business");
    expect(firstStepWithMissing(steps, getMissingRequiredProfileFields(Role.CLIENT, household as never))).toBeNull();
  });
});

describe("client sign-up without a business name", () => {
  const base = { name: "Tara Maissin", email: "tara@example.com", password: "long-enough-pw", role: "CLIENT" };

  it("accepts a client with no business name; a blank one is no value", () => {
    expect(registerSchema.safeParse(base).success).toBe(true);
    const blank = registerSchema.parse({ ...base, clientName: "   " });
    expect(blank.clientName).toBeUndefined();
  });

  it("keeps a business name when one is given", () => {
    expect(registerSchema.parse({ ...base, clientName: "Harbour View Stays" }).clientName).toBe("Harbour View Stays");
  });
});

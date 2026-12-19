import { describe, expect, it } from "vitest";
import { newClientProblem } from "@/components/v2/admin/quotes/full/convert-dialog";

describe("new client details in Convert to job", () => {
  it("needs a name, a valid email when one is given, and an email for a portal invitation", () => {
    expect(newClientProblem({ name: "", email: "", phone: "", portalInvite: false })).toMatch(/name/);
    expect(newClientProblem({ name: "Ana", email: "", phone: "", portalInvite: false })).toBeNull();
    expect(newClientProblem({ name: "Ana", email: "not-an-email", phone: "", portalInvite: false })).toMatch(/valid email/);
    expect(newClientProblem({ name: "Ana", email: "", phone: "", portalInvite: true })).toMatch(/needs an email/);
    expect(newClientProblem({ name: "Ana", email: "ana@example.com", phone: "", portalInvite: true })).toBeNull();
  });
});

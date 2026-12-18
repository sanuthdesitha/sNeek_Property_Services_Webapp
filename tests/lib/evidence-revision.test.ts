import { describe, expect, it } from "vitest";
import { receiptBindsCapture } from "@/lib/cleaner/evidence-revision";
import { sameEvidenceScope, sameEvidenceTemplate } from "@/lib/cleaner/evidence-store";

const older = "a".repeat(64);
const current = "c".repeat(64);
const other = "f".repeat(64);

describe("receiptBindsCapture", () => {
  it("matches a receipt saved under the request's fingerprint or the current one", () => {
    expect(receiptBindsCapture({ formRevision: older }, older, current)).toBe(true);
    expect(receiptBindsCapture({ formRevision: current }, older, current)).toBe(true);
  });
  it("matches a receipt rebound from the fingerprint the capture was taken under", () => {
    expect(receiptBindsCapture({ formRevision: other, captureContext: { formRevision: older } }, older, current)).toBe(true);
  });
  it("does not match an unrelated fingerprint", () => {
    expect(receiptBindsCapture({ formRevision: other }, older, current)).toBe(false);
    expect(receiptBindsCapture({ formRevision: other, captureContext: { formRevision: other } }, older, current)).toBe(false);
  });
});

describe("evidence scopes", () => {
  const scope = { draftIdentity: "identity", jobId: "job", templateId: "template", formRevision: current };
  it("treats a capture under an older fingerprint of the same form as this job's evidence", () => {
    const record = { ...scope, formRevision: older };
    expect(sameEvidenceTemplate(record, scope)).toBe(true);
    expect(sameEvidenceScope(record, scope)).toBe(false);
  });
  it.each(["draftIdentity", "jobId", "templateId"] as const)("keeps a different %s apart", key => {
    expect(sameEvidenceTemplate({ ...scope, [key]: "changed" }, scope)).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { spreadsheetCell, quotedSpreadsheetCell } from "@/lib/utils/csv-cell";
import { maskAccountNumber, maskBankDetails, maskBankLine, maskPayrollIdentity } from "@/lib/accounts/bank-mask";
import { invitationLinkCopyRefusal } from "@/lib/accounts/account-email-rules";
import { EMPTY_OPS_POLICY, resolveAccessLevels, resolveOpsLevels, UNASSIGNED_PRESET_ID } from "@/lib/rbac/ops-policy";
import { OPS_FEATURE_KEYS, opsRequestFeature } from "@/lib/rbac/ops-catalog";
import type { PayrollIdentity } from "@/lib/accounts/person-types";

describe("spreadsheet-safe CSV cells", () => {
  it("neutralises formulas but keeps plain numbers", () => {
    expect(spreadsheetCell("=HYPERLINK(\"x\")")).toBe("\"'=HYPERLINK(\"\"x\"\")\"");
    expect(spreadsheetCell("+61 400")).toBe("'+61 400");
    expect(spreadsheetCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(spreadsheetCell("-50.00")).toBe("-50.00");
    expect(spreadsheetCell(-5)).toBe("-5");
    expect(spreadsheetCell("a,b")).toBe("\"a,b\"");
    expect(spreadsheetCell(null)).toBe("");
  });
  it("quotes every field when asked", () => {
    expect(quotedSpreadsheetCell("Plain")).toBe("\"Plain\"");
    expect(quotedSpreadsheetCell("=1+1")).toBe("\"'=1+1\"");
  });
});

describe("bank account masking", () => {
  it("shows only the last three digits", () => {
    expect(maskAccountNumber("12345678")).toBe("•••678");
    expect(maskAccountNumber("")).toBe("");
    expect(maskBankDetails({ accountName: "A", bankName: "B", bsb: "062-000", accountNumber: "987654" })?.accountNumber).toBe("•••654");
    expect(maskBankDetails(null)).toBeNull();
    expect(maskBankLine("J Citizen · BSB 062-000 · Acc 12345678")).toBe("J Citizen · BSB 062-000 · Acc •••678");
  });
  it("masks both display lines and the editable details of a person", () => {
    const identity = {
      editable: { businessName: null, abn: null, address: null, contactNumber: null, jobTitle: null, department: null, baseLocation: null, bankDetails: { accountName: "A", bankName: "B", bsb: "1", accountNumber: "11112222" } },
      display: { businessName: null, abn: null, fullAddress: null, bankLine: "Acc 33334444", profileBankLine: "A · Acc 11112222", payoutMethod: null, department: null, baseLocation: null, jobTitle: null, emergencyContact: null },
    } satisfies PayrollIdentity;
    const masked = maskPayrollIdentity(identity);
    expect(JSON.stringify(masked)).not.toMatch(/11112222|33334444/);
  });
});

describe("invitation link copies", () => {
  it("lets an administrator copy any link", () => {
    expect(invitationLinkCopyRefusal(["ADMIN"], ["OPS_MANAGER"])).toBeNull();
    expect(invitationLinkCopyRefusal(["ADMIN"], ["ADMIN"])).toBeNull();
  });
  it("refuses an operations manager for a peer or an administrator, allows staff", () => {
    expect(invitationLinkCopyRefusal(["OPS_MANAGER"], ["OPS_MANAGER"])).toMatch(/^You cannot/);
    expect(invitationLinkCopyRefusal(["OPS_MANAGER"], ["ADMIN"])).toMatch(/^You cannot/);
    expect(invitationLinkCopyRefusal(["OPS_MANAGER"], ["CLEANER"])).toBeNull();
  });
});

describe("operations manager packs", () => {
  it("gives a manager with no assignment no access", () => {
    const levels = resolveOpsLevels(EMPTY_OPS_POLICY, "someone");
    expect(OPS_FEATURE_KEYS.every((key) => levels[key] === "off")).toBe(true);
    expect(UNASSIGNED_PRESET_ID).toBe("restricted");
  });
  it("still honours an explicit assignment", () => {
    const policy = { ...EMPTY_OPS_POLICY, assignments: { m1: { presetId: "existing", overrides: {} }, m2: { presetId: "restricted", overrides: { jobs: "manage" as const } } } };
    expect(resolveAccessLevels(policy, "m1").payroll).toBe("manage");
    expect(resolveAccessLevels(policy, "m2").jobs).toBe("manage");
    expect(resolveAccessLevels(policy, "m2").payroll).toBe("off");
  });
  it("puts payslips and pay rates under Payroll and lead conversion under Clients", () => {
    expect(opsRequestFeature("/api/admin/finance/payroll/payslip")).toBe("payroll");
    expect(opsRequestFeature("/api/admin/users/u1/pay")).toBe("payroll");
    expect(opsRequestFeature("/api/admin/leads/l1/create-client")).toBe("clients");
    expect(opsRequestFeature("/api/admin/leads/l1")).toBe("quotes");
    expect(opsRequestFeature("/api/admin/finance")).toBe("finance");
    expect(opsRequestFeature("/api/admin/users/u1")).toBe("accounts");
  });
});

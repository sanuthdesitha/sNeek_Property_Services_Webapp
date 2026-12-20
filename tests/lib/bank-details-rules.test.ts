/**
 * Bank details safeguards (2026-12-20). A cleaner's BSB was 062225 in the pay
 * record and 062245 in the profile record: two screens, two saves, nothing
 * comparing them. These are the rules that now stop it.
 */
import { describe, expect, it } from "vitest";
import {
  BankDetailsError,
  bankMismatchMessage,
  compareBankRecords,
  formatBsb,
  planBankWrite,
} from "@/lib/banking/bank-details";
import { bankConfirmationPayload, bankNumberProblems, bankNumbersChanged, emptyBankNumberDraft } from "@/lib/banking/bank-form";

const onFile = { bsb: "062225", accountNumber: "10614398" };

function refusal(run: () => unknown): BankDetailsError {
  try {
    run();
  } catch (error) {
    if (error instanceof BankDetailsError) return error;
    throw error;
  }
  throw new Error("Expected the save to be refused.");
}

describe("planBankWrite", () => {
  it("leaves the numbers alone when the form did not change them", () => {
    expect(planBankWrite({ submitted: { bsb: "062-225", accountNumber: "1061 4398" }, confirmation: null, formRecord: onFile })).toEqual({
      action: "leave-numbers",
    });
  });

  it("refuses a changed BSB that was typed once", () => {
    const error = refusal(() => planBankWrite({ submitted: { ...onFile, bsb: "062245" }, confirmation: null, formRecord: onFile }));
    expect(error.code).toBe("BANK_CONFIRM_REQUIRED");
    expect(error.field).toBe("bsb");
  });

  it("refuses when the second BSB entry differs by one digit", () => {
    const error = refusal(() =>
      planBankWrite({
        submitted: { bsb: "062245", accountNumber: "10614398" },
        confirmation: { bsb: "062225", accountNumber: "10614398" },
        formRecord: null,
      }),
    );
    expect(error.code).toBe("BANK_CONFIRM_MISMATCH");
    expect(error.field).toBe("bsb");
  });

  it("refuses when the second account number entry differs", () => {
    const error = refusal(() =>
      planBankWrite({
        submitted: { bsb: "062245", accountNumber: "10614398" },
        confirmation: { bsb: "062245", accountNumber: "10614389" },
        formRecord: null,
      }),
    );
    expect(error.code).toBe("BANK_CONFIRM_MISMATCH");
    expect(error.field).toBe("accountNumber");
  });

  it("needs both numbers typed twice even when only one changed", () => {
    const error = refusal(() =>
      planBankWrite({ submitted: { ...onFile, bsb: "062245" }, confirmation: { bsb: "062245" }, formRecord: onFile }),
    );
    expect(error.code).toBe("BANK_CONFIRM_REQUIRED");
    expect(error.field).toBe("accountNumber");
  });

  it("writes both records, digits only, when both entries agree", () => {
    expect(
      planBankWrite({
        submitted: { bsb: "062-245", accountNumber: "1061 4398" },
        confirmation: { bsb: "062245", accountNumber: "10614398" },
        formRecord: onFile,
      }),
    ).toEqual({ action: "write-both", numbers: { bsb: "062245", accountNumber: "10614398" } });
  });

  it("treats untouched numbers typed twice as a deliberate re-entry", () => {
    expect(planBankWrite({ submitted: onFile, confirmation: onFile, formRecord: onFile }).action).toBe("write-both");
  });

  it("refuses a BSB that is not six digits and an account number out of range", () => {
    expect(refusal(() => planBankWrite({ submitted: { bsb: "06224", accountNumber: "10614398" }, confirmation: null, formRecord: null })).code).toBe("BANK_FORMAT");
    expect(refusal(() => planBankWrite({ submitted: { bsb: "062245", accountNumber: "12345" }, confirmation: null, formRecord: null })).field).toBe("accountNumber");
  });

  it("lets the numbers be cleared without a second entry", () => {
    expect(planBankWrite({ submitted: { bsb: "", accountNumber: "" }, confirmation: null, formRecord: onFile })).toEqual({
      action: "write-both",
      numbers: { bsb: "", accountNumber: "" },
    });
  });
});

describe("compareBankRecords", () => {
  it("names the field that differs", () => {
    const comparison = compareBankRecords(onFile, { bsb: "062-245", accountNumber: "10614398" });
    expect(comparison).toEqual({ state: "differs", fields: ["BSB"] });
    expect(bankMismatchMessage(comparison)).toBe("The BSB is different in the two bank records.");
  });

  it("ignores spacing and dashes", () => {
    expect(compareBankRecords(onFile, { bsb: "062-225", accountNumber: "1061 4398" })).toEqual({ state: "match" });
  });

  it("does not call one filled record a conflict, and says which holds the numbers", () => {
    expect(compareBankRecords(onFile, null)).toEqual({ state: "one-record", holder: "payroll" });
    expect(compareBankRecords(null, onFile)).toEqual({ state: "one-record", holder: "profile" });
    expect(compareBankRecords(null, { bsb: "", accountNumber: "" })).toEqual({ state: "none" });
    expect(bankMismatchMessage(compareBankRecords(onFile, null))).toBeNull();
  });

  it("names both fields when both differ", () => {
    expect(bankMismatchMessage(compareBankRecords(onFile, { bsb: "062245", accountNumber: "1" }))).toBe(
      "The BSB and account number are different in the two bank records.",
    );
  });
});

describe("what the form shows", () => {
  it("asks for nothing while the numbers are untouched", () => {
    const draft = emptyBankNumberDraft(onFile);
    expect(bankNumbersChanged(draft, onFile)).toBe(false);
    expect(bankNumberProblems(draft, onFile)).toEqual({});
    expect(bankConfirmationPayload(draft, onFile)).toBeUndefined();
  });

  it("asks for the second entry once a number changes, and flags a different one", () => {
    const draft = { ...emptyBankNumberDraft(onFile), bsb: "062245" };
    expect(bankNumberProblems(draft, onFile)).toEqual({
      bsbConfirm: "Type the BSB again.",
      accountNumberConfirm: "Type the account number again.",
    });
    expect(bankNumberProblems({ ...draft, bsbConfirm: "062225", accountNumberConfirm: "10614398" }, onFile)).toEqual({
      bsbConfirm: "This is different from the BSB above. Check both.",
    });
    expect(bankNumberProblems({ ...draft, bsbConfirm: "062245", accountNumberConfirm: "10614398" }, onFile)).toEqual({});
  });

  it("asks for the second entry when the two records disagree, even untouched", () => {
    const draft = emptyBankNumberDraft(onFile);
    expect(bankNumbersChanged(draft, onFile, true)).toBe(true);
    expect(Object.keys(bankNumberProblems(draft, onFile, true))).toEqual(["bsbConfirm", "accountNumberConfirm"]);
  });

  it("formats a six digit BSB and leaves anything else as typed", () => {
    expect(formatBsb("062245")).toBe("062-245");
    expect(formatBsb("0622")).toBe("0622");
  });
});

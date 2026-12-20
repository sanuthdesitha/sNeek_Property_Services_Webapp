/**
 * Bank details rules shared by every screen that saves them. Pure.
 *
 * A person's bank details live in two records: the User row (pay runs, ABA
 * files and cleaner invoices read this) and the extended profile (onboarding
 * and the office account editor read this). They were once saved separately,
 * so a typing slip in one left the two disagreeing with nothing to notice it.
 *
 * The rules here: a save that changes a BSB or account number needs the number
 * typed twice, a confirmed save writes both records, and a save that leaves
 * the numbers alone never copies one record over the other.
 */

export type BankNumbers = { bsb: string; accountNumber: string };

export type BankEntry = BankNumbers & {
  accountName: string;
  /** Null when the form has no bank name field: the saved name is kept. */
  bankName: string | null;
};

export type BankConfirmation = { bsb?: string | null; accountNumber?: string | null };

export type BankWriteCode = "BANK_FORMAT" | "BANK_CONFIRM_REQUIRED" | "BANK_CONFIRM_MISMATCH";

export class BankDetailsError extends Error {
  constructor(
    message: string,
    public readonly code: BankWriteCode,
    public readonly field: "bsb" | "accountNumber",
  ) {
    super(message);
    this.name = "BankDetailsError";
  }
}

export type BankWritePlan =
  /** Numbers typed twice and equal: write both records. */
  | { action: "write-both"; numbers: BankNumbers }
  /** Numbers untouched: the bank numbers of both records stay as they are. */
  | { action: "leave-numbers" };

export function digitsOnly(value: string | null | undefined): string {
  return String(value ?? "").replace(/\D/g, "");
}

/** "062245" as "062-245"; anything that is not six digits is returned as typed. */
export function formatBsb(value: string | null | undefined): string {
  const digits = digitsOnly(value);
  return digits.length === 6 ? `${digits.slice(0, 3)}-${digits.slice(3)}` : String(value ?? "").trim();
}

export function bsbProblem(value: string): string | null {
  const digits = digitsOnly(value);
  if (!digits) return null;
  return digits.length === 6 ? null : "BSB must be exactly 6 digits.";
}

export function accountNumberProblem(value: string): string | null {
  const digits = digitsOnly(value);
  if (!digits) return null;
  return digits.length >= 6 && digits.length <= 10 ? null : "Account number must be 6 to 10 digits.";
}

/**
 * Decides what a save may do with the bank numbers.
 *
 * `formRecord` is the record the form was filled from, so "unchanged" means
 * the person did not touch the numbers on this screen.
 */
export function planBankWrite(input: {
  submitted: BankNumbers;
  confirmation: BankConfirmation | null | undefined;
  formRecord: BankNumbers | null;
}): BankWritePlan {
  const bsb = digitsOnly(input.submitted.bsb);
  const accountNumber = digitsOnly(input.submitted.accountNumber);
  const confirmBsb = digitsOnly(input.confirmation?.bsb);
  const confirmAccount = digitsOnly(input.confirmation?.accountNumber);

  const bsbChanged = bsb !== digitsOnly(input.formRecord?.bsb);
  const accountChanged = accountNumber !== digitsOnly(input.formRecord?.accountNumber);
  const confirmationGiven = Boolean(confirmBsb || confirmAccount);
  if (!bsbChanged && !accountChanged && !confirmationGiven) return { action: "leave-numbers" };

  const bsbFormat = bsbProblem(bsb);
  if (bsbFormat) throw new BankDetailsError(bsbFormat, "BANK_FORMAT", "bsb");
  const accountFormat = accountNumberProblem(accountNumber);
  if (accountFormat) throw new BankDetailsError(accountFormat, "BANK_FORMAT", "accountNumber");

  // Clearing a number needs no second entry: there is nothing to mistype.
  if (bsb && !confirmBsb) {
    throw new BankDetailsError("Type the BSB a second time to confirm it.", "BANK_CONFIRM_REQUIRED", "bsb");
  }
  if (bsb && confirmBsb !== bsb) {
    throw new BankDetailsError("The two BSB entries are different. Check both.", "BANK_CONFIRM_MISMATCH", "bsb");
  }
  if (accountNumber && !confirmAccount) {
    throw new BankDetailsError("Type the account number a second time to confirm it.", "BANK_CONFIRM_REQUIRED", "accountNumber");
  }
  if (accountNumber && confirmAccount !== accountNumber) {
    throw new BankDetailsError("The two account number entries are different. Check both.", "BANK_CONFIRM_MISMATCH", "accountNumber");
  }
  return { action: "write-both", numbers: { bsb, accountNumber } };
}

export type BankRecordField = "BSB" | "account number";

export type BankRecordComparison =
  | { state: "none" }
  | { state: "match" }
  /** Only one record holds numbers. Not a conflict, but nothing confirms it. */
  | { state: "one-record"; holder: "payroll" | "profile" }
  | { state: "differs"; fields: BankRecordField[] };

/** Compares the pay record (User row) with the profile record. */
export function compareBankRecords(payroll: BankNumbers | null, profile: BankNumbers | null): BankRecordComparison {
  const pay = { bsb: digitsOnly(payroll?.bsb), accountNumber: digitsOnly(payroll?.accountNumber) };
  const prof = { bsb: digitsOnly(profile?.bsb), accountNumber: digitsOnly(profile?.accountNumber) };
  const payHas = Boolean(pay.bsb || pay.accountNumber);
  const profHas = Boolean(prof.bsb || prof.accountNumber);
  if (!payHas && !profHas) return { state: "none" };
  if (payHas !== profHas) return { state: "one-record", holder: payHas ? "payroll" : "profile" };
  const fields: BankRecordField[] = [];
  if (pay.bsb !== prof.bsb) fields.push("BSB");
  if (pay.accountNumber !== prof.accountNumber) fields.push("account number");
  return fields.length ? { state: "differs", fields } : { state: "match" };
}

/** One sentence for a person-facing or office-facing warning; null when the records agree. */
export function bankMismatchMessage(comparison: BankRecordComparison): string | null {
  if (comparison.state !== "differs") return null;
  return `The ${comparison.fields.join(" and ")} ${comparison.fields.length > 1 ? "are" : "is"} different in the two bank records.`;
}

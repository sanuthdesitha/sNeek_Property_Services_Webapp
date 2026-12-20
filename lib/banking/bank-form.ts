/**
 * What a bank details form shows while someone types. Pure and client-safe.
 * The server applies the same rules again (planBankWrite); these only let the
 * screen say so before the save.
 */
import { accountNumberProblem, bsbProblem, digitsOnly, type BankNumbers } from "./bank-details";

export type BankNumberDraft = {
  bsb: string;
  bsbConfirm: string;
  accountNumber: string;
  accountNumberConfirm: string;
};

export type BankNumberProblems = Partial<Record<keyof BankNumberDraft, string>>;

export function emptyBankNumberDraft(saved: BankNumbers | null): BankNumberDraft {
  return { bsb: saved?.bsb ?? "", bsbConfirm: "", accountNumber: saved?.accountNumber ?? "", accountNumberConfirm: "" };
}

/** True when the numbers differ from what the form was filled with, or the server asked for a second entry. */
export function bankNumbersChanged(draft: BankNumberDraft, saved: BankNumbers | null, forced = false): boolean {
  if (forced || draft.bsbConfirm.trim() || draft.accountNumberConfirm.trim()) return true;
  return (
    digitsOnly(draft.bsb) !== digitsOnly(saved?.bsb) ||
    digitsOnly(draft.accountNumber) !== digitsOnly(saved?.accountNumber)
  );
}

/** Problems to show under each field. An empty object means the numbers may be saved. */
export function bankNumberProblems(draft: BankNumberDraft, saved: BankNumbers | null, forced = false): BankNumberProblems {
  if (!bankNumbersChanged(draft, saved, forced)) return {};
  const problems: BankNumberProblems = {};
  const bsb = digitsOnly(draft.bsb);
  const account = digitsOnly(draft.accountNumber);
  const bsbFormat = bsbProblem(bsb);
  const accountFormat = accountNumberProblem(account);
  if (bsbFormat) problems.bsb = bsbFormat;
  if (accountFormat) problems.accountNumber = accountFormat;
  if (bsb && !bsbFormat) {
    const again = digitsOnly(draft.bsbConfirm);
    if (!again) problems.bsbConfirm = "Type the BSB again.";
    else if (again !== bsb) problems.bsbConfirm = "This is different from the BSB above. Check both.";
  }
  if (account && !accountFormat) {
    const again = digitsOnly(draft.accountNumberConfirm);
    if (!again) problems.accountNumberConfirm = "Type the account number again.";
    else if (again !== account) problems.accountNumberConfirm = "This is different from the account number above. Check both.";
  }
  return problems;
}

/** The confirmation fields to send with a save; undefined when the numbers were not touched. */
export function bankConfirmationPayload(draft: BankNumberDraft, saved: BankNumbers | null, forced = false) {
  if (!bankNumbersChanged(draft, saved, forced)) return undefined;
  return { bsbConfirm: draft.bsbConfirm.trim(), accountNumberConfirm: draft.accountNumberConfirm.trim() };
}

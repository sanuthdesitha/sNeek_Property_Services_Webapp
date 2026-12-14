/**
 * Bank account numbers are shown in full to administrators only (security
 * review 2026-12-14). Everyone else who may open an account sees the last
 * three digits, enough to tell accounts apart. Pure.
 */
import type { PayrollIdentity } from "./person-types";

export const MASKED_ACCOUNT_PREFIX = "•••";

export function maskAccountNumber(value: string | null | undefined): string {
  const digits = String(value ?? "").trim();
  if (!digits) return "";
  return `${MASKED_ACCOUNT_PREFIX}${digits.slice(-3)}`;
}

type WithAccountNumber = { accountNumber: string };

export function maskBankDetails<T extends WithAccountNumber>(bank: T | null | undefined): T | null {
  if (!bank) return null;
  return { ...bank, accountNumber: maskAccountNumber(bank.accountNumber) };
}

/** A display line such as "J Citizen · BSB 062-000 · Acc 12345678" with the account number masked. */
export function maskBankLine(line: string | null): string | null {
  if (!line) return line;
  return line.replace(/Acc (\S+)/g, (_match, number: string) => `Acc ${maskAccountNumber(number)}`);
}

export function maskPayrollIdentity(identity: PayrollIdentity): PayrollIdentity {
  return {
    editable: { ...identity.editable, bankDetails: maskBankDetails(identity.editable.bankDetails) },
    display: {
      ...identity.display,
      bankLine: maskBankLine(identity.display.bankLine),
      profileBankLine: maskBankLine(identity.display.profileBankLine),
    },
  };
}

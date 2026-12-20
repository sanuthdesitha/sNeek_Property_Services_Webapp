/**
 * Writes and reads the two bank records together (see bank-details.ts).
 */
import { Role } from "@prisma/client";
import { db } from "@/lib/db";
import { getUserExtendedProfile, getUserExtendedProfiles, upsertUserExtendedProfile } from "@/lib/accounts/user-details";
import { bankMismatchMessage, compareBankRecords, digitsOnly, type BankEntry, type BankRecordField } from "./bank-details";

function lastDigits(value: string): string {
  return value ? `…${value.slice(-3)}` : "empty";
}

/**
 * Saves confirmed bank details to the pay record and the profile record.
 * The audit entry holds the last three digits only.
 */
export async function writeBothBankRecords(input: { userId: string; actorUserId: string; entry: BankEntry; source: string }) {
  const bsb = digitsOnly(input.entry.bsb);
  const accountNumber = digitsOnly(input.entry.accountNumber);
  const accountName = input.entry.accountName.trim();
  const [before, extended] = await Promise.all([
    db.user.findUnique({ where: { id: input.userId }, select: { bankBsb: true, bankAccountNumber: true } }),
    getUserExtendedProfile(input.userId),
  ]);
  await db.user.update({
    where: { id: input.userId },
    data: { bankBsb: bsb || null, bankAccountNumber: accountNumber || null, bankAccountName: accountName || null },
  });
  await upsertUserExtendedProfile(input.userId, {
    bankDetails: {
      accountName,
      bankName: input.entry.bankName ?? extended?.bankDetails?.bankName ?? "",
      bsb,
      accountNumber,
    },
  });
  await db.auditLog.create({
    data: {
      userId: input.actorUserId,
      action: "UPDATE_BANK_DETAILS",
      entity: "User",
      entityId: input.userId,
      before: {
        payrollBsb: lastDigits(digitsOnly(before?.bankBsb)),
        payrollAccount: lastDigits(digitsOnly(before?.bankAccountNumber)),
        profileBsb: lastDigits(digitsOnly(extended?.bankDetails?.bsb)),
        profileAccount: lastDigits(digitsOnly(extended?.bankDetails?.accountNumber)),
      },
      after: { bsb: lastDigits(bsb), account: lastDigits(accountNumber), source: input.source, typedTwice: true },
    },
  });
}

/** A sentence when this person's two bank records disagree; null when they agree. */
export async function ownBankMismatch(userId: string): Promise<string | null> {
  const [user, extended] = await Promise.all([
    db.user.findUnique({ where: { id: userId }, select: { bankBsb: true, bankAccountNumber: true } }),
    getUserExtendedProfile(userId),
  ]);
  return bankMismatchMessage(
    compareBankRecords(
      { bsb: user?.bankBsb ?? "", accountNumber: user?.bankAccountNumber ?? "" },
      extended?.bankDetails ?? null,
    ),
  );
}

export type BankMismatchRow = { userId: string; name: string; role: Role; fields: BankRecordField[] };

/** Active people who are paid, whose two bank records disagree. */
export async function listBankRecordMismatches(): Promise<BankMismatchRow[]> {
  const users = await db.user.findMany({
    where: { isActive: true, role: { in: [Role.CLEANER, Role.LAUNDRY, Role.QA_INSPECTOR, Role.MAINTENANCE] } },
    select: { id: true, name: true, email: true, role: true, bankBsb: true, bankAccountNumber: true },
    orderBy: { name: "asc" },
  });
  const extended = await getUserExtendedProfiles(users.map((user) => user.id));
  const rows: BankMismatchRow[] = [];
  for (const user of users) {
    const comparison = compareBankRecords(
      { bsb: user.bankBsb ?? "", accountNumber: user.bankAccountNumber ?? "" },
      extended.get(user.id)?.bankDetails ?? null,
    );
    if (comparison.state === "differs") {
      rows.push({ userId: user.id, name: user.name || user.email || "Unnamed", role: user.role, fields: comparison.fields });
    }
  }
  return rows;
}

/**
 * When only one of the two records holds bank numbers, copies them to the
 * empty one. Nothing is overwritten: a record that already has numbers is
 * never changed here, so two records that disagree stay flagged.
 */
export async function fillEmptyBankRecord(input: { userId: string; actorUserId: string; source: string }): Promise<boolean> {
  const [user, extended] = await Promise.all([
    db.user.findUnique({ where: { id: input.userId }, select: { bankBsb: true, bankAccountNumber: true, bankAccountName: true } }),
    getUserExtendedProfile(input.userId),
  ]);
  if (!user) return false;
  const comparison = compareBankRecords(
    { bsb: user.bankBsb ?? "", accountNumber: user.bankAccountNumber ?? "" },
    extended?.bankDetails ?? null,
  );
  if (comparison.state !== "one-record") return false;
  if (comparison.holder === "profile" && extended?.bankDetails) {
    const bank = extended.bankDetails;
    await db.user.update({
      where: { id: input.userId },
      data: {
        bankBsb: digitsOnly(bank.bsb) || null,
        bankAccountNumber: digitsOnly(bank.accountNumber) || null,
        bankAccountName: user.bankAccountName || bank.accountName || null,
      },
    });
  } else {
    await upsertUserExtendedProfile(input.userId, {
      bankDetails: {
        accountName: extended?.bankDetails?.accountName || user.bankAccountName || "",
        bankName: extended?.bankDetails?.bankName ?? "",
        bsb: digitsOnly(user.bankBsb),
        accountNumber: digitsOnly(user.bankAccountNumber),
      },
    });
  }
  await db.auditLog.create({
    data: {
      userId: input.actorUserId,
      action: "FILL_EMPTY_BANK_RECORD",
      entity: "User",
      entityId: input.userId,
      after: { copiedFrom: comparison.holder, source: input.source },
    },
  });
  return true;
}

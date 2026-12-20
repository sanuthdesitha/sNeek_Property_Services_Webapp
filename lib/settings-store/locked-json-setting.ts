/**
 * One AppSetting row that holds a whole list as JSON (extended profiles, sign-in
 * state) is rewritten on every save. Read, change and write therefore have to
 * happen as one step: two saves at the same moment would otherwise both start
 * from the same copy and the second write would drop the first one's change.
 *
 * `updateJsonSetting` takes a transaction-scoped advisory lock named after the
 * key, so saves to the same row queue up, then reads the row and writes it
 * back inside that transaction. Reads elsewhere are not blocked.
 */
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";

/** Long enough for a burst of saves to queue behind one another. */
const LOCK_OPTIONS = {
  isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
  maxWait: 15_000,
  timeout: 20_000,
} as const;

export type JsonSettingChange<Store, Result> = { store: Store; result: Result };

export async function updateJsonSetting<Store, Result>(
  key: string,
  parse: (value: unknown) => Store,
  change: (current: Store) => JsonSettingChange<Store, Result>,
): Promise<Result> {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`app-setting:${key}`}))`;
    const row = await tx.appSetting.findUnique({ where: { key } });
    const { store, result } = change(parse(row?.value));
    const value = store as unknown as Prisma.InputJsonValue;
    await tx.appSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
    return result;
  }, LOCK_OPTIONS);
}

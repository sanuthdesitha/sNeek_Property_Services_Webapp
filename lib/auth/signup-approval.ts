import "server-only";
import { db } from "@/lib/db";

/**
 * Owner decision 2026-12-14: a self-registered account waits for office
 * approval. Confirming the emailed code proves the address; the account stays
 * switched off until an administrator switches it on in People, which sends
 * the welcome email. One AppSetting row per waiting account.
 */
const KEY_PREFIX = "signup-awaiting-approval:";

/**
 * Why the account waits. A self-registration (the default, and every row
 * written before the source was recorded) gets the welcome email when it is
 * switched on. A maintenance worker a client added (security review
 * 2026-12-14, owner decision "new ones wait for office approval") has no
 * password yet, so switching it on sends the set-password invitation instead
 * (lib/auth/approval-follow-up.ts).
 */
export type AwaitingApprovalSource = "SELF_REGISTRATION" | "CLIENT_MAINTENANCE_WORKER";

export type AwaitingApproval = {
  since: string;
  source?: AwaitingApprovalSource;
  /** CLIENT_MAINTENANCE_WORKER: the client whose worker this is, and who added it. */
  clientId?: string;
  requestedById?: string;
  workerId?: string;
};

export type AwaitingApprovalDetails = Omit<AwaitingApproval, "since">;

function keyFor(userId: string): string {
  return `${KEY_PREFIX}${userId}`;
}

/** The AppSetting key marking `userId` as waiting (for reads inside a caller's transaction). */
export function awaitingApprovalKey(userId: string): string {
  return keyFor(userId);
}

export async function markAwaitingApproval(
  userId: string,
  now: Date = new Date(),
  details: AwaitingApprovalDetails = {},
): Promise<void> {
  const value: AwaitingApproval = { since: now.toISOString(), ...details };
  // A call without a source (a sign-up code confirmed) never overwrites a more
  // specific waiting record: a client's maintenance worker who confirms a
  // sign-up code for their address still gets the invitation when approved.
  const keepExisting = details.source === undefined;
  await db.appSetting.upsert({
    where: { key: keyFor(userId) },
    create: { key: keyFor(userId), value },
    update: keepExisting ? {} : { value },
  });
}

function readText(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** The waiting record, or null when the account is not waiting. */
export function parseAwaitingApproval(value: unknown): AwaitingApproval | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const since = readText(record, "since");
  if (!since) return null;
  const source = record.source === "CLIENT_MAINTENANCE_WORKER" ? "CLIENT_MAINTENANCE_WORKER" : "SELF_REGISTRATION";
  return {
    since,
    source,
    clientId: readText(record, "clientId"),
    requestedById: readText(record, "requestedById"),
    workerId: readText(record, "workerId"),
  };
}

export async function readAwaitingApproval(userId: string): Promise<AwaitingApproval | null> {
  const row = await db.appSetting.findUnique({ where: { key: keyFor(userId) }, select: { value: true } });
  return row ? parseAwaitingApproval(row.value) ?? { since: "", source: "SELF_REGISTRATION" } : null;
}

/** The accounts in `userIds` that are waiting, keyed by user id (one query). */
export async function readAwaitingApprovals(userIds: readonly string[]): Promise<Map<string, AwaitingApproval>> {
  const waiting = new Map<string, AwaitingApproval>();
  if (userIds.length === 0) return waiting;
  const rows = await db.appSetting.findMany({
    where: { key: { in: userIds.map(keyFor) } },
    select: { key: true, value: true },
  });
  for (const row of rows) {
    const userId = row.key.slice(KEY_PREFIX.length);
    waiting.set(userId, parseAwaitingApproval(row.value) ?? { since: "", source: "SELF_REGISTRATION" });
  }
  return waiting;
}

export async function isAwaitingApproval(userId: string): Promise<boolean> {
  const row = await db.appSetting.findUnique({ where: { key: keyFor(userId) }, select: { key: true } });
  return Boolean(row);
}

/** Ends the wait; true when the account was waiting (so the caller sends the welcome email once). */
export async function clearAwaitingApproval(userId: string): Promise<boolean> {
  const removed = await db.appSetting.deleteMany({ where: { key: keyFor(userId) } });
  return removed.count > 0;
}

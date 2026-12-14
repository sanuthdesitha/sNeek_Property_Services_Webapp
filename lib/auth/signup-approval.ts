import "server-only";
import { db } from "@/lib/db";

/**
 * Owner decision 2026-12-14: a self-registered account waits for office
 * approval. Confirming the emailed code proves the address; the account stays
 * switched off until an administrator switches it on in People, which sends
 * the welcome email. One AppSetting row per waiting account.
 */
const KEY_PREFIX = "signup-awaiting-approval:";

export type AwaitingApproval = { since: string };

function keyFor(userId: string): string {
  return `${KEY_PREFIX}${userId}`;
}

export async function markAwaitingApproval(userId: string, now: Date = new Date()): Promise<void> {
  const value: AwaitingApproval = { since: now.toISOString() };
  await db.appSetting.upsert({ where: { key: keyFor(userId) }, create: { key: keyFor(userId), value }, update: { value } });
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

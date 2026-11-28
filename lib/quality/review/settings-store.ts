import "server-only";
/**
 * Review flag thresholds (AppSetting `reviewFlagSettings`): read for every
 * list read, saved by ADMIN only (the route checks the live role), audited
 * with the actual actor. A value that cannot be read gives the defaults and
 * is reported as unreadable.
 */
import type { Prisma, Role } from "@prisma/client";
import { db } from "@/lib/db";
import { REVIEW_FLAG_SETTINGS_KEY, parseReviewFlagSettings, type ReviewFlagSettings, type ReviewFlagSettingsRead } from "./settings";

export async function loadReviewFlagSettings(): Promise<ReviewFlagSettingsRead> {
  try {
    const row = await db.appSetting.findUnique({ where: { key: REVIEW_FLAG_SETTINGS_KEY } });
    return parseReviewFlagSettings(row?.value ?? null);
  } catch (error) {
    console.error("[review-flags] thresholds could not be read; defaults used", error);
    return parseReviewFlagSettings("unreadable");
  }
}

export async function saveReviewFlagSettings(actor: { id: string; role: Role }, settings: ReviewFlagSettings, now = new Date()): Promise<ReviewFlagSettingsRead> {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"review-flag-settings"}))`;
    const row = await tx.appSetting.findUnique({ where: { key: REVIEW_FLAG_SETTINGS_KEY } });
    const before = parseReviewFlagSettings(row?.value ?? null);
    const value = { settings, changedAt: now.toISOString(), changedById: actor.id } as unknown as Prisma.InputJsonValue;
    await tx.appSetting.upsert({ where: { key: REVIEW_FLAG_SETTINGS_KEY }, create: { key: REVIEW_FLAG_SETTINGS_KEY, value }, update: { value } });
    await tx.auditLog.create({
      data: {
        userId: actor.id,
        action: "REVIEW_FLAG_SETTINGS_CHANGED",
        entity: "AppSetting",
        entityId: REVIEW_FLAG_SETTINGS_KEY,
        before: { readable: before.readable, settings: before.settings } as unknown as Prisma.InputJsonValue,
        after: { settings, actorRole: actor.role } as unknown as Prisma.InputJsonValue,
      },
    });
    return parseReviewFlagSettings(value);
  });
}

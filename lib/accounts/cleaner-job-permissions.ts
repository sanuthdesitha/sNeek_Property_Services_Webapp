import "server-only";
/**
 * Read and change one cleaner's job form permissions (2026-12-18). A change
 * edits only that cleaner's entry, inside the settings write lock, so it never
 * overwrites a list someone else saved meanwhile.
 */
import { Role } from "@prisma/client";
import { db } from "@/lib/db";
import { getAppSettings, saveAppSettings, type AppSettings } from "@/lib/settings";
import {
  cleanerJobPermissionState,
  withCleaner,
  type CleanerJobPermissionKey,
  type CleanerJobPermissionState,
} from "./cleaner-job-permission-types";

export class CleanerJobPermissionError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function listsOf(settings: AppSettings) {
  return {
    selectAllAllowedCleanerIds: settings.selectAllAllowedCleanerIds,
    clockOutWithoutFormAllowedCleanerIds: settings.clockOutWithoutFormAllowedCleanerIds,
    noPhotoExemptCleanerIds: settings.noPhotoExemptCleanerIds,
  };
}

async function requireCleaner(userId: string) {
  const user = await db.user.findUnique({ where: { id: userId }, select: { id: true, role: true } });
  if (!user) throw new CleanerJobPermissionError(404, "This account no longer exists.");
  if (user.role !== Role.CLEANER) throw new CleanerJobPermissionError(409, "Job form permissions apply to cleaners only.");
}

export async function readCleanerJobPermissions(userId: string): Promise<CleanerJobPermissionState> {
  await requireCleaner(userId);
  return cleanerJobPermissionState(listsOf(await getAppSettings()), userId);
}

export async function setCleanerJobPermission(input: {
  userId: string;
  permission: CleanerJobPermissionKey;
  allowed: boolean;
  actorUserId: string;
  ipAddress: string | null;
}): Promise<CleanerJobPermissionState> {
  await requireCleaner(input.userId);
  let before: string[] = [];
  const saved = await saveAppSettings((current) => {
    before = [...current[input.permission]];
    return { [input.permission]: withCleaner(current[input.permission], input.userId, input.allowed) } as Partial<AppSettings>;
  });
  await db.auditLog.create({
    data: {
      userId: input.actorUserId,
      action: "SETTINGS_UPDATE",
      entity: "AppSettings",
      entityId: "app",
      before: { [input.permission]: before } as never,
      after: { [input.permission]: saved[input.permission], cleanerId: input.userId, allowed: input.allowed } as never,
      ipAddress: input.ipAddress,
    },
  });
  return cleanerJobPermissionState(listsOf(saved), input.userId);
}

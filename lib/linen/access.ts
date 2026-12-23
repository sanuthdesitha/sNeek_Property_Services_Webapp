import "server-only";
import { Role } from "@prisma/client";
import { getOpsAccess } from "@/lib/rbac/ops-access";

type LinenOfficeUser = { id: string; role: Role | string; heldRoles?: (Role | string)[] };

export type LinenOfficeAccess = { canRead: boolean; canChange: boolean };

/**
 * What an office account may do with linen. An administrator may do
 * everything. An operations manager follows their Laundry level: "view"
 * reads, "manage" also changes beds, methods and write-offs. Rechecked in
 * each route, not only in the request guard.
 */
export async function linenOfficeAccess(user: LinenOfficeUser): Promise<LinenOfficeAccess> {
  if (user.role === Role.ADMIN) return { canRead: true, canChange: true };
  if (user.role !== Role.OPS_MANAGER) return { canRead: false, canChange: false };
  const levels = await getOpsAccess({ id: user.id, role: String(user.role), heldRoles: (user.heldRoles ?? [user.role]).map(String) });
  if (levels === null) return { canRead: true, canChange: true };
  return { canRead: levels.laundry === "read" || levels.laundry === "manage", canChange: levels.laundry === "manage" };
}

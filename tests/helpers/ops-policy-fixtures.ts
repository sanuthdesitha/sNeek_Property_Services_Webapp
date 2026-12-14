import type { OpsPolicy } from "@/lib/rbac/ops-policy";

/**
 * A pack policy in which every operations manager is assigned the built-in
 * "Manage every area" preset. Since 2026-12-14 a manager with no assignment
 * has no access, so route tests that only care about a manager's area levels
 * (supplied by their own getOpsAccess mock) use this instead of an empty
 * policy. Any user id reads as assigned.
 */
export function managersAtManagePolicy(): OpsPolicy {
  const assignment = { presetId: "existing", overrides: {} };
  const assignments = new Proxy({} as OpsPolicy["assignments"], {
    get: (_target, key) => (typeof key === "string" ? assignment : undefined),
    has: () => true,
  });
  return { revision: 0, presets: [], assignments };
}

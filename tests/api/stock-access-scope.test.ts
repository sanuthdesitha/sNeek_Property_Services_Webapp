// @vitest-environment node
/**
 * Security review 2026-12-14:
 *  - the shopping (low-stock) list is scoped to a cleaner's assigned
 *    properties and a laundry user's visible properties; office sees all;
 *  - laundry/options gives supplier cost to office roles only;
 *  - only ADMIN, or an OPS_MANAGER with the inventory pack at manage, writes
 *    scan-flow stock directly.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const m = vi.hoisted(() => ({
  role: vi.fn(),
  rows: vi.fn(),
  cleanerProperties: vi.fn(),
  laundryProperties: vi.fn(),
  opsAccess: vi.fn(),
  suppliers: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({ requireRole: m.role }));
vi.mock("@/lib/inventory/shopping-list-report", () => ({
  getShoppingListRows: m.rows,
  consolidateShoppingListRows: (rows: unknown[]) => ({ rows }),
}));
vi.mock("@/lib/inventory/cleaner-scope", () => ({ accessiblePropertiesForCleaner: m.cleanerProperties }));
vi.mock("@/lib/laundry/teams", () => ({
  getVisibleLaundryPropertyIds: m.laundryProperties,
  isLaundryOfficeRole: (role: string) => role === "ADMIN" || role === "OPS_MANAGER",
}));
vi.mock("@/lib/rbac/ops-access", () => ({ getOpsAccess: m.opsAccess }));
vi.mock("@/lib/db", () => ({ db: { laundrySupplier: { findMany: m.suppliers } } }));
vi.mock("@/lib/settings", () => ({
  getAppSettings: async () => ({
    laundryBagLocationOptions: [],
    laundryDropoffLocationOptions: [],
    laundryPortalVisibility: {},
    laundryOperations: {},
    companyName: "sNeek",
    logoUrl: null,
    timezone: "Australia/Sydney",
  }),
}));

import { GET as shoppingNeeds } from "@/app/api/inventory/shopping-needs/route";
import { GET as laundryOptions } from "@/app/api/laundry/options/route";
import { canApplyStockDirectly } from "@/lib/inventory/stock-scan-approval";

const get = (query = "") => new NextRequest(`http://localhost/api/inventory/shopping-needs${query}`);
const as = (role: string, id = "user-1") => m.role.mockResolvedValue({ user: { id, role, heldRoles: [role] } });

beforeEach(() => {
  vi.clearAllMocks();
  m.rows.mockResolvedValue([{ propertyId: "p1" }]);
});

describe("shopping-needs scope", () => {
  it("gives the office the whole business", async () => {
    as("ADMIN");
    const res = await shoppingNeeds(get());
    expect(res.status).toBe(200);
    expect(m.rows).toHaveBeenCalledWith(undefined);
  });

  it("limits a cleaner to the properties they are assigned to", async () => {
    as("CLEANER");
    m.cleanerProperties.mockResolvedValue([{ id: "p1" }, { id: "p2" }]);
    const res = await shoppingNeeds(get());
    expect(res.status).toBe(200);
    expect(m.cleanerProperties).toHaveBeenCalledWith("user-1");
    expect(m.rows).toHaveBeenCalledWith({ propertyIds: ["p1", "p2"] });
  });

  it("answers an empty list, never the business-wide one, when a cleaner has no properties", async () => {
    as("CLEANER");
    m.cleanerProperties.mockResolvedValue([]);
    const res = await shoppingNeeds(get());
    expect(await res.json()).toEqual({ rows: [] });
    expect(m.rows).not.toHaveBeenCalled();
  });

  it("refuses a property outside the caller's scope", async () => {
    as("CLEANER");
    m.cleanerProperties.mockResolvedValue([{ id: "p1" }]);
    const res = await shoppingNeeds(get("?propertyId=elsewhere"));
    expect(res.status).toBe(403);
    expect(m.rows).not.toHaveBeenCalled();
  });

  it("limits laundry to the properties their team serves", async () => {
    as("LAUNDRY", "driver");
    m.laundryProperties.mockResolvedValue(["p3"]);
    await shoppingNeeds(get("?propertyId=p3"));
    expect(m.laundryProperties).toHaveBeenCalledWith("driver");
    expect(m.rows).toHaveBeenCalledWith({ propertyIds: ["p3"] });
  });
});

describe("laundry/options supplier cost", () => {
  beforeEach(() => {
    m.suppliers.mockResolvedValue([{ id: "s1", name: "Suds", avgTurnaround: 2, pricePerKg: 4.5 }]);
  });

  it.each(["LAUNDRY", "CLEANER"])("does not send supplier cost to %s", async (role) => {
    as(role);
    const body = await (await laundryOptions()).json();
    expect(body.suppliers).toEqual([{ id: "s1", name: "Suds", avgTurnaround: 2 }]);
    expect(JSON.stringify(body)).not.toContain("pricePerKg");
  });

  it.each(["ADMIN", "OPS_MANAGER"])("sends supplier cost to %s", async (role) => {
    as(role);
    const body = await (await laundryOptions()).json();
    expect(body.suppliers[0]).toMatchObject({ pricePerKg: 4.5 });
  });
});

describe("who writes scan-flow stock directly", () => {
  it("is ADMIN, regardless of packs", async () => {
    await expect(canApplyStockDirectly({ id: "a", role: "ADMIN" })).resolves.toBe(true);
    expect(m.opsAccess).not.toHaveBeenCalled();
  });

  it("is an operations manager only with the inventory pack at manage", async () => {
    m.opsAccess.mockResolvedValueOnce({ inventory: "manage" });
    await expect(canApplyStockDirectly({ id: "o", role: "OPS_MANAGER" })).resolves.toBe(true);
    m.opsAccess.mockResolvedValueOnce({ inventory: "read" });
    await expect(canApplyStockDirectly({ id: "o", role: "OPS_MANAGER" })).resolves.toBe(false);
  });

  it.each(["CLEANER", "LAUNDRY", "CLIENT"])("is never %s", async (role) => {
    await expect(canApplyStockDirectly({ id: "c", role })).resolves.toBe(false);
  });
});

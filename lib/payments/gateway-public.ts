import type { Prisma } from "@prisma/client";

/**
 * The gateway fields an office screen may receive. `credentials` holds the
 * provider's secret keys and is never returned by an API (security review
 * 2026-12-14); `hasCredentials` says only whether any are stored.
 */
export const GATEWAY_PUBLIC_SELECT = {
  id: true,
  provider: true,
  status: true,
  label: true,
  priority: true,
  feeRate: true,
  fixedFee: true,
  surchargeEnabled: true,
  createdAt: true,
  updatedAt: true,
  credentials: true,
} satisfies Prisma.PaymentGatewaySelect;

type GatewayRow = Prisma.PaymentGatewayGetPayload<{ select: typeof GATEWAY_PUBLIC_SELECT }>;

export type PublicGateway = Omit<GatewayRow, "credentials"> & { hasCredentials: boolean };

function storedCredentialCount(credentials: Prisma.JsonValue): number {
  if (!credentials || typeof credentials !== "object" || Array.isArray(credentials)) return 0;
  return Object.values(credentials).filter((value) => value !== null && value !== "").length;
}

export function toPublicGateway(row: GatewayRow): PublicGateway {
  const { credentials, ...rest } = row;
  return { ...rest, hasCredentials: storedCredentialCount(credentials) > 0 };
}

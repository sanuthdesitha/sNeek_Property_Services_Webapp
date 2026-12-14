import { readIntegrationCredentials } from "@/lib/integrations/credentials-store";

export type XeroAppCredentials = { clientId: string; clientSecret: string };

/**
 * The Xero app's Client ID and Secret: Settings → Integrations first, then the
 * XERO_CLIENT_ID / XERO_CLIENT_SECRET environment fallback. Never logged.
 */
export async function getXeroCredentials(): Promise<XeroAppCredentials> {
  const creds = await readIntegrationCredentials();
  return {
    clientId: (typeof creds.xeroClientId === "string" ? creds.xeroClientId : "") || process.env.XERO_CLIENT_ID || "",
    clientSecret: (typeof creds.xeroClientSecret === "string" ? creds.xeroClientSecret : "") || process.env.XERO_CLIENT_SECRET || "",
  };
}

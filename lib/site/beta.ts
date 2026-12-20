/**
 * Beta site (brief feature 2, 2026-12-20): a separate deployment of the same
 * image with SNEEK_SITE_MODE=beta, on its own copy of the production data.
 *
 * On a beta site nothing leaves the system: email, SMS, web and mobile push,
 * the automation worker, and writes to Xero and Stripe are refused here in
 * code, whatever the copied settings or credentials say. A refusal is reported
 * as "not sent", never as success. The start-up guard that keeps a beta site
 * off the production database is scripts/beta/beta-site.cjs.
 *
 * The switch is an environment setting on purpose: the beta database is a copy
 * of production, so a switch stored in it would be copied too.
 */

export const BETA_NOT_SENT = "Not sent: this is the beta site, where email, SMS and push are switched off.";

export function isBetaSite(env: NodeJS.ProcessEnv = process.env): boolean {
  return String(env.SNEEK_SITE_MODE ?? "").trim().toLowerCase() === "beta";
}

export class BetaSiteBlockedError extends Error {
  readonly code = "BETA_SITE";
  constructor(what: string) {
    super(`${what} is switched off on the beta site.`);
    this.name = "BetaSiteBlockedError";
  }
}

/** Throws before any call to an outside service that would change real data. */
export function refuseOnBetaSite(what: string): void {
  if (isBetaSite()) throw new BetaSiteBlockedError(what);
}

// Beta site safety checks, shared by the start-up guard (scripts/run-next.cjs),
// the migration runner (scripts/migrate-once.sh), the beta refresh script and
// the tests. Plain CommonJS so it runs before anything is compiled.
//
// A beta site is a separate deployment of the same image with
// SNEEK_SITE_MODE=beta, its own database restored from the latest production
// backup, and every outbound channel switched off in code (lib/site/beta.ts).
//
// It refuses to start unless BOTH hold:
//  1. its database is not the production one: SNEEK_PRODUCTION_DATABASE_ID
//     ("host:port/database" of production) must be set and must differ from
//     DATABASE_URL's; and
//  2. its database carries the beta mark (AppSetting "siteEnvironment" with
//     mode "beta"), which only the refresh script writes, after a restore.
// Production never carries the mark, so a beta site pointed at production by
// mistake stops even if the identity setting is wrong.

const BETA_MARK_KEY = "siteEnvironment";

function isBetaMode(env) {
  return String((env || process.env).SNEEK_SITE_MODE || "").trim().toLowerCase() === "beta";
}

/** "host:port/database", lower-case, without credentials or options; null when unreadable. */
function databaseIdentity(value) {
  const text = String(value || "").trim();
  if (!text) return null;
  // Already an identity ("host:port/db" or "host/db").
  if (!/^[a-z]+:\/\//i.test(text)) {
    const match = /^([^/:\s]+)(?::(\d+))?\/([^/?\s]+)$/.exec(text);
    if (!match) return null;
    return `${match[1].toLowerCase()}:${match[2] || "5432"}/${match[3].toLowerCase()}`;
  }
  try {
    const url = new URL(text);
    if (!/^postgres(ql)?:$/.test(url.protocol)) return null;
    const database = decodeURIComponent(url.pathname.replace(/^\//, ""));
    if (!url.hostname || !database) return null;
    return `${url.hostname.toLowerCase()}:${url.port || "5432"}/${database.toLowerCase()}`;
  } catch {
    return null;
  }
}

/**
 * The identity part of the check (no database call). Returns null when it
 * passes, otherwise the reason to refuse.
 */
function identityRefusal(env, label = "DATABASE_URL") {
  const own = databaseIdentity(env.DATABASE_URL);
  if (!own) return `${label} is missing or is not a PostgreSQL address.`;
  const productionSetting = String(env.SNEEK_PRODUCTION_DATABASE_ID || "").trim();
  if (!productionSetting) {
    return "SNEEK_PRODUCTION_DATABASE_ID is not set, so it cannot be checked that this is not the production database. Set it to production's host:port/database.";
  }
  const production = databaseIdentity(productionSetting);
  if (!production) return "SNEEK_PRODUCTION_DATABASE_ID is not readable. Use host:port/database, for example db.example.com:5432/sneek.";
  if (own === production) return `${label} points at the production database (${production}).`;
  return null;
}

/** The last non-empty line of an error, so a database error reads as one sentence. */
function shortError(error) {
  const lines = String((error && error.message) || error || "").split("\n").map((line) => line.trim()).filter(Boolean);
  return lines.length > 0 ? lines[lines.length - 1] : "unknown error";
}

/** True when the stored mark says beta. */
function isBetaMark(value) {
  let parsed = value;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return false;
    }
  }
  return Boolean(parsed) && typeof parsed === "object" && parsed.mode === "beta";
}

/** Reads the beta mark with the generated Prisma client. Returns the stored value or null. */
async function readBetaMark(databaseUrl) {
  const { PrismaClient } = require("@prisma/client");
  const client = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  try {
    const rows = await client.$queryRawUnsafe('SELECT "value" FROM "AppSetting" WHERE "key" = $1', BETA_MARK_KEY);
    return rows.length > 0 ? rows[0].value : null;
  } finally {
    await client.$disconnect().catch(() => {});
  }
}

/**
 * The whole start-up check. Resolves to null when the site may start (always
 * for a non-beta site), otherwise to the reason it must not.
 */
async function betaStartRefusal(env, readMark = readBetaMark) {
  if (!isBetaMode(env)) return null;
  const refusal = identityRefusal(env);
  if (refusal) return refusal;
  let mark;
  try {
    mark = await readMark(env.DATABASE_URL);
  } catch (error) {
    return `The beta mark could not be read (${shortError(error)}). A beta site only starts on a database it can confirm is a beta copy.`;
  }
  if (!isBetaMark(mark)) {
    return "This database is not marked as a beta copy. Refresh it with `npm run beta:refresh` (it restores the latest backup and marks it).";
  }
  return null;
}

module.exports = { BETA_MARK_KEY, isBetaMode, databaseIdentity, identityRefusal, isBetaMark, readBetaMark, betaStartRefusal, shortError };

// `node scripts/beta/beta-site.cjs` runs the check and exits 1 on refusal.
if (require.main === module) {
  betaStartRefusal(process.env).then((reason) => {
    if (!reason) {
      if (isBetaMode(process.env)) console.log("[beta] Database confirmed as a beta copy.");
      process.exit(0);
    }
    console.error("");
    console.error("=".repeat(72));
    console.error("[beta] REFUSING TO START THE BETA SITE");
    console.error(reason);
    console.error("=".repeat(72));
    process.exit(1);
  });
}

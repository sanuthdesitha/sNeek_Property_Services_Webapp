// Refresh the beta site's database from the latest production backup
// (brief feature 2). Reads a backup folder and writes ONLY the beta database.
//
//   BETA_DATABASE_URL=postgresql://…/sneek_beta \
//   SNEEK_PRODUCTION_DATABASE_ID=prod-host:5432/sneek \
//   npm run beta:refresh -- --confirm [--backup-dir=backups/<folder>] [--first-time]
//
// Steps:
//  1. Refuses unless BETA_DATABASE_URL is set and is not production
//     (SNEEK_PRODUCTION_DATABASE_ID). DATABASE_URL is never used, so a shell
//     that still points at production cannot be restored over by mistake.
//  2. Refuses when the target already holds data but is not marked as a beta
//     copy (it may be some other database). --first-time allows an unmarked
//     target once, for the very first refresh.
//  3. Restores database.dump from the newest folder under backups/ (made by
//     `npm run backup:create`) or the folder given, with pg_restore.
//  4. Marks the restored database as a beta copy, which the beta site checks
//     before it starts.
// Uploads (photos and files) are not copied; see docs/ops/beta-site.md.
// Migrations are not run here: run scripts/migrate-once.sh by hand, beta first.

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { BETA_MARK_KEY, identityRefusal, isBetaMark, shortError } = require("./beta-site.cjs");

function parseArgs(argv) {
  const dirArg = argv.find((arg) => arg.startsWith("--backup-dir="));
  return {
    confirm: argv.includes("--confirm"),
    firstTime: argv.includes("--first-time"),
    backupDir: dirArg ? dirArg.slice("--backup-dir=".length) : "",
  };
}

/** The newest backup folder (by name, which starts with the date) that has a database dump. */
function newestBackupDir(root, fileSystem = fs) {
  if (!fileSystem.existsSync(root)) return null;
  const folders = fileSystem
    .readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fileSystem.existsSync(path.join(root, entry.name, "database.dump")))
    .map((entry) => entry.name)
    .sort();
  return folders.length > 0 ? path.join(root, folders[folders.length - 1]) : null;
}

/**
 * Whether the target may be overwritten, from what it holds now:
 * hasSettings — it already has the app's tables; mark — the stored beta mark.
 */
function targetRefusal({ hasSettings, mark }, firstTime) {
  if (!hasSettings) return null;
  if (isBetaMark(mark)) return null;
  if (firstTime) return null;
  return "The target database already holds sNeek data but is not marked as a beta copy. If it really is the new beta database, run once with --first-time.";
}

async function inspectTarget(url) {
  const { PrismaClient } = require("@prisma/client");
  const client = new PrismaClient({ datasources: { db: { url } } });
  try {
    const [table] = await client.$queryRawUnsafe(`SELECT to_regclass('"AppSetting"')::text AS name`);
    if (!table || !table.name) return { hasSettings: false, mark: null };
    const rows = await client.$queryRawUnsafe('SELECT "value" FROM "AppSetting" WHERE "key" = $1', BETA_MARK_KEY);
    return { hasSettings: true, mark: rows.length > 0 ? rows[0].value : null };
  } finally {
    await client.$disconnect().catch(() => {});
  }
}

async function writeMark(url, backupName, now = new Date()) {
  const { PrismaClient } = require("@prisma/client");
  const client = new PrismaClient({ datasources: { db: { url } } });
  const value = JSON.stringify({ mode: "beta", refreshedAt: now.toISOString(), backup: backupName });
  try {
    await client.$executeRawUnsafe(
      'INSERT INTO "AppSetting" ("key", "value", "createdAt", "updatedAt") VALUES ($1, $2::jsonb, NOW(), NOW()) ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value", "updatedAt" = NOW()',
      BETA_MARK_KEY,
      value,
    );
  } finally {
    await client.$disconnect().catch(() => {});
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.confirm) throw new Error("Refusing to run without --confirm. This replaces everything in the beta database.");
  const target = String(process.env.BETA_DATABASE_URL || "").trim();
  if (!target) throw new Error("BETA_DATABASE_URL is not set. The refresh never uses DATABASE_URL.");
  const identity = identityRefusal({ DATABASE_URL: target, SNEEK_PRODUCTION_DATABASE_ID: process.env.SNEEK_PRODUCTION_DATABASE_ID }, "BETA_DATABASE_URL");
  if (identity) throw new Error(identity);

  const backupDir = args.backupDir ? path.resolve(process.cwd(), args.backupDir) : newestBackupDir(path.resolve(process.cwd(), "backups"));
  if (!backupDir) throw new Error("No backup folder with database.dump under backups/. Run `npm run backup:create` on production, or download and extract the latest archive, then pass --backup-dir.");
  const dump = path.join(backupDir, "database.dump");
  if (!fs.existsSync(dump)) throw new Error(`${dump} does not exist.`);

  const refusal = targetRefusal(await inspectTarget(target), args.firstTime);
  if (refusal) throw new Error(refusal);

  console.log(`[beta:refresh] Restoring ${path.basename(backupDir)} into the beta database…`);
  const restore = spawnSync("pg_restore", ["--clean", "--if-exists", "--no-owner", "--no-privileges", `--dbname=${target}`, dump], { stdio: "inherit" });
  if (restore.error) throw new Error(`pg_restore could not run (${restore.error.message}). Install the PostgreSQL client tools.`);
  // pg_restore exits 1 for warnings it ignored; the mark is still written so the
  // operator can inspect, but the result says so.
  if (restore.status !== 0) console.warn(`[beta:refresh] pg_restore finished with code ${restore.status}; check its messages above.`);

  await writeMark(target, path.basename(backupDir));
  console.log("[beta:refresh] Done. The beta database is marked as a beta copy.");
  console.log("[beta:refresh] If this release has new migrations, run them by hand on beta now:");
  console.log("  SNEEK_SITE_MODE=beta DATABASE_URL=<beta url> sh scripts/migrate-once.sh");
}

module.exports = { parseArgs, newestBackupDir, targetRefusal };

if (require.main === module) {
  main().catch((error) => {
    console.error(`[beta:refresh] ${shortError(error)}`);
    process.exit(1);
  });
}

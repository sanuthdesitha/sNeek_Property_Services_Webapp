const fs = require("node:fs");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");

const mode = process.argv[2];

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function removePathSync(targetPath, { soft = false } = {}) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      fs.rmSync(targetPath, { recursive: true, force: true });
      return true;
    } catch (error) {
      if (!error || !["ENOTEMPTY", "EPERM", "EBUSY"].includes(error.code)) {
        throw error;
      }
      sleep(150 * (attempt + 1));
    }
  }

  if (!fs.existsSync(targetPath)) {
    return true;
  }

  // Windows holds file locks aggressively (a previous dev/workers process,
  // VS Code, antivirus, etc.). Two recovery options:
  //   - hard: throw; caller decides whether to abort
  //   - soft: leave the dir in place; caller picks a fallback path
  if (soft) {
    return false;
  }
  throw new Error(`Could not remove path: ${targetPath}`);
}

function movePathSync(sourcePath, targetPath) {
  try {
    fs.renameSync(sourcePath, targetPath);
    return;
  } catch (error) {
    if (error && error.code !== "EXDEV") {
      throw error;
    }
  }

  fs.cpSync(sourcePath, targetPath, {
    recursive: true,
    force: true,
    errorOnExist: false,
  });
  fs.rmSync(sourcePath, { recursive: true, force: true });
}

if (!mode || !["build", "start", "dev"].includes(mode)) {
  console.error("Usage: node ./scripts/run-next.cjs <build|start|dev> [args...]");
  process.exit(1);
}

const forwardedArgs = process.argv.slice(3);
const env = { ...process.env };
// Session checks stay inside this Next server rather than depending on public
// DNS/TLS/proxy hairpin access. Explicit deployment configuration wins.
if (mode !== "build" && !env.NEXTAUTH_URL_INTERNAL) {
  const portFlag = forwardedArgs.findIndex((arg) => arg === "-p" || arg === "--port");
  const port = portFlag >= 0 ? forwardedArgs[portFlag + 1] : env.PORT || "3000";
  if (!/^\d+$/.test(port ?? "") || Number(port) < 1 || Number(port) > 65535) {
    throw new Error("Invalid Next server port");
  }
  env.NEXTAUTH_URL_INTERNAL = `http://127.0.0.1:${port}`;
}

const requestedDistDir = env.NEXT_DIST_DIR || (mode === "build" || mode === "start" ? ".next-prod" : ".next-dev");
const stagedBuildDistDir = `${requestedDistDir}.__build`;
const tsconfigPath = path.resolve(process.cwd(), "tsconfig.json");
const tsconfigSnapshot =
  (mode === "build" || mode === "dev") && fs.existsSync(tsconfigPath) ? fs.readFileSync(tsconfigPath, "utf8") : null;

if (mode === "build" || mode === "start" || mode === "dev") {
  env.NEXT_DIST_DIR = requestedDistDir;
}

if (mode === "dev") {
  // Don't auto-wipe the dev cache — Next.js manages it incrementally and a
  // wipe on every start (a) costs 30+ seconds of recompilation and (b) blocks
  // here whenever Windows holds a stale file lock on the directory.
  //
  // Opt-in cleanup with `CLEAN_DEV_CACHE=1 npm run dev`. On Windows, if the
  // wipe can't get the lock we silently fall back to a fresh suffixed dir
  // so the dev server still starts instead of crashing.
  const wantClean = process.env.CLEAN_DEV_CACHE === "1";
  if (wantClean) {
    const devDistDir = path.resolve(process.cwd(), requestedDistDir);
    const removed = removePathSync(devDistDir, { soft: true });
    if (!removed) {
      const fallback = `${requestedDistDir}-${Date.now().toString(36)}`;
      console.warn(
        `[run-next] Could not clear ${requestedDistDir} (locked by another process). ` +
          `Using fallback dist dir: ${fallback}`
      );
      env.NEXT_DIST_DIR = fallback;
    }
  }
}

if (mode === "build") {
  env.NEXT_DIST_DIR = stagedBuildDistDir;
  const stagedDistDir = path.resolve(process.cwd(), stagedBuildDistDir);
  removePathSync(stagedDistDir);
}

const nextBin = path.resolve(process.cwd(), "node_modules", "next", "dist", "bin", "next");
const patch = path.resolve(process.cwd(), "scripts", "fs-readlink-patch.cjs");
// The web server also loads the maintenance gate (brief feature 3), which
// answers for every request while the office has maintenance switched on.
const maintenanceGate = path.resolve(process.cwd(), "scripts", "maintenance", "system-maintenance.cjs");
const args = mode === "start"
  ? ["-r", patch, "-r", maintenanceGate, nextBin, mode, ...forwardedArgs]
  : ["-r", patch, nextBin, mode, ...forwardedArgs];
if (mode === "start") env.SNEEK_MAINTENANCE_GATE = "install";

// Heap ceiling (override with NEXT_BUILD_MEMORY_MB on small hosts to avoid the
// build swapping itself into a crawl/hang).
const memMb = Number(process.env.NEXT_BUILD_MEMORY_MB) || 4096;
// Hard timeout for builds so a hang (e.g. a page blocking on DB/network during
// static generation, or RAM exhaustion) FAILS with a clear message instead of
// running forever and tying up the deploy. Override with NEXT_BUILD_TIMEOUT_MS.
const buildTimeoutMs =
  mode === "build" ? Number(process.env.NEXT_BUILD_TIMEOUT_MS) || 20 * 60 * 1000 : undefined;
const startedAt = Date.now();
if (mode === "build") {
  console.log(
    `[run-next] Starting next build — heap ${memMb}MB, timeout ${Math.round(buildTimeoutMs / 60000)} min.`
  );
}

if (mode === "start") {
  // Beta site: refuse to start on the production database or on a database
  // not marked as a beta copy (scripts/beta/beta-site.cjs). No-op otherwise.
  const betaCheck = spawnSync(process.execPath, [path.resolve(process.cwd(), "scripts", "beta", "beta-site.cjs")], { stdio: "inherit", env });
  if (betaCheck.status !== 0) process.exit(1);
}

if (mode === "start") {
  // Production automation runs beside the web server, never inside a request.
  // The supervisor applies the operator switches and exits with this process.
  const supervisor = path.resolve(process.cwd(), "scripts", "embedded-worker.cjs");
  spawn(process.execPath, [supervisor], { stdio: "inherit", env }).on("error", (error) => {
    console.error(`[run-next] Could not launch the automation worker supervisor: ${error.message}`);
  });
}

const result = spawnSync(process.execPath, [`--max-old-space-size=${memMb}`, ...args], {
  stdio: "inherit",
  shell: false,
  env,
  ...(buildTimeoutMs ? { timeout: buildTimeoutMs, killSignal: "SIGKILL" } : {}),
});

if (mode === "build") {
  const secs = Math.round((Date.now() - startedAt) / 1000);
  if (result.error && result.error.code === "ETIMEDOUT") {
    console.error(
      `[run-next] Build exceeded ${Math.round(buildTimeoutMs / 60000)} min and was killed.\n` +
        "  Most likely either:\n" +
        "   • a page is blocking on DB/network during 'Collecting page data' (e.g. DATABASE_URL\n" +
        "     unreachable from the build container) — make that page dynamic or guard build-time data; or\n" +
        "   • the host ran out of RAM while compiling — raise the instance, or lower NEXT_BUILD_MEMORY_MB.\n" +
        "  Raise the limit with NEXT_BUILD_TIMEOUT_MS if the build is just genuinely long."
    );
    process.exit(1);
  }
  console.log(`[run-next] next build finished in ${secs}s (exit ${result.status ?? "n/a"}).`);
}

if (tsconfigSnapshot !== null) {
  const currentTsconfig = fs.existsSync(tsconfigPath) ? fs.readFileSync(tsconfigPath, "utf8") : null;
  if (currentTsconfig !== tsconfigSnapshot) {
    fs.writeFileSync(tsconfigPath, tsconfigSnapshot, "utf8");
  }
}

if (mode === "build" && result.status === 0) {
  const finalDistDir = path.resolve(process.cwd(), requestedDistDir);
  const stagedDistDir = path.resolve(process.cwd(), stagedBuildDistDir);
  const backupDistDir = path.resolve(process.cwd(), `${requestedDistDir}.__previous`);

  removePathSync(backupDistDir);

  try {
    if (fs.existsSync(finalDistDir)) {
      movePathSync(finalDistDir, backupDistDir);
    }
    movePathSync(stagedDistDir, finalDistDir);
    removePathSync(backupDistDir);
  } catch (error) {
    if (fs.existsSync(backupDistDir) && !fs.existsSync(finalDistDir)) {
      try {
        movePathSync(backupDistDir, finalDistDir);
      } catch {}
    }

    console.error(
      [
        `Build completed in ${stagedBuildDistDir} but could not activate it as ${requestedDistDir}.`,
        "The current production build is probably still in use by a running server.",
        "Stop the running app and run `npm run build` again so the new build can be promoted cleanly.",
      ].join(" ")
    );
    console.error(error);
    process.exit(1);
  }
}

process.exit(result.status ?? 1);

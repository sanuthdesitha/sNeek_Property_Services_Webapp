// System-wide maintenance mode (build brief feature 3, 2026-12-20).
//
// Preloaded into the web server process by scripts/run-next.cjs start
// (`node -r`), so it sees every request before Next routes it. While the
// office has switched maintenance on (Settings › System › Maintenance mode,
// behind the "system-maintenance" pilot):
//
//  - a signed-in, active ADMINISTRATOR passes, checked live in the database
//    on the real session (an operations manager does not);
//  - everyone else gets 503 with code MAINTENANCE on any API, and every page
//    shows the office's message (an internal rewrite to /system-maintenance);
//  - sign-in, static files and the maintenance page itself always pass, so an
//    administrator can sign in and switch it off.
//
// A 503 is what every client already treats as "busy, try again": a cleaner's
// unsent photos and answers stay on the phone and send afterwards.
//
// No HTTP call to the app itself: the state is read from the database in this
// process (cached for a few seconds). If the state cannot be read the request
// passes: a database that cannot be read cannot serve the app anyway, and
// failing closed would lock administrators out.

const STATE_KEY = "systemMaintenance";
const PILOT_SETTING_KEY = "pilotFeatures";
const PILOT_KEY = "system-maintenance";
const STATE_CACHE_MS = 3_000;
const ADMIN_CACHE_MS = 15_000;
const DEFAULT_MESSAGE = "sNeek is down for maintenance. Please try again shortly.";

/** The stored switch, read defensively. Anything unreadable counts as off. */
function parseState(value) {
  let raw = value;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return { enabled: false, message: DEFAULT_MESSAGE };
    }
  }
  if (!raw || typeof raw !== "object") return { enabled: false, message: DEFAULT_MESSAGE };
  const message = typeof raw.message === "string" && raw.message.trim() ? raw.message.trim() : DEFAULT_MESSAGE;
  return { enabled: raw.enabled === true, message };
}

/** Maintenance applies only while the switch is on AND its pilot is not Off. */
function isEnforcing(stateValue, pilotsValue) {
  const state = parseState(stateValue);
  let pilots = pilotsValue;
  if (typeof pilots === "string") {
    try {
      pilots = JSON.parse(pilots);
    } catch {
      pilots = null;
    }
  }
  const pilot = pilots && typeof pilots === "object" ? pilots[PILOT_KEY] : null;
  const pilotOn = Boolean(pilot) && typeof pilot === "object" && (pilot.mode === "ON" || pilot.mode === "SCOPED");
  return { enforcing: state.enabled && pilotOn, message: state.message };
}

/** Splits an account-scoped path (/_accounts/<context>/...) into its context and logical path. */
function logicalPath(url) {
  const pathOnly = String(url || "/").split("?")[0] || "/";
  const match = /^\/_accounts\/([a-f0-9]{32})(\/.*)?$/.exec(pathOnly);
  if (match) return { context: match[1], path: match[2] || "/" };
  return { context: null, path: pathOnly };
}

const ALWAYS_OPEN_EXACT = new Set([
  "/login",
  "/v2/login",
  "/accounts",
  "/forgot-password",
  "/reset-password",
  "/recover-2fa",
  "/system-maintenance",
  "/api/public/system-status",
  "/robots.txt",
  "/sitemap.xml",
  "/manifest.json",
  "/favicon.ico",
  "/icon",
  "/api/public/site-status",
  // Read-only: the sign-in page's logo and colours.
  "/api/public/branding",
]);
const ALWAYS_OPEN_PREFIXES = ["/_next/", "/api/auth/", "/fonts/", "/images/", "/icons/"];

/** Paths that work during maintenance for everyone: sign-in, static files, this page. */
function isAlwaysOpen(path) {
  if (ALWAYS_OPEN_EXACT.has(path)) return true;
  if (ALWAYS_OPEN_PREFIXES.some((prefix) => path.startsWith(prefix))) return true;
  // Files from public/ (service worker, images, scripts); never an API.
  return !path.startsWith("/api/") && /\.[a-z0-9]{2,5}$/i.test(path);
}

/**
 * What to do with one request: "pass", "refuse" (503 JSON) or "page" (show
 * the maintenance page). Pure; the caller supplies whether it is enforcing
 * and whether the person is an administrator.
 */
function maintenanceDecision({ path, method, enforcing, isAdmin }) {
  if (!enforcing) return "pass";
  if (isAlwaysOpen(path)) return "pass";
  if (isAdmin) return "pass";
  if (path.startsWith("/api/")) return "refuse";
  const verb = String(method || "GET").toUpperCase();
  return verb === "GET" || verb === "HEAD" ? "page" : "refuse";
}

function parseCookies(header) {
  const jar = {};
  for (const part of String(header || "").split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    if (!name) continue;
    try {
      jar[name] = decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      jar[name] = part.slice(index + 1).trim();
    }
  }
  return jar;
}

/** NextAuth splits a long session cookie into name.0, name.1, ... */
function readChunked(jar, name) {
  if (jar[name]) return jar[name];
  let value = "";
  for (let index = 0; jar[`${name}.${index}`] !== undefined; index += 1) value += jar[`${name}.${index}`];
  return value || null;
}

/** The session token for this request: the tab's retained account, or the main session. */
function sessionTokenFor(cookieHeader, context) {
  const jar = parseCookies(cookieHeader);
  const names = context
    ? [`__Secure-sneek.retained-jwt.${context}`, `sneek.retained-jwt.${context}`]
    : ["__Secure-next-auth.session-token", "next-auth.session-token"];
  for (const name of names) {
    const value = readChunked(jar, name);
    if (value) return value;
  }
  return null;
}

/** The gate's live reads, with small caches. Replaceable in tests. */
function createDefaultDeps(env) {
  let client = null;
  function prisma() {
    if (client) return client;
    const { PrismaClient } = require("@prisma/client");
    const url = env.DATABASE_URL;
    const limited = url && !/[?&]connection_limit=/.test(url) ? `${url}${url.includes("?") ? "&" : "?"}connection_limit=2` : url;
    client = new PrismaClient(limited ? { datasources: { db: { url: limited } } } : undefined);
    return client;
  }
  return {
    async readState() {
      const rows = await prisma().$queryRawUnsafe('SELECT "key", "value" FROM "AppSetting" WHERE "key" IN ($1, $2)', STATE_KEY, PILOT_SETTING_KEY);
      const byKey = Object.fromEntries(rows.map((row) => [row.key, row.value]));
      return isEnforcing(byKey[STATE_KEY], byKey[PILOT_SETTING_KEY]);
    },
    async userIdFromToken(token) {
      const { decode } = require("next-auth/jwt");
      const decoded = await decode({ token, secret: env.NEXTAUTH_SECRET });
      const id = decoded && (decoded.id || decoded.sub);
      return typeof id === "string" ? id : null;
    },
    async isActiveAdmin(userId) {
      const user = await prisma().user.findUnique({
        where: { id: userId },
        select: { isActive: true, role: true, extraRoles: { select: { role: true } } },
      });
      if (!user || !user.isActive) return false;
      return user.role === "ADMIN" || user.extraRoles.some((extra) => extra.role === "ADMIN");
    },
    now: () => Date.now(),
    log: (message, detail) => console.warn(`[maintenance] ${message}`, detail || ""),
  };
}

function createGate(deps) {
  let stateCache = null;
  let stateFailureLogged = false;
  const adminCache = new Map();

  async function currentState() {
    const now = deps.now();
    if (stateCache && now - stateCache.at < STATE_CACHE_MS) return stateCache.value;
    try {
      const value = await deps.readState();
      stateCache = { at: now, value };
      stateFailureLogged = false;
      return value;
    } catch (error) {
      if (!stateFailureLogged) deps.log("state could not be read; requests pass", error && error.message);
      stateFailureLogged = true;
      return { enforcing: false, message: DEFAULT_MESSAGE };
    }
  }

  /** True only for a signed-in, active administrator (live database check, briefly cached). */
  async function isAdminRequest(req, context) {
    const token = sessionTokenFor(req.headers && req.headers.cookie, context);
    if (!token || !deps.userIdFromToken) return false;
    try {
      const userId = await deps.userIdFromToken(token);
      if (!userId) return false;
      const now = deps.now();
      const cached = adminCache.get(userId);
      if (cached && now - cached.at < ADMIN_CACHE_MS) return cached.admin;
      const admin = await deps.isActiveAdmin(userId);
      adminCache.set(userId, { at: now, admin });
      if (adminCache.size > 500) adminCache.delete(adminCache.keys().next().value);
      return admin;
    } catch {
      return false;
    }
  }

  /** "pass", or the request was answered here. */
  async function handle(req, res) {
    const state = await currentState();
    if (!state.enforcing) return "pass";
    const { context, path } = logicalPath(req.url);
    const quick = maintenanceDecision({ path, method: req.method, enforcing: true, isAdmin: false });
    if (quick === "pass") return "pass";
    if (await isAdminRequest(req, context)) return "pass";
    if (quick === "page") {
      // An internal rewrite, not a redirect: the address bar keeps the page asked for.
      req.url = "/system-maintenance";
      return "pass";
    }
    const body = JSON.stringify({ error: state.message, code: "MAINTENANCE", maintenance: true });
    res.writeHead(503, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Retry-After": "120",
      "Content-Length": Buffer.byteLength(body),
    });
    res.end(body);
    return "handled";
  }

  return { handle, currentState, isAdminRequest };
}

const GATED = Symbol.for("sneek.maintenance-gated");

/** Runs the gate before Node delivers each request to the server's listener. */
function installMaintenanceGate(http, gate) {
  const originalEmit = http.Server.prototype.emit;
  if (originalEmit[GATED]) return;
  function gatedEmit(event, req, res) {
    if (event !== "request" || !req || req[GATED]) return originalEmit.apply(this, arguments);
    req[GATED] = true;
    const server = this;
    const args = arguments;
    gate.handle(req, res).then(
      (outcome) => {
        if (outcome !== "handled") originalEmit.apply(server, args);
      },
      () => originalEmit.apply(server, args),
    );
    return true;
  }
  gatedEmit[GATED] = true;
  http.Server.prototype.emit = gatedEmit;
}

module.exports = {
  STATE_KEY,
  PILOT_KEY,
  DEFAULT_MESSAGE,
  parseState,
  isEnforcing,
  logicalPath,
  isAlwaysOpen,
  maintenanceDecision,
  sessionTokenFor,
  createDefaultDeps,
  createGate,
  installMaintenanceGate,
};

// As a preload (`node -r scripts/maintenance/system-maintenance.cjs`) in the web server.
if (process.env.SNEEK_MAINTENANCE_GATE === "install") {
  installMaintenanceGate(require("node:http"), createGate(createDefaultDeps(process.env)));
}

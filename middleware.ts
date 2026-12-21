import { canUseOpsPath, type OpsLevels } from "@/lib/rbac/ops-catalog";
import { GRANT_CAPABILITY_KEYS, type CapabilityKey } from "@/lib/rbac/capabilities";
import { withAuth } from "next-auth/middleware";
import type { NextRequestWithAuth } from "next-auth/middleware";
import { NextRequest, NextResponse, type NextFetchEvent } from "next/server";
import { readAccountPath, bindAccountUrl, ACCOUNT_PATH_PREFIX } from "@/lib/auth/account-request-scope";
import { withFrom } from "@/lib/access/return-path";
import { Role } from "@prisma/client";
import {
  IMPERSONATION_COOKIE,
  isReadOnlySafeMethod,
  readImpersonationTicket,
} from "@/lib/auth/impersonation";
import {
  PORTAL_VERSION_COOKIE,
  PORTAL_VERSION_COOKIE_MAX_AGE,
  effectivePortalVersion,
  parsePortalVersion,
  portalRootIn,
  type PortalVersion,
} from "@/lib/portal-version";

export const PERMISSIONS_POLICY = "camera=(self), microphone=(self), geolocation=(self)";

async function portalMiddleware(req: NextRequestWithAuth & { retainedValidation?: Awaited<ReturnType<typeof validateActiveSession>> }) {
    const { pathname } = req.nextUrl;
    const token = req.nextauth.token;

    // Admin "test as". The ticket is signed with NEXTAUTH_SECRET, so a client
    // cannot mint or edit one; full authority (is the actor still an admin?)
    // is re-checked server-side in impersonation-server.ts. Here it is used
    // only for routing and for the read-only guard, both of which fail safe.
    const impersonation = await readImpersonationTicket(
      req.cookies.get(IMPERSONATION_COOKIE)?.value,
    );

    // READ-ONLY enforcement lives here, at the single choke point every request
    // passes through, rather than in each of the hundreds of route handlers —
    // one missed handler would be a write into production data attributed to
    // the impersonated user. The endpoints that START and STOP impersonation
    // are exempt, or you could never get back out.
    if (
      impersonation &&
      impersonation.mode === "READ_ONLY" &&
      !isReadOnlySafeMethod(req.method) &&
      !pathname.startsWith("/api/admin/impersonate")
    ) {
      return applySecurityHeaders(
        NextResponse.json(
          {
            error:
              "Not saved. This is a view-only test: changes are blocked. Switch to full access to try it for real.",
            code: "IMPERSONATION_READ_ONLY",
          },
          { status: 403 },
        ),
      );
    }

    if (pathname.startsWith("/api")) {
      // Protected handlers call requireRole/requireSession (or their audited
      // wrappers), which validate the live account and enforce OPS policy with
      // the trusted request headers supplied below. Repeating that guard via
      // HTTP makes every API depend on a callback that may fail behind a proxy.
      // Owner ADMIN has full feature access; OPS limits remain enforced locally.
      // Retained identity and read-only impersonation checks still run before
      // this branch. Public webhooks/diagnostics keep their own scoped guards.
      return applySecurityHeaders(NextResponse.next());
    }

    // ── Look switching (v1 classic ↔ v2 Estate) ──────────────────────────
    // `?look=v2` on any URL records a personal preference and drops the param.
    // Handled here rather than in a client handler so the switch links are
    // plain anchors that work without JavaScript, and so the redirect happens
    // before any page renders in the wrong skin.
    const requestedLook = parsePortalVersion(req.nextUrl.searchParams.get("look"));
    if (requestedLook) {
      const clean = req.nextUrl.clone();
      clean.searchParams.delete("look");
      const res = applySecurityHeaders(NextResponse.redirect(clean));
      res.cookies.set(PORTAL_VERSION_COOKIE, requestedLook, {
        httpOnly: false, // read by the switcher UI to show the current look
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/",
        maxAge: PORTAL_VERSION_COOKIE_MAX_AGE,
      });
      return res;
    }
    const lookOverride = parsePortalVersion(req.cookies.get(PORTAL_VERSION_COOKIE)?.value);

    let role = token?.role as Role | undefined;
    // Every role this person may act as. `role` above stays the ACTIVE one and
    // decides where they LAND; this list decides where they are ALLOWED. A
    // cleaner who also inspects must be able to open /v2/qa without first
    // flicking a switch they cannot reach from outside the portal.
    let heldRoles: Role[] | undefined;
    let houseLook: PortalVersion | undefined;
    if (token) {
      const validation = req.retainedValidation ?? await validateActiveSession(req);
      if (validation.valid === false) {
        return applySecurityHeaders(NextResponse.redirect(new URL("/api/auth/local-signout", req.url)));
      }
      role = validation.role ?? role;
      heldRoles = validation.heldRoles ?? (role ? [role] : undefined);
      houseLook = validation.defaultPortalVersion;
      if (validation.valid === "indeterminate" && role === Role.OPS_MANAGER) {
        // Not a denial: the permission read failed (board "Access denied").
        return applySecurityHeaders(accessUncheckedResponse());
      }
      if (validation.opsAccess && !canUseOpsPath(validation.opsAccess, pathname + req.nextUrl.search, req.method, validation.opsGrants ?? [])) {
        return applySecurityHeaders(NextResponse.redirect(deniedUrl("/v2/admin/access-denied", req)));
      }

      const isForcePasswordPage = pathname === "/force-password-reset";
      // v2-context users get the Estate onboarding; v1 keeps the classic one.
      const inV2 = pathname.startsWith("/v2");
      const onboardingPath = inV2 ? "/v2/onboarding" : "/onboarding";
      const isOnboardingPage = pathname === "/onboarding" || pathname === "/v2/onboarding";
      if (validation.valid !== "indeterminate" && validation.requiresPasswordReset && !isForcePasswordPage) {
        return applySecurityHeaders(NextResponse.redirect(new URL("/force-password-reset", req.url)));
      }
      if (validation.valid !== "indeterminate" && !validation.requiresPasswordReset && isForcePasswordPage) {
        return applySecurityHeaders(NextResponse.redirect(new URL(portalHome(role), req.url)));
      }

      if (validation.valid !== "indeterminate" && !validation.requiresPasswordReset) {
        if (validation.requiresOnboarding && !isOnboardingPage) {
          return applySecurityHeaders(NextResponse.redirect(new URL(onboardingPath, req.url)));
        }
        if (!validation.requiresOnboarding && isOnboardingPage) {
          return applySecurityHeaders(NextResponse.redirect(new URL(inV2 ? v2PortalHome(role) : portalHome(role), req.url)));
        }
      }
    }

    // The look this request should be served in: a personal override beats the
    // house default, so one person can work in the other version without
    // anyone else being affected.
    const look = effectivePortalVersion(houseLook, lookOverride);
    const homeForLook = (r: Role | undefined) => (look === "v2" ? v2PortalHome(r) : portalHome(r));

    // Redirect logged-in users away from auth pages, into the current look.
    if ((pathname === "/login" || pathname === "/register") && token) {
      return applySecurityHeaders(NextResponse.redirect(new URL(homeForLook(role), req.url)));
    }

    // Signing IN is an entry point too, so it follows the current look: on v2
    // the Estate login is the front door and nobody should meet the classic one
    // on the way in. A personal v1 override still lands on the v1 page, which is
    // what keeps "switch back to classic" honest. No loop is possible — the
    // /v2/login branch below renders rather than redirecting when signed out.
    if (pathname === "/login" && !token && look === "v2") {
      const login = new URL("/v2/login", req.url);
      const callbackUrl = req.nextUrl.searchParams.get("callbackUrl");
      if (callbackUrl) login.searchParams.set("callbackUrl", callbackUrl);
      return applySecurityHeaders(NextResponse.redirect(login));
    }

    // A portal ROOT opened in the other version follows the current look. Only
    // roots are rewritten — deep links stay exactly where they point, so a
    // bookmark or an emailed link never breaks because of a global switch, and
    // portalRootIn() returns null when the path is already correct, which is
    // what makes this incapable of looping.
    if (token) {
      const target = portalRootIn(pathname, look);
      if (target) {
        return applySecurityHeaders(NextResponse.redirect(new URL(target, req.url)));
      }
    }

    // v2 (Estate) portals. /v2 has its own Estate-themed login at /v2/login —
    // same NextAuth credentials/2FA as v1 (shared session cookie), it only
    // changes where the user lands afterwards. v1 logins/redirects untouched;
    // v2 public pages stay unrouted pre-cutover.
    if (pathname === "/v2/login") {
      // Already signed in → straight to the role's home in the current look.
      if (token) {
        return applySecurityHeaders(NextResponse.redirect(new URL(homeForLook(role), req.url)));
      }
      return applySecurityHeaders(NextResponse.next());
    }
    if (pathname.startsWith("/v2")) {
      // Unauthenticated v2 traffic goes to the v2 login (not the v1 one).
      if (!token) {
        const login = new URL("/v2/login", req.url);
        login.searchParams.set("callbackUrl", pathname);
        return applySecurityHeaders(NextResponse.redirect(login));
      }
      // /v2 root → the signed-in role's portal home.
      if (pathname === "/v2" || pathname === "/v2/") {
        return applySecurityHeaders(NextResponse.redirect(new URL(v2PortalHome(role), req.url)));
      }
      // Shared v2 pages any signed-in role may reach (onboarding wizard).
      if (pathname === "/v2/onboarding") {
        return applySecurityHeaders(NextResponse.next());
      }
      // Asked of every role they HOLD, not just the active one — the same
      // "may I?" / "where am I?" split the session layer makes.
      const has = (target: Role) => (heldRoles ?? (role ? [role] : [])).includes(target);
      const isAdminOps = has(Role.ADMIN) || has(Role.OPS_MANAGER);
      if (!isAdminOps) {
        const ownsPortal =
          // V1 — a VA works inside the client portal on their client's behalf.
          // Middleware only decides WHICH portal they may enter; what they may
          // do once inside is requireClientPortal()'s job
          // (lib/auth/client-portal.ts), which is the only place that reads the
          // team's permissions and property scope.
          (pathname.startsWith("/v2/client") && (has(Role.CLIENT) || has(Role.VA))) ||
          (pathname.startsWith("/v2/cleaner") && has(Role.CLEANER)) ||
          (pathname.startsWith("/v2/laundry") && has(Role.LAUNDRY)) ||
          (pathname.startsWith("/v2/qa") && has(Role.QA_INSPECTOR)) ||
          (pathname.startsWith("/v2/maintenance") && has(Role.MAINTENANCE));
        if (!ownsPortal) {
          return applySecurityHeaders(NextResponse.redirect(deniedUrl("/unauthorized", req)));
        }
      }
    }

    // The v1 gates ask the same "may I?" question as the v2 block above. Kept
    // as its own binding rather than reusing the one scoped inside that block,
    // so a future edit to either cannot silently change the other.
    const holds = (target: Role) => (heldRoles ?? (role ? [role] : [])).includes(target);

    // Admin routes
    if (pathname.startsWith("/admin")) {
      if (!holds(Role.ADMIN) && !holds(Role.OPS_MANAGER)) {
        return applySecurityHeaders(NextResponse.redirect(deniedUrl("/unauthorized", req)));
      }
      // Certain admin-only sub-routes
      if (
        (pathname.startsWith("/admin/settings/pricebook") ||
          pathname.startsWith("/admin/settings/pay-rates")) &&
        !holds(Role.ADMIN)
      ) {
        return applySecurityHeaders(NextResponse.redirect(deniedUrl("/unauthorized", req)));
      }
    }

    // Cleaner routes
    if (pathname.startsWith("/cleaner") && !holds(Role.CLEANER)) {
      return applySecurityHeaders(NextResponse.redirect(deniedUrl("/unauthorized", req)));
    }

    // Client routes — a VA enters the same portal as the client they act for.
    if (pathname.startsWith("/client") && !holds(Role.CLIENT) && !holds(Role.VA)) {
      return applySecurityHeaders(NextResponse.redirect(deniedUrl("/unauthorized", req)));
    }

    // Laundry routes
    if (pathname.startsWith("/laundry") && !holds(Role.LAUNDRY)) {
      return applySecurityHeaders(NextResponse.redirect(deniedUrl("/unauthorized", req)));
    }

    // Maintenance routes — workers, plus admin/ops for oversight
    if (
      pathname.startsWith("/maintenance") &&
      !holds(Role.MAINTENANCE) &&
      !holds(Role.ADMIN) &&
      !holds(Role.OPS_MANAGER)
    ) {
      return applySecurityHeaders(NextResponse.redirect(deniedUrl("/unauthorized", req)));
    }

    return applySecurityHeaders(NextResponse.next());
}
const normalMiddleware = withAuth(portalMiddleware, {
    callbacks: {
      authorized({ token, req }) {
        const { pathname } = req.nextUrl;
        // Let API routes execute and enforce auth inside handlers.
        // This avoids HTML redirect responses for API calls.
        if (pathname.startsWith("/api")) {
          return true;
        }
        // Public routes
        if (
          pathname === "/accounts" ||
          pathname === "/login" ||
          pathname === "/v2/login" ||
          pathname === "/register" ||
          pathname === "/forgot-password" ||
          pathname === "/reset-password" ||
          pathname === "/recover-2fa" ||
          pathname === "/unauthorized" ||
          pathname === "/system-maintenance" ||
          pathname === "/" ||
          pathname.startsWith("/rate/") ||
          pathname.startsWith("/q/") ||
          pathname === "/services" ||
          pathname.startsWith("/services/") ||
          pathname === "/why-us" ||
          pathname === "/faq" ||
          pathname === "/quote" ||
          pathname === "/contact" ||
          pathname === "/careers" ||
          pathname === "/blog" ||
          pathname.startsWith("/blog/") ||
          pathname === "/compare" ||
          pathname.startsWith("/cleaning/") ||
          pathname === "/subscriptions" ||
          pathname === "/terms" ||
          pathname === "/privacy" ||
          pathname === "/airbnb-hosting" ||
          pathname.startsWith("/apply/") ||
          pathname.startsWith("/quiz/") ||
          pathname.startsWith("/amenities/") ||
          // Client onboarding link (2026-11-16): token-gated, no login; the API resolves the token.
          pathname.startsWith("/onboarding-link/") ||
          // Lost and found guest link (2026-11-20): token-gated, no login; the API resolves the token.
          pathname.startsWith("/lost-found/") ||
          pathname.startsWith("/accept-invite/") ||
          // Public report verification — anyone holding a report code may check it.
          pathname === "/verify" ||
          pathname.startsWith("/verify/") ||
          pathname === "/icon" ||
          pathname === "/manifest.json"
        ) {
          return true;
        }
        // /v2/* must reach the middleware function even without a token so it
        // can redirect to the Estate login (/v2/login) instead of the v1 one.
        if (pathname.startsWith("/v2")) {
          return true;
        }
        return !!token;
      },
    },
  }
);


/**
 * The website editor shows its live preview (/v2/admin/website/preview) in a
 * same-origin frame (board "Website and blog", 2026-11-16). Only that page may
 * be framed, and only by this origin; every other page stays DENY / 'none'.
 */
const SAME_ORIGIN_FRAME_PATHS = new Set(["/v2/admin/website/preview"]);

function allowSameOriginFrame(response: Response | undefined, pathname: string) {
  if (!response || !SAME_ORIGIN_FRAME_PATHS.has(pathname)) return response;
  response.headers.set("X-Frame-Options", "SAMEORIGIN");
  const csp = response.headers.get("Content-Security-Policy");
  if (csp) response.headers.set("Content-Security-Policy", csp.replace("frame-ancestors 'none'", "frame-ancestors 'self'"));
  return response;
}

export default async function middleware(original: NextRequest, event: NextFetchEvent) {
  const response = await routeRequest(original, event);
  return allowSameOriginFrame(response, readAccountPath(original.nextUrl.pathname)?.pathname ?? original.nextUrl.pathname);
}

async function routeRequest(original: NextRequest, event: NextFetchEvent) {
  const headers = new Headers(original.headers);
  headers.delete("x-sneek-retained-context");
  // Overwrite client-supplied metadata before any server authorization reads it.
  const logicalPath = readAccountPath(original.nextUrl.pathname)?.pathname ?? original.nextUrl.pathname;
  headers.set("x-sneek-request-path", logicalPath + original.nextUrl.search);
  headers.set("x-sneek-request-method", original.method);
  // nextUrl may contain the server's bind address (0.0.0.0) behind a proxy.
  // Browser referrers and redirects use the public host, as NextAuth does.
  const publicHost = headers.get("x-forwarded-host")?.split(",")[0]?.trim() || headers.get("host") || original.nextUrl.host;
  const publicProtocol = headers.get("x-forwarded-proto")?.split(",")[0]?.trim() || original.nextUrl.protocol.replace(":", "");
  if (!["http", "https"].includes(publicProtocol)) return NextResponse.json({ error: "Invalid origin" }, { status: 400 });
  const publicOrigin = new URL(`${publicProtocol}://${publicHost}`).origin;
  const path = original.nextUrl.pathname;
  // Worker scripts are public infrastructure. Redirecting registration into a
  // retained account path prevents updates in browsers with scoped tabs open.
  if (/^\/(?:sw\.js|workbox-[\w-]+\.js|worker-[\w-]+\.js)$/.test(path)) {
    return NextResponse.next({ request: { headers } });
  }
  const context = readAccountPath(path);
  if (path.startsWith(ACCOUNT_PATH_PREFIX) && !context) return NextResponse.json({ error: "Invalid account context" }, { status: 400 });
  if (!context) {
    let referringContext = null;
    try { const ref = new URL(headers.get("referer") ?? ""); if (ref.origin === publicOrigin) referringContext = readAccountPath(ref.pathname); } catch { /* absent */ }
    // A missed client transport must fail closed, not silently use the root account.
    if (referringContext && !path.startsWith("/api/auth/retained") && path !== "/accounts" && path !== "/account-context.js") {
      if (path.startsWith("/api/") && ["image", "video", "audio", "iframe"].includes(headers.get("sec-fetch-dest") ?? "") && original.method === "GET") return NextResponse.redirect(new URL(bindAccountUrl(referringContext.contextId, publicOrigin)(path + original.nextUrl.search), publicOrigin));
      if (path.startsWith("/api/")) return NextResponse.json({ error: "Account context required. Reload this tab.", code: "ACCOUNT_CONTEXT_REQUIRED" }, { status: 409 });
      if (original.method === "GET" && !path.startsWith("/_next/")) return NextResponse.redirect(new URL(bindAccountUrl(referringContext.contextId, publicOrigin)(path + original.nextUrl.search), publicOrigin));
    }
    // The method is passed explicitly: on the edge runtime a NextRequest built
    // from another request with only `headers` came out as GET, so the
    // view-only Test as refusal below never saw a write (found 2026-11-17).
    const request = new NextRequest(original, { headers, method: original.method });
    const response = await (normalMiddleware as any)(request, event) as NextResponse | undefined;
    // NextAuth returns nothing for its own /api/auth/* base path. Returning that
    // as-is forwarded the ORIGINAL headers, so the trusted path metadata was
    // missing (and client-supplied values survived) on self-service routes such
    // as two-factor and passkey settings; operations managers were refused there.
    if (!response) return NextResponse.next({ request: { headers } });
    if (response.headers.get("x-middleware-next") === "1") {
      const next = NextResponse.next({ request: { headers } });
      response.headers.forEach((value, key) => { if (!key.startsWith("x-middleware-")) next.headers.set(key, value); });
      return next;
    }
    return response;
  }
  if (context.pathname === "/accounts" || context.pathname === "/login" || context.pathname === "/v2/login" || context.pathname === "/api/auth/local-signout") return NextResponse.redirect(new URL("/accounts", publicOrigin));
  if (context.pathname.startsWith("/api/admin/impersonate") || context.pathname === "/api/me/active-role" && original.method !== "GET" || /^\/api\/auth\/(?:callback|signin)/.test(context.pathname)) return NextResponse.json({ error: "Manage identities from Accounts; this tab cannot change another account's session." }, { status: 403 });
  let validation;
  try {
    const url = sessionValidationUrl("/api/auth/retained/validate", original.url); url.searchParams.set("context", context.contextId);
    const response = await fetch(url, { headers: { cookie: headers.get("cookie") ?? "" }, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(5_000) });
    validation = response.ok ? await response.json() : null;
  } catch { validation = null; }
  if (!validation?.valid) return context.pathname.startsWith("/api/")
    ? NextResponse.json({ error: "This account session expired or was revoked. Reauthenticate from Accounts." }, { status: 401, headers: { "Cache-Control": "no-store" } })
    : NextResponse.redirect(new URL("/accounts?reauth=1", publicOrigin));
  headers.set("x-sneek-retained-context", context.contextId);
  const jar = (headers.get("cookie") ?? "").split(";").map(value => value.trim()).filter(value => {
    const name = value.split("=")[0];
    return !/^(?:__Secure-)?next-auth\.session-token(?:\.|$)/.test(name) && !/^(?:__Secure-)?sneek\.retained-jwt\./.test(name) && !["sneek.test-as", "sneek.active-role"].includes(name);
  });
  // Presence sentinels are transport only. auth-options.decode revalidates the
  // opaque retained cookies against the database; these strings confer no authority.
  for (const name of ["next-auth.session-token", "__Secure-next-auth.session-token", `sneek.retained-jwt.${context.contextId}`, `__Secure-sneek.retained-jwt.${context.contextId}`]) jar.push(`${name}=retained-context`);
  headers.set("cookie", jar.join("; "));
  const url = original.nextUrl.clone(); url.pathname = context.pathname;
  const request = new NextRequest(url, { method: original.method, headers });
  Object.assign(request, { nextauth: { token: { id: validation.id, role: validation.role } }, retainedValidation: validation });
  const result = await portalMiddleware(request as any);
  const location = result.headers.get("location");
  if (location) {
    const destination = new URL(location, original.url);
    const target = ["/login", "/v2/login", "/api/auth/local-signout"].includes(destination.pathname) ? "/accounts?reauth=1" : bindAccountUrl(context.contextId, publicOrigin)(destination.pathname + destination.search + destination.hash);
    result.headers.set("location", new URL(target, publicOrigin).href);
    return result;
  }
  if (result.headers.get("x-middleware-next") !== "1") return result;
  const response = NextResponse.rewrite(url, { request: { headers } });
  result.headers.forEach((value, key) => { if (!key.startsWith("x-middleware-")) response.headers.set(key, value); });
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

/**
 * A denial destination carrying the page the person tried (`?from=`, a
 * validated same-origin path; board "Access denied"). The denial page only
 * names the area; it never redirects to `from`.
 */
function deniedUrl(destination: string, req: NextRequest): URL {
  return new URL(withFrom(destination, req.nextUrl.pathname + req.nextUrl.search), req.url);
}

/**
 * "Access could not be checked" (board "Access denied"): the session check
 * failed, so access is unknown. Kept closed (503) and said plainly, with Try
 * again, never as a refusal. Static text only: nothing from the request is echoed.
 */
function accessUncheckedResponse(): NextResponse {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Permissions are temporarily unavailable</title><style>body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#f7f5f0;color:#1d2a24}main{max-width:36rem;margin:12vh auto;padding:0 16px}div{border:1px solid #e6d3a6;background:#f7ecd2;border-radius:12px;padding:16px}h1{font-size:1.375rem;margin:0 0 .5rem}p{margin:0 0 1rem;color:#5c4a26}a{display:inline-flex;align-items:center;min-height:44px;padding:0 16px;border-radius:8px;background:#1e4a3b;color:#fff;text-decoration:none;font-weight:600}span{display:inline-block;margin-bottom:.5rem;padding:2px 10px;border-radius:999px;background:#fff;color:#6b4a12;font-size:.75rem;font-weight:600}@media (prefers-color-scheme:dark){body{background:#141a17;color:#ece6d8}div{background:#2b2416;border-color:#4a3f28}p{color:#d9cba6}span{background:#141a17;color:#e9cf93}a{background:#c9b27a;color:#141a17}}</style></head><body><main><div><span>Unknown</span><h1>Permissions are temporarily unavailable</h1><p>Try again in a moment. This is not a refusal: your access could not be checked just now.</p><a href="">Try again</a></div></main></body></html>`;
  return new NextResponse(html, { status: 503, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Retry-After": "5" } });
}

function applySecurityHeaders(response: NextResponse) {
  response.headers.set("X-Frame-Options", "DENY");
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  response.headers.set(
    "Content-Security-Policy",
    // script/style/font/worker allowances for the Google Maps JS API
    // (live ops map, route map, address autocomplete).
    // frame-src/object-src allow blob: so the app can preview its own generated
    // PDFs (quote preview, checklist, reports) in an inline iframe — without it
    // they fall back to default-src 'self' and the blob: frame is blocked.
    // media-src mirrors img-src: uploaded videos are served from the storage
    // host, and without it default-src 'self' blocked every <video> preview.
    "default-src 'self'; base-uri 'self'; frame-ancestors 'none'; frame-src 'self' blob:; object-src 'self' blob:; form-action 'self'; img-src 'self' data: blob: https:; media-src 'self' data: blob: https:; font-src 'self' data: https://fonts.gstatic.com; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://maps.googleapis.com https://maps.gstatic.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; worker-src 'self' blob:; connect-src 'self' https: wss:;"
  );
  // Same-origin only. The app's own pages need the camera for the live barcode
  // scanner and guided photo capture, and the microphone for in-app video
  // evidence; an empty allowlist blocked those and forced the file picker.
  response.headers.set("Permissions-Policy", PERMISSIONS_POLICY);
  // Browsers keep to https for a year once they have seen the site over https
  // (security review 2026-12-14). Production only, so local http testing is not
  // pinned; no includeSubDomains, because other subdomains are not ours to pin.
  if (process.env.NODE_ENV === "production") {
    response.headers.set("Strict-Transport-Security", "max-age=31536000");
  }
  return response;
}

function v2PortalHome(role: Role | undefined): string {
  switch (role) {
    case Role.ADMIN:
    case Role.OPS_MANAGER:
      return "/v2/admin";
    case Role.CLEANER:
      return "/v2/cleaner";
    case Role.CLIENT:
    // A VA lands in the portal of the client they act for — they have no
    // surface of their own.
    case Role.VA:
      return "/v2/client";
    case Role.LAUNDRY:
      return "/v2/laundry";
    case Role.QA_INSPECTOR:
      return "/v2/qa";
    case Role.MAINTENANCE:
      return "/v2/maintenance";
    default:
      // Unresolvable role with a live token: fall back to the public home
      // rather than /v2/login, which would redirect-loop for signed-in users.
      return "/";
  }
}

function portalHome(role: Role | undefined): string {
  switch (role) {
    case Role.ADMIN:
    case Role.OPS_MANAGER:
      return "/admin";
    case Role.CLEANER:
      return "/cleaner";
    case Role.CLIENT:
    case Role.VA:
      return "/client";
    case Role.LAUNDRY:
      return "/laundry";
    case Role.QA_INSPECTOR:
      return "/qa";
    case Role.MAINTENANCE:
      return "/maintenance";
    default:
      return "/login";
  }
}

// Only deployment configuration may select a private callback destination.
// Never use forwarded headers: this request carries session cookies.
function sessionValidationUrl(path: string, requestUrl: string) {
  return new URL(path, process.env.NEXTAUTH_URL_INTERNAL || requestUrl);
}

async function validateActiveSession(req: NextRequestWithAuth) {
  try {
    const response = await fetch(sessionValidationUrl("/api/auth/validate-session", req.url), {
      headers: {
        cookie: req.headers.get("cookie") ?? "",
      },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
    });

    // A backend outage is not an expired account. Keep API/OPS access closed
    // without redirecting a valid owner into a sign-out loop.
    if (!response.ok && response.status !== 401 && response.status !== 403) {
      throw new Error("Session validation service unavailable");
    }
    if (!response.ok) {
      return { valid: false as const, role: undefined, heldRoles: undefined, opsAccess: null };
    }

    const data = (await response.json()) as {
      valid: boolean;
      role?: Role;
      heldRoles?: Role[];
      requiresPasswordReset?: boolean;
      requiresOnboarding?: boolean;
      defaultPortalVersion?: PortalVersion;
      opsAccess?: OpsLevels | null;
      opsGrants?: unknown;
    };
    return {
      valid: data.valid === true,
      opsAccess: data.opsAccess ?? null,
      // Administrator capabilities (owner-only pages this person may open); only known keys.
      opsGrants: Array.isArray(data.opsGrants) ? (data.opsGrants.filter((key): key is CapabilityKey => typeof key === "string" && GRANT_CAPABILITY_KEYS.includes(key as CapabilityKey))) : [],
      role: data.role as Role | undefined,
      heldRoles: Array.isArray(data.heldRoles) ? (data.heldRoles as Role[]) : undefined,
      requiresPasswordReset: data.requiresPasswordReset === true,
      requiresOnboarding: data.requiresOnboarding === true,
      // The house look rides along on this call — middleware is edge and
      // cannot read the settings row itself.
      defaultPortalVersion: parsePortalVersion(data.defaultPortalVersion) ?? undefined,
    };
  } catch {
    return {
      valid: "indeterminate" as const,
      opsAccess: null,
      role: req.nextauth.token?.role as Role | undefined,
      // No extra roles known on a failed call. Falling back to the token's
      // single role is the safe direction: it can only ever grant LESS than the
      // person actually holds, so a blip locks somebody out of a second portal
      // for a moment rather than letting anyone into one they do not own.
      heldRoles: undefined,
      requiresPasswordReset: false,
      requiresOnboarding: false,
      // Unknown → the caller falls back to the classic app rather than
      // guessing, so a blip in this call can never bounce people around.
      defaultPortalVersion: undefined,
    };
  }
}

export const config = {
  matcher: [
    // robots.txt and sitemap.xml are for search engines and never need a
    // session; through the middleware they were redirected to sign-in.
    "/((?!_next/static|_next/image|favicon.ico|icon|manifest.json|images|fonts|robots\\.txt$|sitemap\\.xml$).*)",
  ],
};

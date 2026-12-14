import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session";

/**
 * Sign-out (security review 2026-12-14): a page on another site can no longer
 * sign someone out by loading this address. A request from this site, or one
 * for a session that is already invalid (middleware sends those here), clears
 * the cookies at once. Any other request for a live session gets a page with
 * a "Sign out" button that posts back from this site.
 */

const NEXT_AUTH_COOKIES = [
  "next-auth.session-token",
  "__Secure-next-auth.session-token",
  "next-auth.csrf-token",
  "__Host-next-auth.csrf-token",
  "next-auth.callback-url",
  "__Secure-next-auth.callback-url",
];

function firstHeaderValue(value: string | null) {
  if (!value) return "";
  return value.split(",")[0]?.trim() || "";
}

function resolveRequestOrigin(request: NextRequest) {
  const forwardedHost = firstHeaderValue(request.headers.get("x-forwarded-host"));
  const forwardedProto = firstHeaderValue(request.headers.get("x-forwarded-proto"));
  const host = forwardedHost || firstHeaderValue(request.headers.get("host")) || request.nextUrl.host;
  const proto = forwardedProto || request.nextUrl.protocol.replace(":", "") || "http";
  return `${proto}://${host}`;
}

function resolveSafeCallbackUrl(request: NextRequest) {
  const requested = request.nextUrl.searchParams.get("callbackUrl");
  const origin = resolveRequestOrigin(request);
  const allowedHosts = new Set<string>();
  const forwardedHost = firstHeaderValue(request.headers.get("x-forwarded-host"));
  const headerHost = firstHeaderValue(request.headers.get("host"));
  if (forwardedHost) allowedHosts.add(forwardedHost.toLowerCase());
  if (headerHost) allowedHosts.add(headerHost.toLowerCase());
  if (request.nextUrl.host) allowedHosts.add(request.nextUrl.host.toLowerCase());

  if (!requested) {
    return `${origin}/login`;
  }

  try {
    const parsed = new URL(requested, origin);
    if (!allowedHosts.has(parsed.host.toLowerCase())) {
      return `${origin}/login`;
    }
    return parsed.toString();
  } catch {
    return `${origin}/login`;
  }
}

function buildSignOutResponse(request: NextRequest) {
  const response = NextResponse.redirect(resolveSafeCallbackUrl(request));

  for (const cookieName of NEXT_AUTH_COOKIES) {
    response.cookies.set({
      name: cookieName,
      value: "",
      path: "/",
      maxAge: 0,
      expires: new Date(0),
      httpOnly: cookieName.includes("session-token") || cookieName.includes("csrf-token"),
      sameSite: "lax",
      secure: cookieName.startsWith("__Secure-") || cookieName.startsWith("__Host-"),
    });
  }

  response.headers.set("Cache-Control", "no-store, max-age=0");
  return response;
}

function fromThisSite(request: NextRequest): boolean {
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite) return fetchSite === "same-origin" || fetchSite === "none";
  const origin = request.headers.get("origin");
  if (origin) return origin === resolveRequestOrigin(request);
  const referer = request.headers.get("referer");
  if (referer) {
    try {
      return new URL(referer).origin === resolveRequestOrigin(request);
    } catch {
      return false;
    }
  }
  // Old browsers send none of these; a GET keeps working for them.
  return request.method === "GET";
}

async function hasLiveSession(): Promise<boolean> {
  try {
    const session = await getSession();
    return Boolean(session?.user);
  } catch {
    return false;
  }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char);
}

function confirmPage(request: NextRequest) {
  const action = `/api/auth/local-signout?callbackUrl=${encodeURIComponent(resolveSafeCallbackUrl(request))}`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign out</title>
<style>body{font-family:system-ui,sans-serif;margin:0;min-height:100vh;display:grid;place-items:center;background:#f6f6f4;color:#1c1c1a}main{max-width:22rem;padding:1.5rem;text-align:center}button{font:inherit;padding:.6rem 1.2rem;border-radius:.5rem;border:0;background:#1c1c1a;color:#fff;cursor:pointer}a{color:inherit}@media (prefers-color-scheme:dark){body{background:#141413;color:#f2f2ee}button{background:#f2f2ee;color:#141413}}</style></head>
<body><main><h1 style="font-size:1.25rem">Sign out?</h1><p>Another page asked to sign you out.</p><form method="post" action="${escapeHtml(action)}"><button type="submit">Sign out</button></form><p><a href="/">Stay signed in</a></p></main></body></html>`;
  return new NextResponse(html, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store, max-age=0" } });
}

export async function GET(request: NextRequest) {
  if (fromThisSite(request) || !(await hasLiveSession())) return buildSignOutResponse(request);
  return confirmPage(request);
}

export async function POST(request: NextRequest) {
  if (fromThisSite(request) || !(await hasLiveSession())) {
    // A form post answers 303 so the browser follows with a GET.
    const response = buildSignOutResponse(request);
    return new NextResponse(null, { status: 303, headers: response.headers });
  }
  return NextResponse.json({ error: "Sign out from this site." }, { status: 403 });
}

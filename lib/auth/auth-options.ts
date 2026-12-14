import { decode as decodeJwt } from "next-auth/jwt";
import { retainedContextId, retainedRequestSession } from "./retained-context";
import { PrismaAdapter } from "@auth/prisma-adapter";
import { Role } from "@prisma/client";
import bcrypt from "bcryptjs";
import type { NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import type { AuthenticationResponseJSON } from "@simplewebauthn/types";
import { db } from "@/lib/db";
import { getAppSettings } from "@/lib/settings";
import {
  AUTHENTICATE_CHALLENGE_COOKIE,
  decodeChallengeCookie,
  getRelyingParty,
  parseCookieHeader,
  verifyAssertionAndGetUser,
} from "@/lib/auth/webauthn";
import {
  TRUSTED_DEVICE_COOKIE,
  TWO_FA_OK_COOKIE,
  isTrustedDevice,
  readCookieFromHeader,
  verifyTwoFaOk,
} from "@/lib/auth/twofactor";
import { loginKey, claimAttempt, clearFailedAttempts } from "@/lib/auth/login-lockout";
import { claimTwoStepProof } from "@/lib/auth/two-step-proof";
import { hashPassword, passwordNeedsRehash } from "@/lib/auth/password-policy";
import { clientIpFromHeaders } from "@/lib/security/rate-limit";
import { recordSignIn, sessionTokenRefusal, type SignInMethod } from "@/lib/auth/sign-in-records";

/** The browser's user agent at sign-in, for the signed-in sessions list. */
function signInUserAgent(req: unknown): string | null {
  const headers = (req as { headers?: Record<string, unknown> } | undefined)?.headers ?? {};
  const value = headers["user-agent"] ?? headers["User-Agent"];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** The caller's address at sign-in, from the trusted end of X-Forwarded-For. */
function signInClientIp(req: unknown): string {
  const headers = (req as { headers?: Record<string, unknown> } | undefined)?.headers ?? {};
  return clientIpFromHeaders((name) => {
    const value = headers[name] ?? headers[name.toLowerCase()];
    return typeof value === "string" ? value : Array.isArray(value) ? String(value[value.length - 1] ?? "") : null;
  });
}

function getConfiguredAuthBaseUrl() {
  const raw =
    process.env.APP_BASE_URL?.trim() ||
    process.env.APP_URL?.trim() ||
    process.env.NEXTAUTH_URL?.trim() ||
    "";
  return raw.replace(/\/+$/, "");
}

function isLoopbackHost(hostname: string) {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "0.0.0.0";
}

function sameNormalizedOrigin(url: string, baseUrl: string) {
  try {
    const parsedUrl = new URL(url, baseUrl);
    const parsedBase = new URL(baseUrl);
    if (parsedUrl.origin === parsedBase.origin) return true;
    return (
      parsedUrl.port === parsedBase.port &&
      isLoopbackHost(parsedUrl.hostname) &&
      isLoopbackHost(parsedBase.hostname)
    );
  } catch {
    return false;
  }
}

function shouldUseSecureCookies(baseUrl?: string) {
  const candidate = (baseUrl || getConfiguredAuthBaseUrl()).trim();
  if (!candidate) return false;
  try {
    const parsed = new URL(candidate);
    return parsed.protocol === "https:" && !isLoopbackHost(parsed.hostname);
  } catch {
    return false;
  }
}

function buildCookieConfig(secure: boolean): NextAuthOptions["cookies"] {
  return {
    sessionToken: {
      get name() {
        const context = retainedContextId();
        return context ? `${secure ? "__Secure-" : ""}sneek.retained-jwt.${context}` : secure ? "__Secure-next-auth.session-token" : "next-auth.session-token";
      },
      options: {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        secure,
      },
    },
    callbackUrl: {
      get name() { const context = retainedContextId(); return context ? `sneek.retained-callback.${context}` : secure ? "__Secure-next-auth.callback-url" : "next-auth.callback-url"; },
      options: {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        secure,
      },
    },
    csrfToken: {
      get name() { const context = retainedContextId(); return context ? `sneek.retained-csrf.${context}` : secure ? "__Host-next-auth.csrf-token" : "next-auth.csrf-token"; },
      options: {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        secure,
      },
    },
  };
}

export function createAuthOptions(baseUrl?: string): NextAuthOptions {
  const secureCookies = shouldUseSecureCookies(baseUrl);

  return {
    // @ts-ignore PrismaAdapter type mismatch between next-auth v4 and @auth/prisma-adapter v2
    adapter: PrismaAdapter(db),
    session: {
      strategy: "jwt",
      maxAge: 60 * 60 * 8,
      updateAge: 60 * 30,
    },
    jwt: {
      maxAge: 60 * 60 * 8,
      async decode(params) {
        if (!retainedContextId()) {
          const decoded = await decodeJwt(params);
          // A scoped session cookie must never become an unrevocable global login.
          return decoded?.retainedContext ? null : decoded;
        }
        try {
          const session = await retainedRequestSession();
          return { id: session.user.id, role: session.user.role, name: session.user.name, email: session.user.email,
            exp: Math.floor(Date.parse(session.expires) / 1000), retainedContext: retainedContextId() };
        } catch { return null; }
      },
    },
    pages: {
      signIn: "/login",
      error: "/login",
    },
    cookies: buildCookieConfig(secureCookies),
    useSecureCookies: secureCookies,
    providers: [
      CredentialsProvider({
        name: "Credentials",
        credentials: {
          email: { label: "Email", type: "email" },
          password: { label: "Password", type: "password" },
        },
        async authorize(credentials, req) {
          if (!credentials?.email || !credentials?.password) return null;
          const email = credentials.email.toLowerCase();
          // Brute-force limit (security review 2026-12-14): the attempt is
          // counted before the password is checked, per account and address
          // and per account overall, in shared database counters.
          const ip = signInClientIp(req);
          const lock = await claimAttempt(loginKey(email), ip);
          if (!lock.ok) throw new Error(lock.message);
          // Bootstrap credentials provision accounts only through the explicit
          // bootstrap script. Login must never promote/reactivate a user, reset
          // their password, or bypass their configured second factor.
          const user = await db.user.findUnique({
            where: { email },
          });

          if (!user || !user.passwordHash || !user.isActive) return null;

          const valid = await bcrypt.compare(credentials.password, user.passwordHash);
          if (!valid) return null;
          // Password correct — clear the counters. (A subsequent 2FA failure is
          // tracked separately under the 2FA lockout namespace.)
          await clearFailedAttempts(loginKey(email), ip);
          // Older cost-10 hashes are replaced with cost 12 now that the password is known.
          if (passwordNeedsRehash(user.passwordHash)) {
            const upgraded = await hashPassword(credentials.password);
            await db.user
              .updateMany({ where: { id: user.id, passwordHash: user.passwordHash }, data: { passwordHash: upgraded } })
              .catch(() => undefined);
          }

          // Optional 2FA gate. The login UI runs the second-factor check first
          // (via /api/auth/2fa/*) and sets a short-lived proof cookie, or the
          // device carries a long-lived "remembered" token. If 2FA is on and
          // neither is valid, deny — the UI is responsible for completing 2FA
          // before calling signIn.
          if (user.twoFactorEnabled) {
            const cookieHeader = (req?.headers?.cookie as string | undefined) ?? undefined;
            const trusted = await isTrustedDevice(
              user.id,
              readCookieFromHeader(cookieHeader, TRUSTED_DEVICE_COOKIE),
            );
            if (!trusted) {
              const proof = readCookieFromHeader(cookieHeader, TWO_FA_OK_COOKIE);
              // Signed for this person, and not used for an earlier sign-in.
              const passed = verifyTwoFaOk(proof, user.email) && !!proof && (await claimTwoStepProof(proof));
              if (!passed) return null;
            }
          }

          const settings = await getAppSettings();
          const maintenanceMode = settings.websiteContent.maintenanceMode;
          if (
            maintenanceMode.enabled === true &&
            maintenanceMode.allowLogin === false &&
            user.role !== Role.ADMIN &&
            user.role !== Role.OPS_MANAGER
          ) {
            return null;
          }

          return {
            id: user.id,
            email: user.email,
            name: user.name,
            image: user.image,
            role: user.role,
            signInMethod: "PASSWORD" as SignInMethod,
            signInUserAgent: signInUserAgent(req),
          };
        },
      }),
      // Passwordless biometric / passkey sign-in. The browser runs the WebAuthn
      // assertion ceremony then calls signIn("webauthn", { credential, email }).
      // We re-run the full @simplewebauthn verification HERE against the stored
      // public key + the challenge cookie, so there is no trust gap: a session is
      // only minted after a genuine assertion is verified server-side.
      CredentialsProvider({
        id: "webauthn",
        name: "Passkey",
        credentials: {
          credential: { label: "Credential", type: "text" },
          email: { label: "Email", type: "text" },
        },
        async authorize(credentials, req) {
          const raw = credentials?.credential;
          if (!raw || typeof raw !== "string") return null;

          let assertion: AuthenticationResponseJSON;
          try {
            assertion = JSON.parse(raw) as AuthenticationResponseJSON;
          } catch {
            return null;
          }

          const headers = (req?.headers ?? {}) as Record<string, unknown>;
          const { rpID, allowedOrigins } = getRelyingParty(headers as Record<string, string>);

          const cookieHeader =
            (typeof headers.cookie === "string" && headers.cookie) ||
            (typeof headers.Cookie === "string" && (headers.Cookie as string)) ||
            "";
          const cookies = parseCookieHeader(cookieHeader);
          const expectedChallenge = decodeChallengeCookie(cookies[AUTHENTICATE_CHALLENGE_COOKIE]);
          if (!expectedChallenge) return null;

          const verifiedUser = await verifyAssertionAndGetUser({
            response: assertion,
            expectedChallenge,
            expectedOrigin: allowedOrigins,
            expectedRPID: rpID,
          });
          if (!verifiedUser) return null;

          // Honour the same maintenance-mode gating as password login.
          const settings = await getAppSettings();
          const maintenanceMode = settings.websiteContent.maintenanceMode;
          if (
            maintenanceMode.enabled === true &&
            maintenanceMode.allowLogin === false &&
            verifiedUser.role !== Role.ADMIN &&
            verifiedUser.role !== Role.OPS_MANAGER
          ) {
            return null;
          }

          return {
            id: verifiedUser.id,
            email: verifiedUser.email,
            name: verifiedUser.name,
            image: verifiedUser.image,
            role: verifiedUser.role as Role,
            signInMethod: "PASSKEY" as SignInMethod,
            signInUserAgent: signInUserAgent(req),
          };
        },
      }),
    ],
    callbacks: {
      async redirect({ url, baseUrl: nextAuthBaseUrl }) {
        if (url.startsWith("/")) return `${nextAuthBaseUrl}${url}`;
        if (sameNormalizedOrigin(url, nextAuthBaseUrl)) return url;
        const configuredBaseUrl = getConfiguredAuthBaseUrl();
        if (configuredBaseUrl && sameNormalizedOrigin(url, configuredBaseUrl)) return url;
        return configuredBaseUrl || nextAuthBaseUrl;
      },
      async jwt({ token, user }) {
        if (user) {
          token.id = user.id;
          token.role = (user as unknown as { role: Role }).role;
          // A new sign-in: record it so it can be listed and signed out
          // (lib/auth/sign-in-records.ts). The token carries the record's id.
          const facts = user as unknown as { signInMethod?: SignInMethod; signInUserAgent?: string | null };
          if (facts.signInMethod && !token.retainedContext) {
            const sid = await recordSignIn(user.id, facts.signInMethod, facts.signInUserAgent ?? null);
            if (sid) token.sid = sid;
          }
        }
        return token;
      },
      async session({ session, token }) {
        if (token.retainedContext && typeof token.exp === "number") session.expires = new Date(token.exp * 1000).toISOString();
        // A revoked sign-in, or an unrecorded token older than "Sign out
        // everywhere else", reads as signed out on every server read.
        if (!token.retainedContext && typeof token.id === "string") {
          const refusal = await sessionTokenRefusal({
            userId: token.id,
            sid: typeof token.sid === "string" ? token.sid : null,
            issuedAtSeconds: typeof token.iat === "number" ? token.iat : null,
          });
          // null: getServerSession answers "no session" and the browser reads unauthenticated.
          if (refusal) return null as unknown as typeof session;
        }
        if (session.user) {
          session.user.id = token.id as string;
          session.user.role = token.role as Role;
          session.signInId = typeof token.sid === "string" ? token.sid : null;
        }
        return session;
      },
    },
  };
}

export const authOptions: NextAuthOptions = createAuthOptions();

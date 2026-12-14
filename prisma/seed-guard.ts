/**
 * The demo seed creates sign-in accounts with published passwords
 * (admin123 and friends). It must never run against a live system
 * (security review 2026-12-14), so it is refused when NODE_ENV is
 * production or the database address is not on this machine, unless the
 * person running it says so explicitly with SEED_DEMO_I_UNDERSTAND=1.
 */
export type DemoSeedDecision = { allowed: true } | { allowed: false; reason: string };

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "postgres", "db"]);

function databaseHost(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function decideDemoSeed(env: Record<string, string | undefined>): DemoSeedDecision {
  if (env.SEED_DEMO_I_UNDERSTAND === "1") return { allowed: true };
  if (env.NODE_ENV === "production") {
    return { allowed: false, reason: "NODE_ENV is production. The demo seed creates accounts with published passwords." };
  }
  const host = databaseHost(env.DATABASE_URL);
  if (host === null || !LOCAL_HOSTS.has(host)) {
    return { allowed: false, reason: `The database (${host ?? "unknown address"}) is not on this machine. The demo seed creates accounts with published passwords.` };
  }
  return { allowed: true };
}

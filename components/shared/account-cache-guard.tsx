"use client";

import { useEffect } from "react";
import { useSession } from "next-auth/react";
import { CLEAR_ACCOUNT_CACHES_MESSAGE, clearAccountCaches } from "@/lib/pwa/account-caches";

/** The person whose data the service-worker caches on this browser belong to. */
const CACHE_OWNER_STORAGE_KEY = "sneek.serviceWorkerCacheOwner";
const SIGNED_OUT = "signed-out";

function readStoredOwner(): string | null {
  try {
    return window.localStorage.getItem(CACHE_OWNER_STORAGE_KEY);
  } catch {
    return null;
  }
}

function storeOwner(owner: string): void {
  try {
    window.localStorage.setItem(CACHE_OWNER_STORAGE_KEY, owner);
  } catch {
    // Storage blocked: the worker still clears on sign-out and sign-in requests.
  }
}

async function clearCachedAccountData(): Promise<void> {
  if (typeof caches !== "undefined") await clearAccountCaches(caches).catch(() => []);
  const controller = typeof navigator !== "undefined" && "serviceWorker" in navigator ? navigator.serviceWorker.controller : null;
  controller?.postMessage({ type: CLEAR_ACCOUNT_CACHES_MESSAGE });
}

/**
 * Clears service-worker caches of signed-in data when the person signed in on
 * this browser changes, including sign-outs that never reached the worker
 * (an expired session, cookies cleared elsewhere). Security review 2026-12-14.
 * Drafts and evidence in IndexedDB are not touched. Renders nothing.
 */
export function AccountCacheGuard() {
  const { data, status } = useSession();
  const userId = data?.user?.id ?? null;

  useEffect(() => {
    if (status === "loading") return;
    const owner = status === "authenticated" && userId ? userId : SIGNED_OUT;
    const previous = readStoredOwner();
    if (previous === owner) return;
    storeOwner(owner);
    // First visit on this browser with this guard: nothing is known about
    // whose data is cached, so clear once.
    void clearCachedAccountData();
  }, [status, userId]);

  return null;
}

"use client";

import { OpsAccessProvider } from "@/components/shared/ops-access-provider";
import { SessionProvider } from "next-auth/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TextHistorySuggestions } from "@/components/shared/text-history-suggestions";
import { GlobalRequestProgress } from "@/components/shared/global-request-progress";
import { ReturnSync } from "@/components/shared/return-sync";
import { CaptureReloadWatch } from "@/components/shared/capture-reload-watch";
import { UploadWakeLock } from "@/components/shared/upload-wake-lock";
import { LiveNotifications } from "@/components/shared/live-notifications";
import { NativeDevicePushRegistration } from "@/components/shared/native-device-push-registration";
import { WebPushSubscriber } from "@/components/notifications/web-push-subscriber";
import { AppInstallPrompt } from "@/components/shared/app-install-prompt";
import { AccountCacheGuard } from "@/components/shared/account-cache-guard";
import { useEffect, useState } from "react";
import type { OpsNavigationSeed } from "@/lib/rbac/ops-navigation-seed-types";

export function Providers({ children, accountContext = null, opsSeed = null }: { children: React.ReactNode; accountContext?: string | null; opsSeed?: OpsNavigationSeed | null }) {
  const [queryClient] = useState(() => new QueryClient({
    defaultOptions: { queries: { staleTime: 60_000 } },
  }));

  useEffect(() => {
    if (typeof window === "undefined") return;
    const isLocalDevHost =
      window.location.hostname === "localhost" ||
      window.location.hostname === "127.0.0.1";
    if (!isLocalDevHost) return;
    if (!("serviceWorker" in navigator)) return;

    let cancelled = false;

    async function resetLocalServiceWorkerCache() {
      const registrations = await navigator.serviceWorker.getRegistrations();
      const cacheKeys = typeof caches !== "undefined" ? await caches.keys() : [];
      const hasServiceWorkerArtifacts =
        registrations.length > 0 ||
        cacheKeys.some(
          (key) =>
            key.startsWith("workbox-") ||
            key.includes("precache") ||
            key.includes("runtime")
        );

      if (!hasServiceWorkerArtifacts) return;

      await Promise.all(registrations.map((registration) => registration.unregister()));
      await Promise.all(cacheKeys.map((key) => caches.delete(key)));

      if (cancelled) return;

      const reloadKey = "__sneek_local_sw_reset__";
      if (sessionStorage.getItem(reloadKey) !== "1") {
        sessionStorage.setItem(reloadKey, "1");
        window.location.reload();
      }
    }

    resetLocalServiceWorkerCache().catch(() => {
      // Ignore local cache reset failures; the app still renders normally.
    });

    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <SessionProvider>
      <QueryClientProvider client={queryClient}>
        <ReturnSync />
        <CaptureReloadWatch />
        <UploadWakeLock />
        <OpsAccessProvider seed={opsSeed}><div>{children}</div></OpsAccessProvider>
        <GlobalRequestProgress />
        <LiveNotifications />
        {!accountContext ? <><NativeDevicePushRegistration /><WebPushSubscriber /><AccountCacheGuard /></> : null}
        <AppInstallPrompt />
        <TextHistorySuggestions />
        <Toaster />
      </QueryClientProvider>
    </SessionProvider>
  );
}

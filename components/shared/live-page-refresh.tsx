"use client";

import { useEffect, useTransition } from "react";
import { useRouter } from "next/navigation";
import { uploadsInProgress } from "@/lib/uploads/uploads-in-progress";

/** Refresh server-rendered operational totals while the page is visible. */
export function LivePageRefresh() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  useEffect(() => {
    function refresh() {
      if (document.visibilityState !== "visible" || pending) return;
      // A refresh after a deployment reloads the whole page; never while an
      // upload is running (evidence keeps uploading after leaving the job page).
      if (uploadsInProgress()) return;
      startTransition(() => router.refresh());
    }
    const timer = window.setInterval(refresh, 30_000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [router, pending]);
  return null;
}

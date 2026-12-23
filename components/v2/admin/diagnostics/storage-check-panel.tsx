"use client";

/**
 * "Test storage" on System health › Uploads (2026-12-21). Writes, reads back
 * and deletes one tiny file with the keys the upload routes use, and says in
 * plain words which step failed and what to fix. An unanswered or unreadable
 * check is reported as such, never as working.
 */
import * as React from "react";
import Link from "next/link";
import { HardDriveUpload } from "lucide-react";
import { cn } from "@/lib/utils";
import { EButton, ECard } from "@/components/v2/ui/primitives";
import { toneNoticeClass } from "@/components/v2/ui/tone-band";
import type { StorageCheckResult, StorageCheckStep } from "@/lib/uploads/storage-check";

type CheckState =
  | { status: "idle" }
  | { status: "checking" }
  | { status: "done"; result: StorageCheckResult }
  | { status: "unreadable"; message: string };

const STEP_WORD: Record<StorageCheckStep, string> = {
  configuration: "Reading the storage settings",
  write: "Saving a test file",
  read: "Reading the test file back",
  delete: "Removing the test file",
};

const SOURCE_WORD: Record<StorageCheckResult["source"], string> = {
  settings: "Keys saved in Settings",
  environment: "Server environment keys",
  none: "No keys found",
};

function isResult(value: unknown): value is StorageCheckResult {
  return Boolean(value && typeof value === "object" && typeof (value as StorageCheckResult).ok === "boolean" && "failedStep" in (value as object));
}

export function StorageCheckPanel() {
  const [state, setState] = React.useState<CheckState>({ status: "idle" });
  const controller = React.useRef<AbortController | null>(null);

  React.useEffect(() => () => controller.current?.abort(), []);

  async function run() {
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setState({ status: "checking" });
    try {
      const response = await fetch("/api/admin/system/storage-check", { method: "POST", cache: "no-store", signal: current.signal });
      const body: unknown = await response.json().catch(() => null);
      if (current.signal.aborted) return;
      if (isResult(body)) {
        setState({ status: "done", result: body });
        return;
      }
      setState({ status: "unreadable", message: `The check did not answer clearly (${response.status}). Try again.` });
    } catch {
      if (current.signal.aborted) return;
      setState({ status: "unreadable", message: "The check did not reach the server. Try again." });
    }
  }

  const result = state.status === "done" ? state.result : null;
  return (
    <ECard className="min-w-0 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[0.9375rem] font-semibold">Test storage</h2>
          <p className="mt-1 text-[0.8125rem] text-[hsl(var(--e-muted-foreground))]">
            Saves, reads back and removes one tiny file using the same keys as photo and video uploads.
          </p>
        </div>
        <EButton variant="outline" onClick={() => void run()} disabled={state.status === "checking"} aria-busy={state.status === "checking"}>
          <HardDriveUpload aria-hidden className="h-4 w-4" />
          {state.status === "checking" ? "Testing…" : "Test storage"}
        </EButton>
      </div>
      <div aria-live="polite" className="mt-3 text-[0.8125rem]">
        {state.status === "unreadable" ? <p role="alert">{state.message}</p> : null}
        {result ? (
          <div className={cn("space-y-2 rounded-[var(--e-radius)] p-3", toneNoticeClass(result.ok ? "good" : "problem"))}>
            <p className="font-semibold" role={result.ok ? undefined : "alert"}>
              {result.ok
                ? `Storage works: saved, read back and removed a test file in ${result.ms} ms.`
                : `Storage failed at: ${STEP_WORD[result.failedStep ?? "configuration"]}.`}
            </p>
            {result.failure ? <p className="[overflow-wrap:anywhere]">{result.failure.detail}{result.failure.providerCode ? ` (storage said ${result.failure.providerCode})` : ""}</p> : null}
            {result.storedKeysUnreadable ? (
              <p>
                Keys saved in Settings cannot be read on this server (the encryption key changed or is missing), so the server environment keys are used instead.
                Re-enter the keys in <Link href="/v2/admin/settings?tab=integrations" className="font-medium underline underline-offset-2">Settings › Integrations</Link>.
              </p>
            ) : null}
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-[0.75rem]">
              <dt>Keys used</dt><dd className="[overflow-wrap:anywhere]">{SOURCE_WORD[result.source]}</dd>
              <dt>Bucket</dt><dd className="[overflow-wrap:anywhere]">{result.bucket ?? "Not set"}</dd>
              <dt>Storage address</dt><dd className="[overflow-wrap:anywhere]">{result.endpointHost ?? "Not set"}</dd>
            </dl>
          </div>
        ) : null}
      </div>
    </ECard>
  );
}

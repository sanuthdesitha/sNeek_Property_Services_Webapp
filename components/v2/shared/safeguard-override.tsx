"use client";

/**
 * "Send anyway?" for manual sends a sending safeguard stopped.
 *
 * `sendWithSafeguardOverride(url, init)` is a drop-in for `fetch` on a
 * manual-send request. When the server answers 409 with a safeguard block an
 * ADMIN or OPS_MANAGER may override, it asks through the mounted
 * <SafeguardOverrideHost /> (in the admin shells). On "Send anyway" it repeats
 * the same request once with `safeguardOverride: { reasons }` added to the
 * JSON body; if another overridable safeguard then stops it, it asks again
 * naming that one too. "Not now" returns the refused response unchanged, so
 * the caller shows its usual "Not sent (sending safeguard): …" message.
 *
 * The server checks the role again and records the override under the person
 * (audit SAFEGUARD_OVERRIDDEN); nothing here can widen what it allows.
 */
import * as React from "react";
import { EConfirmDialog } from "@/components/v2/ui/confirm-dialog";
import {
  readSafeguardBlock,
  type OverridableReason,
  type SafeguardBlock,
} from "@/lib/notifications/safeguards/override-shared";

type OverrideQuestion = { block: SafeguardBlock; earlier: SafeguardBlock[] };
type OverrideAsker = (question: OverrideQuestion) => Promise<boolean>;

let activeAsker: OverrideAsker | null = null;

/** At most this many different safeguards are overridden for one send. */
const MAX_OVERRIDES = 4;

function withOverride(init: RequestInit | undefined, reasons: OverridableReason[]): RequestInit {
  let payload: Record<string, unknown> = {};
  if (typeof init?.body === "string" && init.body.trim()) {
    const parsed: unknown = JSON.parse(init.body);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) payload = parsed as Record<string, unknown>;
  }
  const headers = new Headers(init?.headers);
  headers.set("Content-Type", "application/json");
  return { ...init, method: init?.method ?? "POST", headers, body: JSON.stringify({ ...payload, safeguardOverride: { reasons } }) };
}

async function safeguardBlockOf(response: Response): Promise<SafeguardBlock | null> {
  if (response.status !== 409) return null;
  const body: unknown = await response.clone().json().catch(() => null);
  return readSafeguardBlock(body);
}

/**
 * fetch() for a manual send, asking "Send anyway?" when an overridable
 * safeguard stops it. Only JSON (or empty) bodies can carry the override;
 * any other body is sent once, as is.
 */
export async function sendWithSafeguardOverride(url: string, init?: RequestInit): Promise<Response> {
  let response = await fetch(url, init);
  if (init?.body != null && typeof init.body !== "string") return response;
  const earlier: SafeguardBlock[] = [];
  const reasons: OverridableReason[] = [];
  while (reasons.length < MAX_OVERRIDES) {
    const block = await safeguardBlockOf(response);
    if (!block || !block.overridable || !activeAsker) return response;
    const reason = block.reason as OverridableReason;
    if (reasons.includes(reason)) return response;
    const confirmed = await activeAsker({ block, earlier: [...earlier] });
    if (!confirmed) return response;
    earlier.push(block);
    reasons.push(reason);
    response = await fetch(url, withOverride(init, reasons));
  }
  return response;
}

type Pending = OverrideQuestion & { resolve: (confirmed: boolean) => void };

/** Mount once per admin shell; asks the questions sendWithSafeguardOverride raises. */
export function SafeguardOverrideHost() {
  const [pending, setPending] = React.useState<Pending | null>(null);

  React.useEffect(() => {
    const asker: OverrideAsker = (question) =>
      new Promise<boolean>((resolve) => {
        setPending((current) => {
          // A second question while one is open: the first is answered "no".
          current?.resolve(false);
          return { ...question, resolve };
        });
      });
    activeAsker = asker;
    return () => {
      if (activeAsker === asker) activeAsker = null;
      setPending((current) => {
        current?.resolve(false);
        return null;
      });
    };
  }, []);

  const answer = React.useCallback((confirmed: boolean) => {
    setPending((current) => {
      current?.resolve(confirmed);
      return null;
    });
  }, []);

  return (
    <EConfirmDialog
      open={pending !== null}
      onClose={() => answer(false)}
      tier="ordinary"
      title="Send anyway?"
      description={pending ? <OverrideDescription question={pending} /> : null}
      confirmLabel="Send anyway"
      cancelLabel="Not now"
      onConfirm={() => answer(true)}
    />
  );
}

function OverrideDescription({ question }: { question: OverrideQuestion }) {
  return (
    <span className="block space-y-1">
      <span className="block">
        Not sent. A sending safeguard stopped it: {question.block.label}.
      </span>
      {question.earlier.length > 0 ? (
        <span className="block text-[hsl(var(--e-text-secondary))]">
          Already overridden for this send: {question.earlier.map((block) => block.label).join("; ")}.
        </span>
      ) : null}
      <span className="block">Sending anyway is recorded under your name.</span>
    </span>
  );
}

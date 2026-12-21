import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { logger } from "@/lib/logger";
import { db } from "@/lib/db";
import { classifyUploadServerFailure, type UploadServerFailure } from "./server-failure";

/** One failure-log row per failure code per window, so an outage cannot flood the table. */
const FAILURE_LOG_WINDOW_MS = 5 * 60_000;
const lastLoggedAt = new Map<string, number>();

/** Test hook: forget the throttle. */
export function resetUploadFailureLogThrottle() {
  lastLoggedAt.clear();
}

export function shouldLogServerFailure(code: string, now = Date.now()): boolean {
  const last = lastLoggedAt.get(code);
  if (last !== undefined && now - last < FAILURE_LOG_WINDOW_MS) return false;
  lastLoggedAt.set(code, now);
  return true;
}

/**
 * Record a server-side upload failure in the office's failure list (System
 * health › Uploads), best effort: a full disk or a database outage may stop
 * the write itself, and that must never change the answer to the phone.
 */
function recordServerFailure(failure: UploadServerFailure, route: string, error: unknown) {
  if (!shouldLogServerFailure(failure.code)) return;
  const providerCode = error && typeof error === "object" && typeof (error as { code?: unknown }).code === "string"
    ? String((error as { code: string }).code).slice(0, 100)
    : null;
  try {
    void db.uploadFailure.create({
      data: {
        filename: `Server: ${route} upload route`,
        size: 0,
        mime: "",
        reason: failure.code,
        message: failure.officeDetail.slice(0, 2_000),
        context: { route, retryable: failure.retryable, providerCode, source: "server" },
      },
    }).catch(() => {});
  } catch {
    // The log is a convenience; the phone's answer never depends on it.
  }
}

/**
 * A refusal about the file or request itself (wrong size, mismatched parts).
 * Anything else that goes wrong in an upload route is classified
 * (lib/uploads/server-failure): a passing outage is answered 503 so the client
 * retries it; refused storage keys, a missing bucket or a full disk are not.
 */
export class UploadRequestRefused extends Error {
  readonly status: number;
  constructor(message: string, status = 409) {
    super(message);
    this.name = "UploadRequestRefused";
    this.status = status;
  }
}

/**
 * The upload routes used to answer 400 for every failure, including a storage
 * outage or throttling, so phones treated a passing problem as a rejected file
 * and never retried it. 400 now means the request was invalid; 503 means try
 * again shortly.
 */
export function uploadRouteErrorResponse(error: unknown, route: string): NextResponse {
  const message = error instanceof Error ? error.message : "";
  if (message === "UNAUTHORIZED") return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (message === "FORBIDDEN") return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (error instanceof UploadRequestRefused) return NextResponse.json({ error: error.message }, { status: error.status });
  if (error instanceof ZodError || error instanceof SyntaxError) {
    return NextResponse.json({ error: "Invalid upload request." }, { status: 400 });
  }
  // 2026-12-21: say why. Refused keys, a missing bucket and a full disk are
  // not retried by phones; a passing outage still answers 503.
  const failure = classifyUploadServerFailure(error);
  if (failure.retryable) logger.warn({ err: error, route, code: failure.code }, "Upload route failed; answered as retryable");
  else logger.error({ err: error, route, code: failure.code }, `Upload route failed: ${failure.officeDetail}`);
  recordServerFailure(failure, route, error);
  return NextResponse.json(
    { error: failure.message, code: failure.code },
    { status: failure.status, headers: failure.retryable ? { "Retry-After": "3" } : undefined },
  );
}

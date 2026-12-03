import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { logger } from "@/lib/logger";

/**
 * A refusal about the file or request itself (wrong size, mismatched parts).
 * Anything else that goes wrong in an upload route is a storage or server
 * problem and is answered 503 so the client retries it.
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
  logger.warn({ err: error, route }, "Upload route failed; answered as retryable");
  return NextResponse.json(
    { error: "Storage did not answer. The upload will be retried.", code: "UPLOAD_STORAGE_UNAVAILABLE" },
    { status: 503, headers: { "Retry-After": "3" } },
  );
}

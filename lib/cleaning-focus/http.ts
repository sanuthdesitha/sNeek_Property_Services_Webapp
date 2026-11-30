import "server-only";
/** Shared responses for the cleaning focus routes. */
import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { FocusJobError } from "./job";
import { FocusServiceError } from "./service";

export const privateHeaders = { "Cache-Control": "private, no-store" };

export function refuse(status: number, error: string, code: string) {
  return NextResponse.json({ error, code }, { status, headers: privateHeaders });
}

export function focusErrorResponse(error: unknown, fallback: string): NextResponse {
  if (error instanceof FocusServiceError || error instanceof FocusJobError) return refuse(error.status, error.message, error.code);
  if (error instanceof ZodError || error instanceof SyntaxError) {
    const first = error instanceof ZodError ? error.issues.find((issue) => issue.code === "custom" || issue.code === "too_small" || issue.code === "too_big")?.message : null;
    return refuse(400, first ?? "Check the title, the instructions, the dates and the properties.", "INVALID_INPUT");
  }
  const message = error instanceof Error ? error.message : "";
  if (message === "UNAUTHORIZED") return refuse(401, "Sign in again.", "UNAUTHORIZED");
  if (message === "FORBIDDEN") return refuse(403, "You cannot do this.", "FORBIDDEN");
  console.error("[cleaning-focus]", error);
  return refuse(500, fallback, "FAILED");
}

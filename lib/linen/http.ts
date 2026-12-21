import "server-only";
import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { LinenError } from "./catalog";

const privateHeaders = { "Cache-Control": "private, no-store", Vary: "Cookie" };

export function linenJson(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: privateHeaders });
}

/** One place that turns a thrown error into words; nothing is reported as saved when it was not. */
export function linenFailure(error: unknown, fallback: string) {
  if (error instanceof LinenError) return linenJson({ error: error.message }, error.status);
  if (error instanceof ZodError) return linenJson({ error: error.issues[0]?.message || "Check what you entered and try again." }, 400);
  const message = error instanceof Error ? error.message : "";
  if (message === "UNAUTHORIZED") return linenJson({ error: "Sign in again." }, 401);
  if (message === "FORBIDDEN") return linenJson({ error: "Your account cannot do this." }, 403);
  return linenJson({ error: fallback }, 500);
}

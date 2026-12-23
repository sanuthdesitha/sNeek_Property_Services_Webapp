import { NextResponse } from "next/server";
import { Role } from "@prisma/client";
import { requireRole } from "@/lib/auth/session";
import { runStorageCheck } from "@/lib/uploads/storage-check";

export const dynamic = "force-dynamic";

/**
 * Writes, reads back and deletes one tiny file in photo storage with the same
 * keys the upload routes use, and reports the step that failed and why.
 * Administrators run it from System health when uploads fail.
 */
export async function POST() {
  try {
    await requireRole([Role.ADMIN]);
  } catch (err: any) {
    const status = err?.message === "UNAUTHORIZED" ? 401 : 403;
    return NextResponse.json({ error: err?.message ?? "FORBIDDEN" }, { status });
  }
  const result = await runStorageCheck();
  return NextResponse.json(result, { status: result.ok ? 200 : 503 });
}

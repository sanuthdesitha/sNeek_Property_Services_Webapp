import { NextResponse } from "next/server";
import { Role } from "@prisma/client";
import { requireRole } from "@/lib/auth/session";
import { renderPdfFromHtml } from "@/lib/reports/pdf";
import { describePdfFailure } from "@/lib/reports/pdf-failure";

export const dynamic = "force-dynamic";

/**
 * Renders a one-line test PDF and reports whether this server can make PDFs,
 * how long it took and, on failure, why. Administrators use it after a
 * deployment to confirm quotes, invoices and reports will render.
 */
export async function GET() {
  try {
    await requireRole([Role.ADMIN]);
  } catch (err: any) {
    const status = err?.message === "UNAUTHORIZED" ? 401 : 403;
    return NextResponse.json({ error: err?.message ?? "FORBIDDEN" }, { status });
  }
  const startedAt = Date.now();
  try {
    const pdf = await renderPdfFromHtml("<h1>PDF check</h1><p>This server can create PDFs.</p>", "PDF self-check");
    const isPdf = pdf.subarray(0, 5).toString("latin1") === "%PDF-";
    return NextResponse.json({ ok: isPdf, bytes: pdf.length, ms: Date.now() - startedAt }, { status: isPdf ? 200 : 503 });
  } catch (err) {
    return NextResponse.json({ ok: false, ms: Date.now() - startedAt, reason: describePdfFailure(err) }, { status: 503 });
  }
}

import { NextResponse } from "next/server";
import { logger } from "@/lib/logger";
import { describePdfFailure } from "@/lib/reports/pdf-failure";

/**
 * The answer when a PDF could not be rendered. It is an explicit error, never
 * the document's HTML: a browser saving that HTML under a .pdf name produced
 * files that would not open (2026-12-19).
 */
export function pdfUnavailableResponse(err: unknown, context: string): NextResponse {
  const reason = describePdfFailure(err);
  logger.error({ reason, context }, "PDF render failed");
  return NextResponse.json(
    {
      error: "The PDF could not be created right now. Please try again in a minute; if it keeps failing, the PDF service needs attention.",
      code: "PDF_UNAVAILABLE",
      reason,
    },
    { status: 503 },
  );
}

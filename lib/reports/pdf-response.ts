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
      // The reason is in the message so a screenshot of the error says what
      // failed on the server (2026-12-19: production failures were invisible).
      error: `The PDF could not be created. Reason: ${reason}`,
      code: "PDF_UNAVAILABLE",
      reason,
    },
    { status: 503 },
  );
}

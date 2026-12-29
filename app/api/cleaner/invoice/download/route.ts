import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  buildCleanerInvoiceHtml,
  getCleanerInvoiceData,
  renderCleanerInvoicePdf,
} from "@/lib/cleaner/invoice";
import {
  invoiceErrorMessage,
  invoiceErrorStatus,
  invoiceFileStem,
  requireInvoicePayeeSession,
} from "@/lib/invoicing/access";
import { pdfUnavailableResponse } from "@/lib/reports/pdf-response";

// Payee = session.user.id, always. Never a caller-supplied id, which is what
// makes it safe for this route to serve QA inspectors as well as cleaners.

const schema = z.object({
  startDate: z.string().date().optional(),
  endDate: z.string().date().optional(),
  showSpentHours: z.boolean().optional(),
  showHours: z.boolean().optional(),
  jobComments: z.record(z.string(), z.string()).optional(),
  jobHourOverrides: z.record(z.string(), z.number().nonnegative()).optional(),
  excludedJobIds: z.array(z.string().min(1)).max(500).optional(),
  excludedRunIds: z.array(z.string().min(1)).max(500).optional(),
  // Approved pay adjustments the payee removed from this invoice. Never
  // stamped, so they stay owed and appear on the next one.
  excludedAdjustmentIds: z.array(z.string().min(1)).max(500).optional(),
  // Sent by the screen that shows the "finish every job" notice. Without it
  // the invoice keeps to finished jobs, so no started job is ever billed from
  // a screen that does not say the job must still be finished.
  includeStartedJobs: z.boolean().optional(),
  // Paused jobs the payee chose to add in the paused-jobs popup. A paused job
  // is never added without being named here.
  includedPausedJobIds: z.array(z.string().min(1)).max(500).optional(),
  // The payee's own amount (base pay) for a paused job they added. Checked
  // against the office's figure by getCleanerInvoiceData, which refuses a
  // higher, zero or non-numeric amount with a message naming the job.
  pausedJobAmounts: z
    .record(z.string().min(1), z.number())
    .refine((value) => Object.keys(value).length <= 500, "Too many paused job amounts.")
    .optional(),
  // When true the PDF is served with an inline disposition so it renders inside
  // the on-screen preview iframe instead of triggering a browser download.
  inline: z.boolean().optional(),
});

async function buildInvoicePdfResponse(
  input: {
    userId: string;
    startDate?: string;
    endDate?: string;
    showSpentHours?: boolean;
    showHours?: boolean;
    jobComments?: Record<string, string>;
    jobHourOverrides?: Record<string, number>;
    excludedJobIds?: string[];
    excludedRunIds?: string[];
    excludedAdjustmentIds?: string[];
    includeStartedJobs?: boolean;
    includedPausedJobIds?: string[];
    pausedJobAmounts?: Record<string, number>;
  },
  opts: { inline?: boolean } = {}
) {
  const data = await getCleanerInvoiceData({ ...input, excludeInvoicedJobs: true });
  const html = buildCleanerInvoiceHtml(data);
  let pdf: Buffer;
  try {
    pdf = await renderCleanerInvoicePdf(html);
  } catch (renderError) {
    return pdfUnavailableResponse(renderError, "cleaner invoice PDF");
  }
  const fileName = `${invoiceFileStem(data.payeeRole)}-${data.start
    .toISOString()
    .slice(0, 10)}-to-${data.end.toISOString().slice(0, 10)}.pdf`;

  return new NextResponse(new Uint8Array(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `${opts.inline ? "inline" : "attachment"}; filename=\"${fileName}\"`,
    },
  });
}

export async function GET(req: NextRequest) {
  try {
    const session = await requireInvoicePayeeSession();
    const { searchParams } = new URL(req.url);
    const startDate = searchParams.get("startDate") ?? undefined;
    const endDate = searchParams.get("endDate") ?? undefined;
    const showSpentHours = searchParams.get("showSpentHours") === "true";
    // Hours are shown unless explicitly turned off (?showHours=false).
    const showHours = searchParams.get("showHours") !== "false";
    const inline = searchParams.get("inline") === "1" || searchParams.get("inline") === "true";

    return await buildInvoicePdfResponse(
      {
        userId: session.user.id,
        startDate,
        endDate,
        showSpentHours,
        showHours,
      },
      { inline }
    );
  } catch (err: any) {
    return NextResponse.json(
      { error: invoiceErrorMessage(err?.message) },
      { status: invoiceErrorStatus(err?.message) }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const session = await requireInvoicePayeeSession();
    const body = schema.parse(await req.json().catch(() => ({})));
    return await buildInvoicePdfResponse(
      {
        userId: session.user.id,
        startDate: body.startDate,
        endDate: body.endDate,
        showSpentHours: body.showSpentHours,
        showHours: body.showHours,
        jobComments: body.jobComments,
        jobHourOverrides: body.jobHourOverrides,
        excludedJobIds: body.excludedJobIds,
        excludedRunIds: body.excludedRunIds,
        excludedAdjustmentIds: body.excludedAdjustmentIds,
        includeStartedJobs: body.includeStartedJobs === true,
        includedPausedJobIds: body.includedPausedJobIds,
        pausedJobAmounts: body.pausedJobAmounts,
      },
      { inline: body.inline }
    );
  } catch (err: any) {
    return NextResponse.json(
      { error: invoiceErrorMessage(err?.message) },
      { status: invoiceErrorStatus(err?.message) }
    );
  }
}

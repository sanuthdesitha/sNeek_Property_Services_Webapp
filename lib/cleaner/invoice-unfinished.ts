import "server-only";
/**
 * Jobs on a sent cleaner invoice that are still not finished (2026-12-20).
 * Read for the office list ("3 not finished") and the payee's own list
 * ("3 jobs still to finish"). A job counts while its part-payment line is
 * still on the invoice and the job itself is not finished; a job the office
 * held, or one finished since, does not.
 */
import { db } from "@/lib/db";
import { invoiceWorkState, partJobIdsOf } from "./invoice-started-jobs";

export type UnfinishedInvoiceJob = {
  jobId: string;
  jobNumber: string | null;
  propertyName: string | null;
  state: "IN_PROGRESS" | "PAUSED" | "WAITING_APPROVAL" | "OTHER";
};

/** Part-paid jobs whose line is still stored on the snapshot. */
export function partJobIdsOnInvoice(lineData: unknown): string[] {
  const lines = (lineData as { lines?: unknown } | null)?.lines;
  if (!Array.isArray(lines)) return partJobIdsOf(lineData);
  const marked = new Set(lines.map((line) => (line as { partJobId?: unknown } | null)?.partJobId).filter((id): id is string => typeof id === "string"));
  return partJobIdsOf(lineData).filter((jobId) => marked.has(jobId));
}

export async function unfinishedJobsBySubmission(rows: Array<{ id: string; lineData: unknown }>): Promise<Map<string, UnfinishedInvoiceJob[]>> {
  const partIds = new Map<string, string[]>();
  for (const row of rows) {
    const ids = partJobIdsOnInvoice(row.lineData);
    if (ids.length) partIds.set(row.id, ids);
  }
  const result = new Map<string, UnfinishedInvoiceJob[]>();
  if (partIds.size === 0) return result;
  const allIds = Array.from(new Set(Array.from(partIds.values()).flat()));
  const jobs = await db.job.findMany({
    where: { id: { in: allIds } },
    select: { id: true, jobNumber: true, status: true, property: { select: { name: true } } },
  });
  const byId = new Map(jobs.map((job) => [job.id, job]));
  partIds.forEach((ids, submissionId) => {
    const open: UnfinishedInvoiceJob[] = [];
    for (const jobId of ids) {
      const job = byId.get(jobId);
      if (!job) continue;
      const state = invoiceWorkState(job.status);
      if (state === "FINISHED") continue;
      open.push({
        jobId,
        jobNumber: job.jobNumber ?? null,
        propertyName: job.property?.name ?? null,
        state: String(job.status) === "WAITING_CONTINUATION_APPROVAL" ? "WAITING_APPROVAL" : state === "STARTED" ? "IN_PROGRESS" : state === "PAUSED" ? "PAUSED" : "OTHER",
      });
    }
    result.set(submissionId, open);
  });
  return result;
}

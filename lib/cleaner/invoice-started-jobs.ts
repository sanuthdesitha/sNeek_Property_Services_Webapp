/**
 * Started jobs on a cleaner's invoice (owner request 2026-12-20). Pure.
 *
 * A job that has been started but not finished may go on the invoice at the
 * time recorded so far. A paused job goes on only when the cleaner ticks it.
 * The job stays owed for the rest: once it is finished, the next invoice
 * carries the normal pay for the job less what earlier invoices already paid.
 *
 * What an invoice part-paid is kept in its snapshot as `partJobs`
 * (jobId → base amount paid and hours). The job id is also in `jobIds`, as for
 * every other job line, so office review, amendments and release keep working.
 */
import { JobStatus } from "@prisma/client";

/** Finished work: paid on the normal rule. */
export const FINISHED_JOB_STATUSES: JobStatus[] = [
  JobStatus.SUBMITTED,
  JobStatus.QA_REVIEW,
  JobStatus.COMPLETED,
  JobStatus.INVOICED,
];

/** Started and not paused: always offered on the invoice. */
export const STARTED_JOB_STATUSES: JobStatus[] = [JobStatus.IN_PROGRESS, JobStatus.WAITING_CONTINUATION_APPROVAL];

/** Paused: offered in the popup; on the invoice only when the cleaner adds it. */
export const PAUSED_JOB_STATUSES: JobStatus[] = [JobStatus.PAUSED];

export type InvoiceWorkState = "FINISHED" | "STARTED" | "PAUSED";

export function invoiceWorkState(status: JobStatus): InvoiceWorkState | null {
  if (FINISHED_JOB_STATUSES.includes(status)) return "FINISHED";
  if (STARTED_JOB_STATUSES.includes(status)) return "STARTED";
  if (PAUSED_JOB_STATUSES.includes(status)) return "PAUSED";
  return null;
}

export type PartJobRecord = { paidBase: number; hours: number; state: Exclude<InvoiceWorkState, "FINISHED"> };

export type PriorJobPayments = {
  /** Jobs an earlier invoice billed in full: never offered again. */
  fullyInvoiced: Set<string>;
  /** Base pay already invoiced for jobs that were unfinished at the time. */
  partPaidBase: Map<string, number>;
};

function partJobsOf(lineData: unknown): Record<string, PartJobRecord> {
  const raw = (lineData as { partJobs?: unknown } | null)?.partJobs;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, PartJobRecord> = {};
  for (const [jobId, value] of Object.entries(raw as Record<string, unknown>)) {
    const row = value as Partial<PartJobRecord> | null;
    const paidBase = Number(row?.paidBase);
    if (!Number.isFinite(paidBase) || paidBase < 0) continue;
    out[jobId] = { paidBase, hours: Number(row?.hours) || 0, state: row?.state === "PAUSED" ? "PAUSED" : "STARTED" };
  }
  return out;
}

function jobIdsOf(lineData: unknown): string[] {
  const ids = (lineData as { jobIds?: unknown } | null)?.jobIds;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
}

/** Marks a stored bill line as the part payment of one unfinished job. */
export type PartLineMarker = { partJobId: string; partExtras: number };

/** The marker a job line carries when the job was unfinished at the time. */
export function partLineMarker(row: { jobId: string; amount: number; baseAmount: number }): PartLineMarker {
  return { partJobId: row.jobId, partExtras: roundCents(Number(row.amount) - Number(row.baseAmount)) };
}

/** Jobs this snapshot billed while they were unfinished. */
export function partJobIdsOf(lineData: unknown): string[] {
  const parts = partJobsOf(lineData);
  return jobIdsOf(lineData).filter((jobId) => Boolean(parts[jobId]));
}

/**
 * Base pay one snapshot paid for an unfinished job. Read from the stored line
 * when lines exist, so an office amendment of that line (or its removal) is
 * what counts; the figure kept at send time is used only for a snapshot with
 * no lines.
 */
function partPaidInSnapshot(lineData: unknown, jobId: string, record: PartJobRecord): number {
  const lines = (lineData as { lines?: unknown } | null)?.lines;
  if (!Array.isArray(lines)) return record.paidBase;
  const line = lines.find((row) => (row as { partJobId?: unknown } | null)?.partJobId === jobId) as
    | { quantity?: unknown; unitAmount?: unknown; partExtras?: unknown }
    | undefined;
  if (!line) return 0;
  const unit = Number(line.unitAmount);
  const quantity = line.quantity === undefined ? 1 : Number(line.quantity);
  if (!Number.isFinite(unit) || !Number.isFinite(quantity)) return record.paidBase;
  const extras = Number(line.partExtras);
  return Math.max(0, roundCents(unit * quantity - (Number.isFinite(extras) ? extras : 0)));
}

/** Reads earlier invoice snapshots (already filtered to ones that still count). */
export function priorJobPayments(snapshots: unknown[]): PriorJobPayments {
  const fullyInvoiced = new Set<string>();
  const partPaidBase = new Map<string, number>();
  for (const lineData of snapshots) {
    const parts = partJobsOf(lineData);
    for (const jobId of jobIdsOf(lineData)) {
      const part = parts[jobId];
      if (!part) {
        fullyInvoiced.add(jobId);
        continue;
      }
      const paid = partPaidInSnapshot(lineData, jobId, part);
      partPaidBase.set(jobId, roundCents((partPaidBase.get(jobId) ?? 0) + paid));
    }
  }
  fullyInvoiced.forEach((jobId) => partPaidBase.delete(jobId));
  return { fullyInvoiced, partPaidBase };
}

/** The words printed beside a job line that is not a plain finished job. */
export function invoiceJobNote(row: { workState?: InvoiceWorkState | null; alreadyPaidBase?: number | null }): string | null {
  const paid = Number(row.alreadyPaidBase ?? 0);
  const paidText = paid > 0 ? `$${paid.toFixed(2)} already invoiced` : null;
  if (row.workState === "STARTED" || row.workState === "PAUSED") {
    const state = row.workState === "PAUSED" ? "Paused, not finished" : "Started, not finished";
    return `${state}: time recorded so far${paidText ? `, less ${paidText}` : ""}`;
  }
  return paidText ? `Balance of this job, less ${paidText}` : null;
}

/**
 * Hours an unfinished job is paid for: the time recorded so far, never more
 * than this cleaner's share of the allocated time (an unfinished job must not
 * pay more than the finished one would). With no allocated time the recorded
 * time stands.
 */
export function unfinishedPaidHours(input: { recordedHours: number; allocatedHours: number | null | undefined; split: number }): number {
  const recorded = Math.max(0, Number(input.recordedHours) || 0);
  const allocated = Number(input.allocatedHours ?? 0);
  if (!Number.isFinite(allocated) || allocated <= 0) return roundHours(recorded);
  return roundHours(Math.min(recorded, allocated / Math.max(1, Math.floor(input.split || 1))));
}

/** What is still owed on a base amount after earlier part payments. Never negative. */
export function baseStillOwed(base: number, alreadyPaid: number): number {
  return Math.max(0, roundCents(base - Math.max(0, alreadyPaid)));
}

function roundCents(value: number): number {
  return Math.round(value * 100) / 100;
}

function roundHours(value: number): number {
  return Math.round(value * 100) / 100;
}

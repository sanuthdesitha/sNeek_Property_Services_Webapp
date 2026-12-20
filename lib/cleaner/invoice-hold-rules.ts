/**
 * "Hold job" on a cleaner invoice (owner request 2026-12-20, board "Office
 * review of a cleaner invoice"). Pure.
 *
 * A job that was not finished when the invoice was sent can be taken off the
 * invoice by the office before approval. The job goes back to the cleaner: it
 * is no longer claimed by this invoice, so the whole job is owed on a later
 * invoice once it is finished. An approved invoice is not rewritten, so a hold
 * is only possible while the invoice is Submitted.
 *
 * The hold is stored as an office amendment (a revision with the lines before
 * and after, an audit row and the payee's notice); this file works out which
 * lines stay and what the snapshot looks like afterwards.
 */
import type { AmendLineInput } from "./invoice-amend-rules";
import { readStoredLines } from "./invoice-amend-rules";

/** One job the office held, kept on the snapshot so the screens can say so. */
export type HeldJobRecord = { jobId: string; amount: number; description: string; revision: number; at: string };

export type HoldPlan = {
  /** Every line that stays, unchanged, in its stored order. */
  lines: AmendLineInput[];
  /** Total hours once the held jobs' recorded time is taken off. */
  hours: number;
  held: Array<{ jobId: string; amount: number; description: string }>;
  /** The snapshot's job list without the held jobs. */
  jobIds: string[];
  /** The snapshot's part-payment records without the held jobs. */
  partJobs: Record<string, unknown>;
};

export type HoldResult = { ok: true; plan: HoldPlan } | { ok: false; status: 400 | 409; reason: string };

export const HOLD_STATUS_REFUSAL =
  "A job can be held only while the invoice is Submitted. An approved invoice is not rewritten; reverse it or correct the money with a pay adjustment.";

function cents(value: number): number {
  return Math.round(value * 100);
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** The held jobs already recorded on a snapshot. */
export function heldJobsOf(lineData: unknown): HeldJobRecord[] {
  const raw = recordOf(lineData).heldJobs;
  if (!Array.isArray(raw)) return [];
  const held: HeldJobRecord[] = [];
  for (const item of raw) {
    const row = recordOf(item);
    if (typeof row.jobId !== "string") continue;
    const amount = Number(row.amount);
    held.push({
      jobId: row.jobId,
      amount: Number.isFinite(amount) ? amount : 0,
      description: typeof row.description === "string" ? row.description : "Job",
      revision: Number(row.revision) || 0,
      at: typeof row.at === "string" ? row.at : "",
    });
  }
  return held;
}

/**
 * Which lines stay when the given unfinished jobs are held. Refused when a job
 * is not an unfinished job on this invoice, when a stored line cannot be read,
 * or when nothing would be left (send the invoice back for changes instead).
 */
export function planHold(input: { lineData: unknown; storedHours: number; jobIds: readonly string[] }): HoldResult {
  const wanted = new Set(input.jobIds);
  if (wanted.size === 0) return { ok: false, status: 400, reason: "Choose at least one job to hold." };
  const stored = readStoredLines(input.lineData);
  if (stored.unreadable > 0) {
    return { ok: false, status: 409, reason: `${stored.unreadable} stored line(s) have no readable amount, so a job cannot be held safely. Ask for changes instead.` };
  }
  const data = recordOf(input.lineData);
  const partJobs = recordOf(data.partJobs);
  const lines: AmendLineInput[] = [];
  const held: HoldPlan["held"] = [];
  let heldHours = 0;
  stored.lines.forEach((line, index) => {
    const partJobId = typeof line.extra.partJobId === "string" ? line.extra.partJobId : null;
    if (partJobId && wanted.has(partJobId)) {
      held.push({ jobId: partJobId, amount: cents(line.quantity * line.unitAmount) / 100, description: line.description });
      heldHours += Number(recordOf(partJobs[partJobId]).hours) || 0;
      return;
    }
    lines.push({ sourceIndex: index, description: line.description, quantity: line.quantity, unitAmount: line.unitAmount });
  });
  const found = new Set(held.map((row) => row.jobId));
  const missing = Array.from(wanted).filter((jobId) => !found.has(jobId));
  if (missing.length > 0) {
    return { ok: false, status: 409, reason: "A chosen job is not an unfinished job on this invoice any more. Reload the invoice and try again." };
  }
  if (lines.length === 0) {
    return { ok: false, status: 409, reason: "Holding these jobs would leave nothing on the invoice. Ask for changes instead, so the cleaner sends a new invoice when the jobs are finished." };
  }
  const jobIds = (Array.isArray(data.jobIds) ? data.jobIds : []).filter((id): id is string => typeof id === "string" && !wanted.has(id));
  const remainingParts: Record<string, unknown> = {};
  for (const [jobId, record] of Object.entries(partJobs)) {
    if (!wanted.has(jobId)) remainingParts[jobId] = record;
  }
  const hours = Math.max(0, Math.round((Number(input.storedHours) - heldHours) * 100) / 100);
  return { ok: true, plan: { lines, hours, held, jobIds, partJobs: remainingParts } };
}

/** The reason stored on the revision and sent to the payee. */
export function holdReason(count: number): string {
  const jobs = count === 1 ? "1 job that is not finished was" : `${count} jobs that are not finished were`;
  return `${jobs} taken off this invoice by the office. Finish the work and submit the form; the whole job then goes on your next invoice.`;
}

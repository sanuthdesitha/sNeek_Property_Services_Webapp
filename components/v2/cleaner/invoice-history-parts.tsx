"use client";

/**
 * Parts of the payee's "My submitted invoices" list (board "My invoices",
 * 2026-12-20): the four steps of a sent invoice, and the line that says which
 * jobs on it are still not finished. Finishing them and submitting the forms
 * is compulsory; the invoice itself is not held back by them.
 */
import * as React from "react";
import { EButton } from "@/components/v2/ui/primitives";
import { EStageBar } from "@/components/v2/ui/stage-bar";
import { EToneNotice } from "@/components/v2/ui/tone-band";
import { payeeInvoiceSteps, type PayeeStepFacts } from "@/lib/cleaner/invoice-payee-steps";

export type UnfinishedJobView = {
  jobId: string;
  jobNumber: string | null;
  propertyName: string | null;
  state: "IN_PROGRESS" | "PAUSED" | "WAITING_APPROVAL" | "OTHER";
};

const STATE_WORDS: Record<UnfinishedJobView["state"], string> = {
  IN_PROGRESS: "in progress",
  PAUSED: "paused",
  WAITING_APPROVAL: "waiting for approval",
  OTHER: "not finished",
};

export function InvoiceSteps({ invoice }: { invoice: PayeeStepFacts }) {
  const steps = payeeInvoiceSteps(invoice);
  if (!steps) return null;
  return <EStageBar label="Invoice steps" stages={steps} className="mt-2.5" />;
}

export function invoicePdfHref(submissionId: string): string {
  return `/api/cleaner/invoice/submissions/${submissionId}/pdf?inline=1`;
}

/**
 * "3 jobs still to finish." with each job and a way to open it. `jobs` is null
 * when the jobs could not be read: that is said, never shown as none.
 */
export function UnfinishedJobsLine({ jobs, heldJobCount, canOpenJobs }: { jobs: UnfinishedJobView[] | null | undefined; heldJobCount?: number; canOpenJobs: boolean }) {
  const held = Number(heldJobCount ?? 0);
  if (jobs === undefined) return null;
  if (jobs === null) {
    return <p className="mt-2.5 text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">The jobs on this invoice could not be checked just now. Reload to see whether any still need finishing.</p>;
  }
  if (jobs.length === 0 && held === 0) return null;
  return (
    <div className="mt-2.5 space-y-2">
      {jobs.length > 0 ? (
        <EToneNotice tone="attention" title={`${jobs.length} job${jobs.length === 1 ? "" : "s"} still to finish`}>
          <p>Finishing {jobs.length === 1 ? "it" : "them"} and submitting the form{jobs.length === 1 ? "" : "s"} is compulsory. This invoice paid the time recorded so far; the rest goes on your next invoice once the job is finished.</p>
          <ul className="mt-2 space-y-1.5">
            {jobs.map((job) => (
              <li key={job.jobId} className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 break-words">
                  {job.propertyName ?? "Job"}
                  {job.jobNumber ? ` · ${job.jobNumber}` : ""} · {STATE_WORDS[job.state]}
                </span>
                {canOpenJobs ? (
                  <EButton asChild size="sm" variant="outline">
                    <a href={`/v2/cleaner/jobs/${job.jobId}`}>Finish job</a>
                  </EButton>
                ) : null}
              </li>
            ))}
          </ul>
        </EToneNotice>
      ) : null}
      {held > 0 ? (
        <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
          The office took {held} unfinished job{held === 1 ? "" : "s"} off this invoice. Finish {held === 1 ? "it" : "them"} and submit the form; the whole job then goes on your next invoice.
        </p>
      ) : null}
    </div>
  );
}

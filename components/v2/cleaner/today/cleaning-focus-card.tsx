/**
 * Today: the cleaning focus on this cleaner's jobs today, as a priority list
 * (pilot "Cleaning focus"; 2026-12-18). Each focus the office set for the
 * job's property and job type shows with the jobs it applies to. Server-
 * rendered from `cleanerDashboardFocus`; nothing is drawn when no job today
 * has a focus or the pilot is off.
 */
import Link from "next/link";
import { Sparkles } from "lucide-react";
import { ECard, ECardBody } from "@/components/v2/ui/primitives";
import { toneNoticeClass } from "@/components/v2/ui/tone-band";
import { formatDateRange } from "@/lib/cleaning-focus/model";
import type { DashboardFocus, DashboardFocusItem } from "@/lib/cleaning-focus/job";

export function CleaningFocusCard({ focus }: { focus: DashboardFocus }) {
  if (focus.status === "none") return null;
  if (focus.status === "unavailable") {
    return (
      <p role="status" className={`rounded-[var(--e-radius)] ${toneNoticeClass("attention")} p-3 text-[0.8125rem]`}>
        The cleaning focus could not be loaded. It shows in Wrap up on each job that has one.
      </p>
    );
  }
  return (
    <section aria-labelledby="today-cleaning-focus">
      <ECard>
        <ECardBody className="space-y-3 pt-5">
          <h2 id="today-cleaning-focus" className="e-eyebrow flex items-center gap-1.5">
            <Sparkles aria-hidden className="h-3.5 w-3.5 text-[hsl(var(--e-gold))]" /> Priority today: cleaning focus
          </h2>
          {focus.items.map((item) => (
            <FocusItem key={item.focusId} item={item} />
          ))}
          <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
            Not on the general cleaning list. It keeps these properties in very good condition. If it needs extra time, tell the office.
          </p>
        </ECardBody>
      </ECard>
    </section>
  );
}

function FocusItem({ item }: { item: DashboardFocusItem }) {
  return (
    <div className="space-y-1.5 border-t border-[hsl(var(--e-border))] pt-3 first:border-t-0 first:pt-0">
      <p className="text-[1.0625rem] font-[650] [overflow-wrap:anywhere]">{item.title}</p>
      <p className="whitespace-pre-wrap text-[0.875rem] text-[hsl(var(--e-text-secondary))] [overflow-wrap:anywhere]">{item.instructions}</p>
      <ul className="space-y-1" aria-label={`Today's jobs with ${item.title}`}>
        {item.jobs.map((job) => (
          <li key={job.jobId}>
            <Link href={`/v2/cleaner/jobs/${encodeURIComponent(job.jobId)}`} className="flex min-h-11 items-center gap-2 rounded-[var(--e-radius)] border border-[hsl(var(--e-border))] px-3 text-[0.875rem] hover:bg-[hsl(var(--e-muted))]">
              <span className="tabular-nums text-[hsl(var(--e-text-secondary))]">{job.time ?? "TBC"}</span>
              <span className="min-w-0 font-[600] [overflow-wrap:anywhere]">{job.propertyName}</span>
            </Link>
          </li>
        ))}
      </ul>
      <p className="text-[0.75rem] text-[hsl(var(--e-muted-foreground))]">
        {item.heading} · {formatDateRange(item.startDate, item.endDate)}
        {item.proofRequired ? " · Add a photo in Wrap up" : ""}
      </p>
    </div>
  );
}

/**
 * Checklist learning suggestions (step 5, 2026-12-20): the rules that turn a
 * property's recent cleans and QA results into proposals for its live
 * checklist. Pure and rule-based (no AI); the service records them, and the
 * office decides. A proposal never changes the checklist by itself.
 *
 * - Repeated N/A: an item answered N/A in at least NA_MIN of the last
 *   NA_WINDOW cleans of the job type here → propose "Not done here".
 * - QA failures: the same QA issue category failed at least QA_MIN times in
 *   QA_WINDOW_DAYS for the job type here → propose a property task with a
 *   proof photo. QA forms group items by area, so this names the area, not
 *   one checklist item.
 *
 * Evidence after a decision: once a suggestion for an item or category has
 * been accepted or dismissed, only cleans or QA results after that decision
 * count, so a dismissed proposal returns only on new evidence.
 */

export const NA_WINDOW = 5;
export const NA_MIN = 3;
export const QA_WINDOW_DAYS = 90;
export const QA_MIN = 3;

/** The live checklist value a cleaner stores for "N/A" on a yes/no item. */
export const NA_ANSWER = "na";

export type SuggestionAction = "HIDE" | "ADD_TASK";

export type SubmissionFacts = {
  id: string;
  /** The job's reference (number) for the evidence list. */
  jobRef: string;
  createdAt: Date;
  /** Answers keyed by field id. */
  data: unknown;
};

export type HideCandidate = { id: string; label: string; section: string };

export type NaFinding = {
  fieldId: string;
  label: string;
  section: string;
  naCount: number;
  considered: number;
  jobRefs: string[];
  /** The newest submission counted: part of the evidence key. */
  newestSubmissionId: string;
};

function answers(data: unknown): Record<string, unknown> {
  return data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
}

/**
 * Items answered N/A in at least NA_MIN of the last NA_WINDOW cleans. Only
 * cleans after `decidedAt(fieldId)` count. Submissions may come in any order.
 */
export function findRepeatedNa(
  submissions: readonly SubmissionFacts[],
  candidates: readonly HideCandidate[],
  decidedAt: (fieldId: string) => Date | null,
): NaFinding[] {
  const newestFirst = [...submissions].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const findings: NaFinding[] = [];
  for (const candidate of candidates) {
    const after = decidedAt(candidate.id);
    const window = newestFirst.filter((row) => !after || row.createdAt > after).slice(0, NA_WINDOW);
    if (window.length < NA_MIN) continue;
    const na = window.filter((row) => answers(row.data)[candidate.id] === NA_ANSWER);
    if (na.length < NA_MIN) continue;
    findings.push({
      fieldId: candidate.id,
      label: candidate.label,
      section: candidate.section,
      naCount: na.length,
      considered: window.length,
      jobRefs: na.map((row) => row.jobRef),
      newestSubmissionId: na[0].id,
    });
  }
  return findings;
}

export type QaIssueFacts = { id: string; category: string; description: string; createdAt: Date; jobRef: string };

export type QaFinding = {
  category: string;
  categoryLabel: string;
  count: number;
  /** Up to three recent findings, newest first, for the task's instructions. */
  examples: string[];
  jobRefs: string[];
  newestIssueId: string;
};

/** QA categories failed at least QA_MIN times in the window, counting only after `decidedAt(category)`. */
export function findRepeatedQaFailures(
  issues: readonly QaIssueFacts[],
  now: Date,
  categoryLabel: (category: string) => string,
  decidedAt: (category: string) => Date | null,
): QaFinding[] {
  const since = now.getTime() - QA_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  const byCategory = new Map<string, QaIssueFacts[]>();
  for (const issue of issues) {
    if (issue.createdAt.getTime() < since) continue;
    const after = decidedAt(issue.category);
    if (after && issue.createdAt <= after) continue;
    byCategory.set(issue.category, [...(byCategory.get(issue.category) ?? []), issue]);
  }
  const findings: QaFinding[] = [];
  for (const [category, rows] of Array.from(byCategory.entries())) {
    if (rows.length < QA_MIN) continue;
    const newestFirst = [...rows].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    const examples = Array.from(new Set(newestFirst.map((row) => row.description.trim()).filter(Boolean))).slice(0, 3);
    findings.push({
      category,
      categoryLabel: categoryLabel(category),
      count: rows.length,
      examples,
      jobRefs: Array.from(new Set(newestFirst.map((row) => row.jobRef))),
      newestIssueId: newestFirst[0].id,
    });
  }
  return findings.sort((a, b) => b.count - a.count);
}

/** Evidence key prefixes: one per item or category, so a decision covers every later key with the same prefix. */
export function naKeyPrefix(jobType: string, fieldId: string): string {
  return `na:${jobType}:${fieldId}:`;
}

export function qaKeyPrefix(jobType: string, category: string): string {
  return `qa:${jobType}:${category}:`;
}

/** The task a QA finding proposes. */
export function qaTaskProposal(finding: QaFinding): { label: string; instructions: string } {
  const label = `Extra check: ${finding.categoryLabel}`.slice(0, 160);
  const found = finding.examples.length > 0 ? ` QA found: ${finding.examples.join("; ")}.` : "";
  return { label, instructions: `Check this area again before you finish and take a photo.${found}`.slice(0, 2000) };
}

export function naWhy(finding: NaFinding, jobTypeLabel: string): string {
  return `Answered N/A in ${finding.naCount} of the last ${finding.considered} ${jobTypeLabel} cleans here (${finding.jobRefs.join(", ")}).`;
}

export function qaWhy(finding: QaFinding, jobTypeLabel: string): string {
  return `QA failed “${finding.categoryLabel}” ${finding.count} times in ${QA_WINDOW_DAYS} days on ${jobTypeLabel} jobs here (${finding.jobRefs.slice(0, 5).join(", ")}).`;
}

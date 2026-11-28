/**
 * The "Needs review" list's shapes and query (pilot "Review flags and Needs
 * review list", 2026-11-28). Plain module: shared by the route and the tab.
 */
import type { ReviewFlag, ReviewUnknown, TimeCheck } from "./flags";

export const NEEDS_REVIEW_PAGE_SIZE = 25;

/** "2 h 05 min" / "45 min". */
export function formatMinutes(total: number): string {
  const minutes = Math.max(0, Math.round(total));
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} min`;
}

/** Submissions read per period (newest first); the list says when more exist. */
export const NEEDS_REVIEW_READ_CAP = 600;

export const REVIEW_STATUSES = ["open", "reviewed", "all"] as const;
export type ReviewStatusFilter = (typeof REVIEW_STATUSES)[number];
export const REVIEW_STATUS_LABEL: Record<ReviewStatusFilter, string> = { open: "Not reviewed", reviewed: "Reviewed", all: "All" };

export const REVIEW_KINDS = ["flagged", "sample"] as const;
export type ReviewKindFilter = (typeof REVIEW_KINDS)[number];
export const REVIEW_KIND_LABEL: Record<ReviewKindFilter, string> = { flagged: "Flagged", sample: "Random sample" };

export const REVIEW_OUTCOMES = ["REVIEWED", "QA_ISSUE_RAISED"] as const;
export type ReviewOutcome = (typeof REVIEW_OUTCOMES)[number];

export type ReviewFilters = {
  status: ReviewStatusFilter;
  kind: ReviewKindFilter | "";
  propertyId: string;
  cleanerId: string;
  q: string;
};

export const EMPTY_REVIEW_FILTERS: ReviewFilters = { status: "open", kind: "", propertyId: "", cleanerId: "", q: "" };

export class ReviewQueryError extends Error {}

/** The list's own filters from a query string. `strict` refuses unknown values (the API); the browser drops them. */
export function parseReviewFilters(params: URLSearchParams, strict: boolean): ReviewFilters {
  const pick = <T extends string>(key: string, allowed: readonly T[], fallback: T | ""): T | "" => {
    const value = params.get(key)?.trim() ?? "";
    if (!value) return fallback;
    if ((allowed as readonly string[]).includes(value)) return value as T;
    if (strict) throw new ReviewQueryError(`Unknown ${key} "${value.slice(0, 40)}".`);
    return fallback;
  };
  return {
    status: (pick("reviewStatus", REVIEW_STATUSES, "open") || "open") as ReviewStatusFilter,
    kind: pick("reviewKind", REVIEW_KINDS, ""),
    propertyId: (params.get("propertyId") ?? "").trim().slice(0, 128),
    cleanerId: (params.get("cleanerId") ?? "").trim().slice(0, 128),
    q: (params.get("q") ?? "").trim().slice(0, 120),
  };
}

export type ReviewDecisionView = {
  outcome: ReviewOutcome;
  reviewedAt: string;
  reviewedBy: string;
  qaIssueHref: string | null;
};

export type ReviewRow = {
  submissionId: string;
  jobId: string;
  jobNumber: string;
  jobHref: string;
  submittedAt: string;
  propertyId: string;
  propertyName: string;
  cleaners: Array<{ id: string; name: string }>;
  time: TimeCheck;
  flags: ReviewFlag[];
  unknowns: ReviewUnknown[];
  sampled: boolean;
  review: ReviewDecisionView | null;
};

export type ReviewResponse = {
  rows: ReviewRow[];
  total: number;
  page: number;
  pageSize: number;
  counts: { open: number; reviewed: number; checked: number };
  /** More submissions in the period than were read: only the newest were checked. */
  truncated: boolean;
  thresholds: { readable: boolean; shortSharePercent: number; sampleOneIn: number; estimateSet: boolean };
  categories: Array<{ key: string; label: string }>;
  canDecide: boolean;
};

-- "Needs review" list (2026-11-28, pilot "Review flags and Needs review list"):
-- the office's decision on one cleaner submission (reviewed, or a QA issue
-- raised), one row per submission, decided once. Flags are worked out when the
-- list is read and are not stored.
-- Additive: one new table. No existing table or row changes.

-- CreateTable
CREATE TABLE "SubmissionReview" (
    "id" TEXT NOT NULL,
    "submissionId" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "qaIssueId" TEXT,
    "note" TEXT,
    "shown" JSONB,
    "reviewedById" TEXT NOT NULL,
    "reviewedRole" TEXT NOT NULL,
    "requestKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SubmissionReview_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SubmissionReview_submissionId_key" ON "SubmissionReview"("submissionId");

-- CreateIndex
CREATE INDEX "SubmissionReview_createdAt_idx" ON "SubmissionReview"("createdAt");

-- CreateIndex
CREATE INDEX "SubmissionReview_jobId_idx" ON "SubmissionReview"("jobId");

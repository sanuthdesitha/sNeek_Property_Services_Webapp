-- QA 48-hour clock (2026-11-28, pilot "QA fix reminders"): one row per QA issue
-- and notice (36 h reminder, 48 h overdue alert), claimed before anything is
-- queued so each notice goes once per issue across sweeps and restarts.
-- Additive: one new table. No existing table or row changes.

-- CreateTable
CREATE TABLE "QaFixNotice" (
    "id" TEXT NOT NULL,
    "qaIssueId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'CLAIMED',
    "outcomes" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "QaFixNotice_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "QaFixNotice_createdAt_idx" ON "QaFixNotice"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "QaFixNotice_qaIssueId_kind_key" ON "QaFixNotice"("qaIssueId", "kind");

-- Checklist learning suggestions (step 5, 2026-12-20): proposals only, decided by the office.
-- CreateEnum
CREATE TYPE "ChecklistSuggestionKind" AS ENUM ('REPEATED_NA', 'QA_FAILURES', 'CLEANER');

-- CreateEnum
CREATE TYPE "ChecklistSuggestionStatus" AS ENUM ('PENDING', 'ACCEPTED', 'DISMISSED');

-- CreateTable
CREATE TABLE "ChecklistSuggestion" (
    "id" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "jobType" "JobType" NOT NULL,
    "kind" "ChecklistSuggestionKind" NOT NULL,
    "action" TEXT NOT NULL,
    "evidenceKey" TEXT NOT NULL,
    "fieldId" TEXT,
    "label" TEXT NOT NULL,
    "instructions" TEXT,
    "requiresPhoto" BOOLEAN NOT NULL DEFAULT false,
    "why" TEXT NOT NULL,
    "evidence" JSONB,
    "jobId" TEXT,
    "requestedById" TEXT,
    "requestKey" TEXT,
    "status" "ChecklistSuggestionStatus" NOT NULL DEFAULT 'PENDING',
    "decidedById" TEXT,
    "decidedByRole" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChecklistSuggestion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ChecklistSuggestion_propertyId_status_jobType_idx" ON "ChecklistSuggestion"("propertyId", "status", "jobType");

-- CreateIndex
CREATE UNIQUE INDEX "ChecklistSuggestion_propertyId_evidenceKey_key" ON "ChecklistSuggestion"("propertyId", "evidenceKey");

-- CreateIndex
CREATE UNIQUE INDEX "ChecklistSuggestion_requestedById_requestKey_key" ON "ChecklistSuggestion"("requestedById", "requestKey");

-- AddForeignKey
ALTER TABLE "ChecklistSuggestion" ADD CONSTRAINT "ChecklistSuggestion_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- What a suggestion proposes.
ALTER TABLE "ChecklistSuggestion" ADD CONSTRAINT "ChecklistSuggestion_action_check" CHECK ("action" IN ('HIDE', 'ADD_TASK'));

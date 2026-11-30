-- Cleaning focus (pilot "Cleaning focus", 2026-11-30): the office's focus periods,
-- which cleaner read the popup on which job, and the proof per job.
-- Additive: three new tables. No existing table or row changes.

-- CreateTable
CREATE TABLE "CleaningFocus" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "instructions" TEXT NOT NULL,
    "startDate" DATE NOT NULL,
    "endDate" DATE NOT NULL,
    "proofRequired" BOOLEAN NOT NULL DEFAULT true,
    "allProperties" BOOLEAN NOT NULL DEFAULT true,
    "propertyIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdById" TEXT NOT NULL,
    "createdByRole" "Role" NOT NULL,
    "updatedById" TEXT,
    "updatedByRole" "Role",
    "endedAt" TIMESTAMP(3),
    "endedOn" DATE,
    "endedById" TEXT,
    "endedByRole" "Role",
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CleaningFocus_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CleaningFocusSeen" (
    "id" TEXT NOT NULL,
    "focusId" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "seenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CleaningFocusSeen_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CleaningFocusProof" (
    "id" TEXT NOT NULL,
    "focusId" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "photoKeys" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "removedPhotoKeys" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "notPossibleReason" TEXT,
    "recordedById" TEXT NOT NULL,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CleaningFocusProof_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CleaningFocus_startDate_endDate_idx" ON "CleaningFocus"("startDate", "endDate");

-- CreateIndex
CREATE INDEX "CleaningFocusSeen_jobId_idx" ON "CleaningFocusSeen"("jobId");

-- CreateIndex
CREATE UNIQUE INDEX "CleaningFocusSeen_focusId_jobId_userId_key" ON "CleaningFocusSeen"("focusId", "jobId", "userId");

-- CreateIndex
CREATE INDEX "CleaningFocusProof_jobId_idx" ON "CleaningFocusProof"("jobId");

-- CreateIndex
CREATE UNIQUE INDEX "CleaningFocusProof_focusId_jobId_key" ON "CleaningFocusProof"("focusId", "jobId");

-- AddForeignKey
ALTER TABLE "CleaningFocusSeen" ADD CONSTRAINT "CleaningFocusSeen_focusId_fkey" FOREIGN KEY ("focusId") REFERENCES "CleaningFocus"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CleaningFocusProof" ADD CONSTRAINT "CleaningFocusProof_focusId_fkey" FOREIGN KEY ("focusId") REFERENCES "CleaningFocus"("id") ON DELETE CASCADE ON UPDATE CASCADE;


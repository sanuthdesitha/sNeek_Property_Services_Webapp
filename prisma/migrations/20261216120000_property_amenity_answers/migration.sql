-- CreateEnum
CREATE TYPE "PropertyAmenitySuggestionStatus" AS ENUM ('PENDING', 'ACCEPTED', 'DECLINED');

-- AlterTable
ALTER TABLE "Property" ADD COLUMN     "amenitiesConfirmed" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "amenitiesConfirmedAt" TIMESTAMP(3),
ADD COLUMN     "amenitiesConfirmedById" TEXT;

-- CreateTable
CREATE TABLE "PropertyAmenitySuggestion" (
    "id" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "jobId" TEXT,
    "amenityKey" TEXT NOT NULL,
    "suggestedValue" BOOLEAN NOT NULL,
    "note" TEXT,
    "requestedById" TEXT NOT NULL,
    "requestKey" TEXT NOT NULL,
    "status" "PropertyAmenitySuggestionStatus" NOT NULL DEFAULT 'PENDING',
    "decidedById" TEXT,
    "decidedByRole" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PropertyAmenitySuggestion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PropertyAmenitySuggestion_propertyId_status_createdAt_idx" ON "PropertyAmenitySuggestion"("propertyId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "PropertyAmenitySuggestion_jobId_idx" ON "PropertyAmenitySuggestion"("jobId");

-- CreateIndex
CREATE UNIQUE INDEX "PropertyAmenitySuggestion_requestedById_requestKey_key" ON "PropertyAmenitySuggestion"("requestedById", "requestKey");

-- AddForeignKey
ALTER TABLE "PropertyAmenitySuggestion" ADD CONSTRAINT "PropertyAmenitySuggestion_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PropertyAmenitySuggestion" ADD CONSTRAINT "PropertyAmenitySuggestion_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE SET NULL ON UPDATE CASCADE;


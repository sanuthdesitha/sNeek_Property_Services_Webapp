-- Background video compression record (additive).
CREATE TYPE "VideoCompressionState" AS ENUM ('PENDING', 'RUNNING', 'DONE', 'SKIPPED', 'FAILED');

CREATE TABLE "VideoCompression" (
    "id" TEXT NOT NULL,
    "s3Key" TEXT NOT NULL,
    "state" "VideoCompressionState" NOT NULL DEFAULT 'PENDING',
    "originalBytes" BIGINT,
    "finalBytes" BIGINT,
    "originalContentType" TEXT,
    "durationSeconds" DOUBLE PRECISION,
    "width" INTEGER,
    "height" INTEGER,
    "reason" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseUntil" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "cpuSeconds" DOUBLE PRECISION,
    "uploadedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VideoCompression_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "VideoCompression_s3Key_key" ON "VideoCompression"("s3Key");
CREATE INDEX "VideoCompression_state_nextAttemptAt_idx" ON "VideoCompression"("state", "nextAttemptAt");

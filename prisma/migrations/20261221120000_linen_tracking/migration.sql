-- AlterTable
ALTER TABLE "Client" ADD COLUMN     "linenMethod" VARCHAR(20);

-- AlterTable
ALTER TABLE "Property" ADD COLUMN     "linenMethod" VARCHAR(20);

-- CreateTable
CREATE TABLE "LinenPieceType" (
    "id" TEXT NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "sizes" VARCHAR(200),
    "replacementCostCents" INTEGER,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LinenPieceType_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LinenKit" (
    "id" TEXT NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LinenKit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LinenKitItem" (
    "id" TEXT NOT NULL,
    "kitId" TEXT NOT NULL,
    "pieceTypeId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,

    CONSTRAINT "LinenKitItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PropertyLinenBed" (
    "id" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "kitId" TEXT,
    "targetSets" INTEGER NOT NULL,
    "setsHeld" INTEGER,
    "setsCountedAt" TIMESTAMP(3),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PropertyLinenBed_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LinenPieceCount" (
    "id" TEXT NOT NULL,
    "laundryTaskId" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "stage" VARCHAR(24) NOT NULL,
    "lines" JSONB NOT NULL,
    "total" INTEGER NOT NULL,
    "recordedById" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LinenPieceCount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LinenReport" (
    "id" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "bedId" TEXT,
    "pieceTypeId" TEXT NOT NULL,
    "pieceName" VARCHAR(80) NOT NULL,
    "quantity" INTEGER NOT NULL,
    "reason" VARCHAR(20) NOT NULL,
    "photoKey" TEXT,
    "photoUrl" TEXT,
    "note" TEXT,
    "reportedById" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" VARCHAR(20) NOT NULL DEFAULT 'OPEN',
    "resolvedAt" TIMESTAMP(3),
    "resolvedById" TEXT,
    "resolutionNote" TEXT,

    CONSTRAINT "LinenReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LinenWriteOff" (
    "id" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "bedId" TEXT,
    "pieceTypeId" TEXT NOT NULL,
    "pieceName" VARCHAR(80) NOT NULL,
    "quantity" INTEGER NOT NULL,
    "reason" VARCHAR(20) NOT NULL,
    "photoKey" TEXT NOT NULL,
    "photoUrl" TEXT NOT NULL,
    "unitCostCents" INTEGER,
    "note" TEXT,
    "sourceReportId" TEXT,
    "sourceExceptionId" TEXT,
    "createdById" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LinenWriteOff_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "LinenPieceType_name_key" ON "LinenPieceType"("name");

-- CreateIndex
CREATE UNIQUE INDEX "LinenKit_name_key" ON "LinenKit"("name");

-- CreateIndex
CREATE UNIQUE INDEX "LinenKitItem_kitId_pieceTypeId_key" ON "LinenKitItem"("kitId", "pieceTypeId");

-- CreateIndex
CREATE INDEX "PropertyLinenBed_propertyId_isActive_sortOrder_idx" ON "PropertyLinenBed"("propertyId", "isActive", "sortOrder");

-- CreateIndex
CREATE UNIQUE INDEX "LinenPieceCount_requestId_key" ON "LinenPieceCount"("requestId");

-- CreateIndex
CREATE INDEX "LinenPieceCount_laundryTaskId_stage_createdAt_idx" ON "LinenPieceCount"("laundryTaskId", "stage", "createdAt");

-- CreateIndex
CREATE INDEX "LinenPieceCount_propertyId_createdAt_idx" ON "LinenPieceCount"("propertyId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "LinenReport_requestId_key" ON "LinenReport"("requestId");

-- CreateIndex
CREATE INDEX "LinenReport_status_createdAt_idx" ON "LinenReport"("status", "createdAt");

-- CreateIndex
CREATE INDEX "LinenReport_propertyId_createdAt_idx" ON "LinenReport"("propertyId", "createdAt");

-- CreateIndex
CREATE INDEX "LinenReport_jobId_idx" ON "LinenReport"("jobId");

-- CreateIndex
CREATE UNIQUE INDEX "LinenWriteOff_sourceReportId_key" ON "LinenWriteOff"("sourceReportId");

-- CreateIndex
CREATE UNIQUE INDEX "LinenWriteOff_requestId_key" ON "LinenWriteOff"("requestId");

-- CreateIndex
CREATE INDEX "LinenWriteOff_propertyId_createdAt_idx" ON "LinenWriteOff"("propertyId", "createdAt");

-- CreateIndex
CREATE INDEX "LinenWriteOff_createdAt_idx" ON "LinenWriteOff"("createdAt");

-- AddForeignKey
ALTER TABLE "LinenKitItem" ADD CONSTRAINT "LinenKitItem_kitId_fkey" FOREIGN KEY ("kitId") REFERENCES "LinenKit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LinenKitItem" ADD CONSTRAINT "LinenKitItem_pieceTypeId_fkey" FOREIGN KEY ("pieceTypeId") REFERENCES "LinenPieceType"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PropertyLinenBed" ADD CONSTRAINT "PropertyLinenBed_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PropertyLinenBed" ADD CONSTRAINT "PropertyLinenBed_kitId_fkey" FOREIGN KEY ("kitId") REFERENCES "LinenKit"("id") ON DELETE SET NULL ON UPDATE CASCADE;


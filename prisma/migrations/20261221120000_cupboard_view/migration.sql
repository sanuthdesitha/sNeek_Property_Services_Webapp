-- Cupboard view (build brief feature 1, 2026-12-20): saved cupboard types with
-- levels, a property's cupboard type, and each stocked item's level and order.
-- Additive only: nothing existing is changed or removed.

-- AlterTable
ALTER TABLE "Property" ADD COLUMN     "cupboardTypeId" TEXT;

-- AlterTable
ALTER TABLE "PropertyStock" ADD COLUMN     "cupboardLevelId" TEXT,
ADD COLUMN     "cupboardOrder" INTEGER;

-- CreateTable
CREATE TABLE "CupboardType" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "widthCm" DOUBLE PRECISION NOT NULL,
    "depthCm" DOUBLE PRECISION NOT NULL,
    "heightCm" DOUBLE PRECISION NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CupboardType_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CupboardLevel" (
    "id" TEXT NOT NULL,
    "cupboardTypeId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "heightCm" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "CupboardLevel_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CupboardLevel_cupboardTypeId_position_idx" ON "CupboardLevel"("cupboardTypeId", "position");

-- CreateIndex
CREATE INDEX "PropertyStock_cupboardLevelId_idx" ON "PropertyStock"("cupboardLevelId");

-- AddForeignKey
ALTER TABLE "Property" ADD CONSTRAINT "Property_cupboardTypeId_fkey" FOREIGN KEY ("cupboardTypeId") REFERENCES "CupboardType"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PropertyStock" ADD CONSTRAINT "PropertyStock_cupboardLevelId_fkey" FOREIGN KEY ("cupboardLevelId") REFERENCES "CupboardLevel"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CupboardLevel" ADD CONSTRAINT "CupboardLevel_cupboardTypeId_fkey" FOREIGN KEY ("cupboardTypeId") REFERENCES "CupboardType"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Sizes are real measurements: never zero or negative (a missing size is refused, not stored as 0).
ALTER TABLE "CupboardType" ADD CONSTRAINT "CupboardType_size_positive" CHECK ("widthCm" > 0 AND "depthCm" > 0 AND "heightCm" > 0);
ALTER TABLE "CupboardLevel" ADD CONSTRAINT "CupboardLevel_shape_valid" CHECK ("heightCm" > 0 AND "position" >= 0);
ALTER TABLE "PropertyStock" ADD CONSTRAINT "PropertyStock_cupboardOrder_nonnegative" CHECK ("cupboardOrder" IS NULL OR "cupboardOrder" >= 0);

-- Live checklist build: per-property tasks and hidden items (additive).
CREATE TABLE "PropertyChecklistExtras" (
    "id" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "tasks" JSONB NOT NULL DEFAULT '[]',
    "hiddenFieldIds" JSONB NOT NULL DEFAULT '{}',
    "revision" INTEGER NOT NULL DEFAULT 0,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PropertyChecklistExtras_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PropertyChecklistExtras_propertyId_key" ON "PropertyChecklistExtras"("propertyId");

ALTER TABLE "PropertyChecklistExtras" ADD CONSTRAINT "PropertyChecklistExtras_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property"("id") ON DELETE CASCADE ON UPDATE CASCADE;

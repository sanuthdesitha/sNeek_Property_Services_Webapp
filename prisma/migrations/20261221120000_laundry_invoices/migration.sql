-- Laundry invoices (invoicing stage 4c, 2026-12-21): sent by the laundry, checked by the office.
-- CreateEnum
CREATE TYPE "LaundryInvoiceStatus" AS ENUM ('SUBMITTED', 'APPROVED', 'RETURNED', 'PAID');

-- CreateTable
CREATE TABLE "LaundryInvoice" (
    "id" TEXT NOT NULL,
    "invoiceNumber" TEXT NOT NULL,
    "senderId" TEXT NOT NULL,
    "senderName" TEXT NOT NULL,
    "periodStartDay" TEXT NOT NULL,
    "periodEndDay" TEXT NOT NULL,
    "status" "LaundryInvoiceStatus" NOT NULL DEFAULT 'SUBMITTED',
    "totalAmount" DOUBLE PRECISION NOT NULL,
    "bagCount" INTEGER NOT NULL,
    "runsWithoutBagCount" INTEGER NOT NULL DEFAULT 0,
    "requestKey" TEXT NOT NULL,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "approvedWithMismatch" BOOLEAN NOT NULL DEFAULT false,
    "returnedById" TEXT,
    "returnedAt" TIMESTAMP(3),
    "returnNote" TEXT,
    "paidById" TEXT,
    "paidAt" TIMESTAMP(3),
    "paidDay" TEXT,
    "paymentReference" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LaundryInvoice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LaundryInvoiceLine" (
    "id" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "liveTaskId" TEXT,
    "propertyId" TEXT NOT NULL,
    "propertyName" TEXT NOT NULL,
    "bagCount" INTEGER,
    "amount" DOUBLE PRECISION NOT NULL,
    "droppedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LaundryInvoiceLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "LaundryInvoice_invoiceNumber_key" ON "LaundryInvoice"("invoiceNumber");

-- CreateIndex
CREATE UNIQUE INDEX "LaundryInvoice_requestKey_key" ON "LaundryInvoice"("requestKey");

-- CreateIndex
CREATE INDEX "LaundryInvoice_status_submittedAt_idx" ON "LaundryInvoice"("status", "submittedAt");

-- CreateIndex
CREATE INDEX "LaundryInvoice_senderId_submittedAt_idx" ON "LaundryInvoice"("senderId", "submittedAt");

-- CreateIndex
CREATE UNIQUE INDEX "LaundryInvoiceLine_liveTaskId_key" ON "LaundryInvoiceLine"("liveTaskId");

-- CreateIndex
CREATE INDEX "LaundryInvoiceLine_invoiceId_idx" ON "LaundryInvoiceLine"("invoiceId");

-- CreateIndex
CREATE INDEX "LaundryInvoiceLine_taskId_idx" ON "LaundryInvoiceLine"("taskId");

-- AddForeignKey
ALTER TABLE "LaundryInvoiceLine" ADD CONSTRAINT "LaundryInvoiceLine_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "LaundryInvoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

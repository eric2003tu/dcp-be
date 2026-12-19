-- AlterTable
ALTER TABLE "Sale" ADD COLUMN     "buyerLocation" JSONB,
ADD COLUMN     "buyerPhone" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "contributionId" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "harvestId" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "paymentNote" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "paymentVerifiedAt" TIMESTAMP(3),
ADD COLUMN     "paymentVerifiedBy" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "taxes" JSONB,
ADD COLUMN     "verifiedBy" TEXT NOT NULL DEFAULT '';

-- CreateTable
CREATE TABLE "SaleTaxType" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "basis" TEXT NOT NULL,
    "rate" DECIMAL(18,4) NOT NULL,
    "status" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SaleTaxType_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductionContribution" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'Entered in DCS',
    "member" TEXT NOT NULL,
    "memberNumber" TEXT NOT NULL,
    "phone" TEXT NOT NULL DEFAULT '',
    "season" TEXT NOT NULL,
    "cluster" TEXT NOT NULL DEFAULT '',
    "valueChain" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT '',
    "productId" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "variety" TEXT NOT NULL DEFAULT '',
    "unit" TEXT NOT NULL DEFAULT 'kg',
    "date" DATE NOT NULL,
    "quantity" DOUBLE PRECISION NOT NULL,
    "price" DECIMAL(18,2) NOT NULL,
    "value" DECIMAL(18,2) NOT NULL,
    "grade" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL,
    "verifiedBy" TEXT NOT NULL DEFAULT '',
    "approvedBy" TEXT NOT NULL DEFAULT '',
    "reason" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "ProductionContribution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductionConsolidation" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "code" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "season" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "consolidatedBy" TEXT NOT NULL,
    "verifiedBy" TEXT NOT NULL DEFAULT '',
    "approvedBy" TEXT NOT NULL DEFAULT '',
    "reason" TEXT NOT NULL DEFAULT '',
    "record" JSONB NOT NULL,

    CONSTRAINT "ProductionConsolidation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SaleTaxType_name_key" ON "SaleTaxType"("name");

-- CreateIndex
CREATE INDEX "ProductionContribution_cooperativeId_member_idx" ON "ProductionContribution"("cooperativeId", "member");

-- CreateIndex
CREATE INDEX "ProductionContribution_cooperativeId_status_idx" ON "ProductionContribution"("cooperativeId", "status");

-- CreateIndex
CREATE INDEX "ProductionConsolidation_cooperativeId_kind_idx" ON "ProductionConsolidation"("cooperativeId", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "ProductionConsolidation_cooperativeId_code_key" ON "ProductionConsolidation"("cooperativeId", "code");

-- CreateIndex
CREATE INDEX "Sale_harvestId_idx" ON "Sale"("harvestId");

-- CreateIndex
CREATE INDEX "Sale_contributionId_idx" ON "Sale"("contributionId");


-- Plans follow their season when they have no dates of their own, and are open
-- or closed: the ones whose harvest had started are closed. DCS closes the
-- others after their last month.
UPDATE "Plan" AS p SET "start" = COALESCE(p."start", s."from"), "end" = COALESCE(p."end", s."to")
FROM "Season" AS s WHERE s."name" = p."season" AND (p."start" IS NULL OR p."end" IS NULL);

UPDATE "Plan" AS p SET "status" = 'Closed', "closedAt" = CURRENT_TIMESTAMP, "closedBy" = 'DCS', "closeReason" = 'Its harvest had started.'
WHERE p."status" IN ('Pending validation', 'Validated', 'Returned')
  AND EXISTS (SELECT 1 FROM "Harvest" AS h WHERE h."planId" = p."id" AND h."status" <> 'Cancelled');

UPDATE "Plan" SET "status" = 'Open' WHERE "status" IN ('Pending validation', 'Validated', 'Returned');

-- AlterTable
ALTER TABLE "Cooperative" ADD COLUMN     "expenseLimit" DECIMAL(18,2) NOT NULL DEFAULT 500000,
ADD COLUMN     "expenseLimitResolution" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "expenseLimitSetAt" TIMESTAMP(3),
ADD COLUMN     "expenseLimitSetBy" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "BankAccount" ADD COLUMN     "approvedAt" TIMESTAMP(3),
ADD COLUMN     "approvedBy" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "Transaction" ADD COLUMN     "authorisationNote" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "authorisedAt" TIMESTAMP(3),
ADD COLUMN     "authorisedBy" TEXT NOT NULL DEFAULT '';

-- CreateTable
CREATE TABLE "DividendYear" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'Entered in DCS',
    "year" INTEGER NOT NULL,
    "periods" TEXT[],
    "profit" DECIMAL(18,2) NOT NULL,
    "ratePercent" DECIMAL(5,2) NOT NULL,
    "distributed" DECIMAL(18,2) NOT NULL,
    "status" TEXT NOT NULL,
    "calculatedBy" TEXT NOT NULL,
    "calculatedAt" TIMESTAMP(3) NOT NULL,
    "decidedBy" TEXT NOT NULL DEFAULT '',
    "decidedAt" TIMESTAMP(3),
    "gaResolution" TEXT NOT NULL DEFAULT '',
    "reason" TEXT NOT NULL DEFAULT '',
    "paidBy" TEXT NOT NULL DEFAULT '',
    "paidOn" DATE,
    "payMethod" TEXT NOT NULL DEFAULT '',
    "payReference" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "DividendYear_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DividendShare" (
    "id" TEXT NOT NULL,
    "dividendId" TEXT NOT NULL,
    "member" TEXT NOT NULL,
    "paidShares" INTEGER NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "settledWith" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "DividendShare_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DividendYear_cooperativeId_year_key" ON "DividendYear"("cooperativeId", "year");

-- CreateIndex
CREATE INDEX "DividendShare_member_idx" ON "DividendShare"("member");

-- CreateIndex
CREATE UNIQUE INDEX "DividendShare_dividendId_member_key" ON "DividendShare"("dividendId", "member");

-- AddForeignKey
ALTER TABLE "DividendShare" ADD CONSTRAINT "DividendShare_dividendId_fkey" FOREIGN KEY ("dividendId") REFERENCES "DividendYear"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- AlterTable
ALTER TABLE "Cooperative" ADD COLUMN     "cmisSyncedAt" TIMESTAMP(3),
ADD COLUMN     "cmisSyncedBy" TEXT NOT NULL DEFAULT '';

-- CreateTable
CREATE TABLE "CmisCooperative" (
    "regId" SERIAL NOT NULL,
    "appRefNo" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "tinNo" TEXT,
    "province" TEXT NOT NULL,
    "district" TEXT NOT NULL,
    "sector" TEXT NOT NULL,
    "cell" TEXT NOT NULL,
    "village" TEXT NOT NULL,
    "cluster" TEXT NOT NULL,
    "valueChain" TEXT NOT NULL,
    "registrationType" TEXT NOT NULL,
    "cooperativeType" TEXT NOT NULL,
    "specialGroup" TEXT,
    "appliedDate" DATE,
    "approvedDate" DATE,
    "male" INTEGER NOT NULL,
    "female" INTEGER NOT NULL,
    "totalMembers" INTEGER NOT NULL,
    "workingWithDisability" INTEGER NOT NULL,
    "diaspora" INTEGER NOT NULL,
    "adults" INTEGER NOT NULL,
    "youth" INTEGER NOT NULL,
    "shareValue" DECIMAL(18,2) NOT NULL,
    "numberOfShares" INTEGER NOT NULL,
    "totalShareCapital" DECIMAL(18,2) NOT NULL,
    "email" TEXT,
    "phone" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CmisCooperative_pkey" PRIMARY KEY ("regId")
);

-- CreateTable
CREATE TABLE "CmisMember" (
    "id" SERIAL NOT NULL,
    "regId" INTEGER NOT NULL,
    "nationalId" TEXT NOT NULL,
    "firstName" TEXT NOT NULL,
    "lastName" TEXT NOT NULL,
    "gender" TEXT NOT NULL,
    "birthYear" INTEGER NOT NULL,
    "phone" TEXT NOT NULL DEFAULT '',
    "email" TEXT,
    "role" TEXT NOT NULL,
    "isMember" BOOLEAN NOT NULL DEFAULT true,
    "shares" INTEGER NOT NULL DEFAULT 0,
    "joinedDate" DATE,
    "disability" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "CmisMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CmisReport" (
    "id" SERIAL NOT NULL,
    "coopRegistrationId" TEXT NOT NULL,
    "report" JSONB NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CmisReport_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CmisCooperative_appRefNo_key" ON "CmisCooperative"("appRefNo");

-- CreateIndex
CREATE UNIQUE INDEX "CmisMember_regId_nationalId_key" ON "CmisMember"("regId", "nationalId");

-- CreateIndex
CREATE INDEX "CmisReport_coopRegistrationId_idx" ON "CmisReport"("coopRegistrationId");

-- AddForeignKey
ALTER TABLE "CmisMember" ADD CONSTRAINT "CmisMember_regId_fkey" FOREIGN KEY ("regId") REFERENCES "CmisCooperative"("regId") ON DELETE CASCADE ON UPDATE CASCADE;


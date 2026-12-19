-- AlterTable
ALTER TABLE "AccountNotice" ADD COLUMN     "href" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "GovernanceRules" ADD COLUMN     "maxSharesPerMember" INTEGER NOT NULL DEFAULT 5,
ADD COLUMN     "sharesUpdatedAt" TIMESTAMP(3),
ADD COLUMN     "sharesUpdatedBy" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "Member" ADD COLUMN     "category" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "cmisSentAt" TIMESTAMP(3),
ADD COLUMN     "dateOfBirth" DATE,
ADD COLUMN     "deactivationRequest" JSONB,
ADD COLUMN     "email" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "location" JSONB,
ADD COLUMN     "registeredById" TEXT,
ADD COLUMN     "resolution" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "stage" TEXT NOT NULL DEFAULT 'Registered',
ADD COLUMN     "stageReason" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "statusHistory" JSONB NOT NULL DEFAULT '[]';

-- AlterTable
ALTER TABLE "SharePayment" ADD COLUMN     "commitmentId" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "committeeBy" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "committeeOn" DATE,
ADD COLUMN     "frequency" TEXT;

-- AlterTable
ALTER TABLE "SharePayout" ADD COLUMN     "decidedById" TEXT,
ADD COLUMN     "documents" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "losses" DECIMAL(18,2) NOT NULL DEFAULT 0,
ADD COLUMN     "otherDividends" DECIMAL(18,2) NOT NULL DEFAULT 0,
ADD COLUMN     "paidOn" DATE,
ADD COLUMN     "payMethod" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "payReference" TEXT NOT NULL DEFAULT '';

-- CreateTable
CREATE TABLE "AccountSession" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "familyId" TEXT,
    "device" TEXT NOT NULL,
    "place" TEXT NOT NULL DEFAULT '',
    "signedInAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastActiveAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),

    CONSTRAINT "AccountSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SignIn" (
    "id" BIGSERIAL NOT NULL,
    "accountId" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "success" BOOLEAN NOT NULL,
    "device" TEXT NOT NULL,
    "ip" TEXT NOT NULL DEFAULT '',
    "place" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "SignIn_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShareCommitment" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'Entered in DCS',
    "memberNumber" TEXT NOT NULL,
    "member" TEXT NOT NULL,
    "shares" INTEGER NOT NULL,
    "shareValue" DECIMAL(18,2) NOT NULL,
    "installments" INTEGER NOT NULL,
    "frequency" TEXT NOT NULL,
    "start" DATE NOT NULL,
    "recordedBy" TEXT NOT NULL,
    "consentAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL,

    CONSTRAINT "ShareCommitment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShareValueChange" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'Entered in DCS',
    "previous" DECIMAL(18,2) NOT NULL,
    "shareValue" DECIMAL(18,2) NOT NULL,
    "gaResolution" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL,
    "requestedById" TEXT NOT NULL,
    "decidedBy" TEXT NOT NULL DEFAULT '',
    "decidedAt" TIMESTAMP(3),
    "reason" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "ShareValueChange_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AccountSession_familyId_key" ON "AccountSession"("familyId");

-- CreateIndex
CREATE INDEX "AccountSession_accountId_endedAt_idx" ON "AccountSession"("accountId", "endedAt");

-- CreateIndex
CREATE INDEX "SignIn_accountId_at_idx" ON "SignIn"("accountId", "at");

-- CreateIndex
CREATE INDEX "ShareCommitment_cooperativeId_member_idx" ON "ShareCommitment"("cooperativeId", "member");

-- CreateIndex
CREATE INDEX "ShareValueChange_cooperativeId_status_idx" ON "ShareValueChange"("cooperativeId", "status");

-- AddForeignKey
ALTER TABLE "AccountSession" ADD CONSTRAINT "AccountSession_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SignIn" ADD CONSTRAINT "SignIn_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Members already decided on before the registration chain existed are approved;
-- those still pending start the chain as Registered (the column default).
UPDATE "Member" SET "stage" = 'Approved' WHERE "status" IN ('Active', 'Inactive');

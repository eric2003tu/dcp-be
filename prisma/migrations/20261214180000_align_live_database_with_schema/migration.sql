-- AlterTable
ALTER TABLE "Ballot" ADD COLUMN     "receipt" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "Candidate" ADD COLUMN     "addedById" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "consent" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "consentAt" TIMESTAMP(3),
ADD COLUMN     "criteria" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "files" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "statement" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "withdrawReason" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "withdrawnAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Cooperative" ADD COLUMN     "archiveReason" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "archivedAt" TIMESTAMP(3),
ADD COLUMN     "archivedBy" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "Election" ADD COLUMN     "applicationDeadline" DATE,
ADD COLUMN     "closedAt" TIMESTAMP(3),
ADD COLUMN     "closedBy" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "location" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "openedAt" TIMESTAMP(3),
ADD COLUMN     "resultsPublishedAt" TIMESTAMP(3),
ADD COLUMN     "resultsPublishedBy" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "ExternalReview" ADD COLUMN     "documents" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "reportFiles" JSONB NOT NULL DEFAULT '[]';

-- AlterTable
ALTER TABLE "Harvest" ADD COLUMN     "area" DOUBLE PRECISION NOT NULL DEFAULT 0,
ADD COLUMN     "reservedAt" TIMESTAMP(3),
ADD COLUMN     "reservedBy" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "reservedCooperative" DOUBLE PRECISION NOT NULL DEFAULT 0,
ADD COLUMN     "reservedFood" DOUBLE PRECISION NOT NULL DEFAULT 0,
ADD COLUMN     "reservedSeeds" DOUBLE PRECISION NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Meeting" ADD COLUMN     "agenda" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "chairperson" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "endTime" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "minuteTaker" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "onlineLink" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "timeZone" TEXT NOT NULL DEFAULT 'Africa/Kigali';

-- AlterTable
ALTER TABLE "Plan" ADD COLUMN     "cluster" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "cropCategory" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "details" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "end" DATE,
ADD COLUMN     "inputs" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "inputsTotal" DECIMAL(18,2) NOT NULL DEFAULT 0,
ADD COLUMN     "labour" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "labourTotal" DECIMAL(18,2) NOT NULL DEFAULT 0,
ADD COLUMN     "landOwner" TEXT NOT NULL DEFAULT 'Member',
ADD COLUMN     "start" DATE;

-- AlterTable
ALTER TABLE "Sale" ADD COLUMN     "amountPaid" DECIMAL(18,2),
ADD COLUMN     "paymentMethod" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "paymentStatus" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "SharePayment" ADD COLUMN     "installments" INTEGER,
ADD COLUMN     "proof" JSONB NOT NULL DEFAULT '[]';

-- AlterTable
ALTER TABLE "SharePayout" ADD COLUMN     "decidedAt" TIMESTAMP(3),
ADD COLUMN     "decidedBy" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "decisionReason" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "paidAt" TIMESTAMP(3),
ADD COLUMN     "paidBy" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "refundAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "SecurityCode" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "action" TEXT NOT NULL DEFAULT '',
    "channel" TEXT NOT NULL DEFAULT 'email',
    "sentTo" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "verifiedAt" TIMESTAMP(3),
    "tokenHash" TEXT,
    "tokenExpiresAt" TIMESTAMP(3),
    "usedAt" TIMESTAMP(3),

    CONSTRAINT "SecurityCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SecuritySetting" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "signInCodeRoles" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "approvalCodes" BOOLEAN NOT NULL DEFAULT false,
    "updatedBy" TEXT NOT NULL DEFAULT '',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SecuritySetting_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MeetingResponseChange" (
    "id" SERIAL NOT NULL,
    "reference" TEXT NOT NULL,
    "meetingId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "accountId" TEXT,
    "from" TEXT NOT NULL,
    "to" TEXT NOT NULL,
    "reason" TEXT NOT NULL DEFAULT '',
    "channel" TEXT NOT NULL DEFAULT 'web',
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MeetingResponseChange_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MeetingAttendance" (
    "id" SERIAL NOT NULL,
    "reference" TEXT NOT NULL,
    "meetingId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recordedBy" TEXT NOT NULL,

    CONSTRAINT "MeetingAttendance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MeetingInvitationLink" (
    "tokenHash" TEXT NOT NULL,
    "meetingId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "usedAt" TIMESTAMP(3),

    CONSTRAINT "MeetingInvitationLink_pkey" PRIMARY KEY ("tokenHash")
);

-- CreateTable
CREATE TABLE "MemberIdCheck" (
    "accountId" TEXT NOT NULL,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "lockedUntil" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MemberIdCheck_pkey" PRIMARY KEY ("accountId")
);

-- CreateTable
CREATE TABLE "ElectionParticipation" (
    "id" TEXT NOT NULL,
    "electionId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "member" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ElectionParticipation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketOffer" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'Entered in DCS',
    "member" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "quantity" DOUBLE PRECISION NOT NULL,
    "price" DECIMAL(18,2) NOT NULL,
    "availableFrom" DATE NOT NULL,
    "location" TEXT NOT NULL DEFAULT '',
    "contact" TEXT NOT NULL DEFAULT '',
    "note" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL,
    "statusReason" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "MarketOffer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SecurityCode_tokenHash_key" ON "SecurityCode"("tokenHash");

-- CreateIndex
CREATE INDEX "SecurityCode_accountId_purpose_createdAt_idx" ON "SecurityCode"("accountId", "purpose", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "MeetingResponseChange_reference_key" ON "MeetingResponseChange"("reference");

-- CreateIndex
CREATE INDEX "MeetingResponseChange_meetingId_name_idx" ON "MeetingResponseChange"("meetingId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "MeetingAttendance_reference_key" ON "MeetingAttendance"("reference");

-- CreateIndex
CREATE UNIQUE INDEX "MeetingAttendance_meetingId_name_key" ON "MeetingAttendance"("meetingId", "name");

-- CreateIndex
CREATE INDEX "MeetingInvitationLink_meetingId_idx" ON "MeetingInvitationLink"("meetingId");

-- CreateIndex
CREATE UNIQUE INDEX "ElectionParticipation_electionId_memberId_key" ON "ElectionParticipation"("electionId", "memberId");

-- CreateIndex
CREATE INDEX "MarketOffer_cooperativeId_status_idx" ON "MarketOffer"("cooperativeId", "status");

-- CreateIndex
CREATE INDEX "MarketOffer_cooperativeId_member_productId_idx" ON "MarketOffer"("cooperativeId", "member", "productId");

-- CreateIndex
CREATE INDEX "Candidate_electionId_position_name_idx" ON "Candidate"("electionId", "position", "name");

-- CreateIndex
CREATE INDEX "Election_status_idx" ON "Election"("status");

-- CreateIndex
CREATE INDEX "Plan_cooperativeId_season_idx" ON "Plan"("cooperativeId", "season");

-- AddForeignKey
ALTER TABLE "SecurityCode" ADD CONSTRAINT "SecurityCode_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MeetingResponseChange" ADD CONSTRAINT "MeetingResponseChange_meetingId_fkey" FOREIGN KEY ("meetingId") REFERENCES "Meeting"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MeetingAttendance" ADD CONSTRAINT "MeetingAttendance_meetingId_fkey" FOREIGN KEY ("meetingId") REFERENCES "Meeting"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MeetingInvitationLink" ADD CONSTRAINT "MeetingInvitationLink_meetingId_fkey" FOREIGN KEY ("meetingId") REFERENCES "Meeting"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ElectionParticipation" ADD CONSTRAINT "ElectionParticipation_electionId_fkey" FOREIGN KEY ("electionId") REFERENCES "Election"("id") ON DELETE CASCADE ON UPDATE CASCADE;

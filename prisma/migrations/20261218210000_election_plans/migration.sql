-- CreateTable
CREATE TABLE "ElectionPlan" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'Entered in DCS',
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "venue" TEXT NOT NULL DEFAULT '',
    "zone" TEXT NOT NULL DEFAULT 'Africa/Kigali',
    "positions" JSONB NOT NULL DEFAULT '[]',
    "dates" JSONB NOT NULL DEFAULT '{}',
    "boardMemberIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "quorumRule" TEXT NOT NULL DEFAULT '',
    "snapshotDate" DATE,
    "instructions" TEXT NOT NULL DEFAULT '',
    "allowAbstain" BOOLEAN NOT NULL DEFAULT false,
    "nominationsEnabled" BOOLEAN NOT NULL DEFAULT false,
    "requirementsVersion" INTEGER NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL DEFAULT 'Planning',
    "version" INTEGER NOT NULL DEFAULT 1,
    "revertReason" TEXT NOT NULL DEFAULT '',
    "statusDates" JSONB NOT NULL DEFAULT '{}',
    "seen" JSONB,
    "previous" JSONB,
    "invitationMessage" TEXT NOT NULL DEFAULT '',
    "lockedPositions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "voters" JSONB,

    CONSTRAINT "ElectionPlan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ElectionRequirementVersion" (
    "version" INTEGER NOT NULL,
    "sets" JSONB NOT NULL,
    "savedBy" TEXT NOT NULL,
    "savedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ElectionRequirementVersion_pkey" PRIMARY KEY ("version")
);

-- CreateTable
CREATE TABLE "PlanApplication" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "positionId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "person" JSONB NOT NULL,
    "documents" JSONB NOT NULL DEFAULT '[]',
    "photo" JSONB,
    "checks" JSONB NOT NULL DEFAULT '[]',
    "status" TEXT NOT NULL DEFAULT 'Submitted',
    "reason" TEXT NOT NULL DEFAULT '',
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decision" JSONB,
    "outcome" JSONB,
    "requestKey" TEXT,

    CONSTRAINT "PlanApplication_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlanSuggestion" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "positionId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "person" JSONB NOT NULL,
    "accountId" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "requestKey" TEXT,

    CONSTRAINT "PlanSuggestion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlanInvitation" (
    "reference" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "answer" TEXT NOT NULL,
    "reason" TEXT NOT NULL DEFAULT '',
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlanInvitation_pkey" PRIMARY KEY ("reference")
);

-- CreateTable
CREATE TABLE "PlanVote" (
    "reference" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "positionId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "requestKey" TEXT,

    CONSTRAINT "PlanVote_pkey" PRIMARY KEY ("reference")
);

-- CreateTable
CREATE TABLE "PlanTally" (
    "planId" TEXT NOT NULL,
    "positionId" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL DEFAULT '',
    "votes" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "PlanTally_pkey" PRIMARY KEY ("planId","positionId","applicationId")
);

-- CreateTable
CREATE TABLE "PlanAppeal" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "documents" JSONB NOT NULL DEFAULT '[]',
    "status" TEXT NOT NULL DEFAULT 'Submitted',
    "committeeReasons" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedBy" TEXT NOT NULL DEFAULT '',
    "decidedAt" TIMESTAMP(3),
    "decisionReason" TEXT NOT NULL DEFAULT '',
    "notified" JSONB NOT NULL DEFAULT '[]',

    CONSTRAINT "PlanAppeal_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ElectionPlan_cooperativeId_status_idx" ON "ElectionPlan"("cooperativeId", "status");

-- CreateIndex
CREATE INDEX "ElectionPlan_status_idx" ON "ElectionPlan"("status");

-- CreateIndex
CREATE INDEX "PlanApplication_planId_positionId_idx" ON "PlanApplication"("planId", "positionId");

-- CreateIndex
CREATE INDEX "PlanApplication_accountId_idx" ON "PlanApplication"("accountId");

-- CreateIndex
CREATE UNIQUE INDEX "PlanApplication_accountId_requestKey_key" ON "PlanApplication"("accountId", "requestKey");

-- CreateIndex
CREATE UNIQUE INDEX "PlanSuggestion_planId_positionId_accountId_key" ON "PlanSuggestion"("planId", "positionId", "accountId");

-- CreateIndex
CREATE UNIQUE INDEX "PlanInvitation_planId_accountId_key" ON "PlanInvitation"("planId", "accountId");

-- CreateIndex
CREATE UNIQUE INDEX "PlanVote_planId_positionId_personId_key" ON "PlanVote"("planId", "positionId", "personId");

-- CreateIndex
CREATE INDEX "PlanAppeal_cooperativeId_status_idx" ON "PlanAppeal"("cooperativeId", "status");

-- CreateIndex
CREATE INDEX "PlanAppeal_applicationId_idx" ON "PlanAppeal"("applicationId");

-- AddForeignKey
ALTER TABLE "PlanApplication" ADD CONSTRAINT "PlanApplication_planId_fkey" FOREIGN KEY ("planId") REFERENCES "ElectionPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanSuggestion" ADD CONSTRAINT "PlanSuggestion_planId_fkey" FOREIGN KEY ("planId") REFERENCES "ElectionPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanInvitation" ADD CONSTRAINT "PlanInvitation_planId_fkey" FOREIGN KEY ("planId") REFERENCES "ElectionPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanVote" ADD CONSTRAINT "PlanVote_planId_fkey" FOREIGN KEY ("planId") REFERENCES "ElectionPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanTally" ADD CONSTRAINT "PlanTally_planId_fkey" FOREIGN KEY ("planId") REFERENCES "ElectionPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanAppeal" ADD CONSTRAINT "PlanAppeal_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "PlanApplication"("id") ON DELETE CASCADE ON UPDATE CASCADE;


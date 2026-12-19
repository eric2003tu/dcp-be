-- AlterTable
ALTER TABLE "Meeting" ADD COLUMN     "agendaItems" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "answerDeadline" TIMESTAMP(3),
ADD COLUMN     "heldAt" TIMESTAMP(3),
ADD COLUMN     "inviteAudience" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "inviteMembers" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "publishedAt" TIMESTAMP(3),
ADD COLUMN     "remindedAt" TIMESTAMP(3),
ADD COLUMN     "revertReason" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "startedAt" TIMESTAMP(3),
ADD COLUMN     "submittedAt" TIMESTAMP(3),
ADD COLUMN     "submittedBy" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "MeetingAttendance" ADD COLUMN     "inAt" TIMESTAMP(3),
ADD COLUMN     "inBy" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "outAt" TIMESTAMP(3),
ADD COLUMN     "outBy" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "Minutes" ADD COLUMN     "agendaDiscussions" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "apologies" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "openingRemarks" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "reference" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "resolutionDetails" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "reviewedAt" TIMESTAMP(3),
ADD COLUMN     "sharedWith" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "MinutesActionItem" ADD COLUMN     "agendaItem" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "status" TEXT NOT NULL DEFAULT 'Open',
ADD COLUMN     "urgent" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Election" ADD COLUMN     "appealsClose" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "appealsOpen" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "applicationsClose" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "applicationsOpen" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "candidatesPublish" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "listSentById" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "officialListPublish" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "planPublishedAt" TIMESTAMP(3),
ADD COLUMN     "planPublishedBy" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "planSentAt" TIMESTAMP(3),
ADD COLUMN     "requirements" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "resultsCheckedAt" TIMESTAMP(3),
ADD COLUMN     "resultsCheckedBy" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "resultsNote" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "resultsPublish" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "verification" JSONB;

-- AlterTable
ALTER TABLE "Candidate" ADD COLUMN     "evidence" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "screening" JSONB;

-- CreateTable
CREATE TABLE "MinutesRequest" (
    "id" SERIAL NOT NULL,
    "minutesId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" TEXT NOT NULL DEFAULT 'Waiting',
    "answeredBy" TEXT NOT NULL DEFAULT '',
    "answeredAt" TIMESTAMP(3),
    "answer" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "MinutesRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RuleDocument" (
    "id" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "cooperativeId" TEXT,
    "title" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "adoptedOn" DATE,
    "summary" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL,
    "statusReason" TEXT NOT NULL DEFAULT '',
    "files" JSONB NOT NULL DEFAULT '[]',
    "replaces" TEXT NOT NULL DEFAULT '',
    "uploadedBy" TEXT NOT NULL,
    "uploadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RuleDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LeadersSubmission" (
    "electionId" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "leaders" JSONB NOT NULL,
    "termStart" DATE NOT NULL,
    "termEnd" DATE NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "submittedBy" TEXT NOT NULL,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewedBy" TEXT NOT NULL DEFAULT '',
    "reviewedAt" TIMESTAMP(3),
    "comments" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "LeadersSubmission_pkey" PRIMARY KEY ("electionId")
);

-- CreateIndex
CREATE INDEX "MinutesRequest_minutesId_name_idx" ON "MinutesRequest"("minutesId", "name");

-- CreateIndex
CREATE INDEX "RuleDocument_scope_cooperativeId_category_status_idx" ON "RuleDocument"("scope", "cooperativeId", "category", "status");

-- CreateIndex
CREATE INDEX "LeadersSubmission_cooperativeId_idx" ON "LeadersSubmission"("cooperativeId");

-- CreateIndex
CREATE INDEX "LeadersSubmission_status_idx" ON "LeadersSubmission"("status");

-- AddForeignKey
ALTER TABLE "MinutesRequest" ADD CONSTRAINT "MinutesRequest_minutesId_fkey" FOREIGN KEY ("minutesId") REFERENCES "Minutes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RuleDocument" ADD CONSTRAINT "RuleDocument_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadersSubmission" ADD CONSTRAINT "LeadersSubmission_electionId_fkey" FOREIGN KEY ("electionId") REFERENCES "Election"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- What older records already say, in the new columns.
UPDATE "MinutesActionItem" SET "status" = 'Done' WHERE "done";
UPDATE "MeetingAttendance" SET "inAt" = "at", "inBy" = "recordedBy" WHERE "method" = 'web' AND "status" = 'Attended';
UPDATE "Meeting" SET "publishedAt" = "invitationsSentAt" WHERE "invitationsSentAt" IS NOT NULL;

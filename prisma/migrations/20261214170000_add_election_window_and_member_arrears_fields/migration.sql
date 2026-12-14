-- Add the fields used by election-window scheduling and share-arrears tracking.
ALTER TABLE "Election"
  ADD COLUMN "votingStart" TEXT NOT NULL DEFAULT '',
  ADD COLUMN "votingEnd" TEXT NOT NULL DEFAULT '';

ALTER TABLE "Member"
  ADD COLUMN "overdueSince" DATE,
  ADD COLUMN "overdueWarnedAt" TIMESTAMP(3),
  ADD COLUMN "overdueWarnings" INTEGER NOT NULL DEFAULT 0;

-- Prisma selects every scalar Account field during sign-in; keep older databases aligned.
ALTER TABLE "Account"
  ADD COLUMN "photoFileId" TEXT;

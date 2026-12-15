-- Keep the development database aligned with the current Prisma schema.
ALTER TABLE "Harvest"
  ADD COLUMN "mode" TEXT NOT NULL DEFAULT 'Batches';

ALTER TABLE "MeetingResponseChange"
  ADD COLUMN "memberIdConfirmed" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "Plan"
  ADD COLUMN "closeReason" TEXT NOT NULL DEFAULT '',
  ADD COLUMN "closedAt" TIMESTAMP(3),
  ADD COLUMN "closedBy" TEXT NOT NULL DEFAULT '',
  ADD COLUMN "cooperativeRef" TEXT NOT NULL DEFAULT '',
  ADD COLUMN "memberNumber" TEXT NOT NULL DEFAULT '',
  ADD COLUMN "unitPrice" DECIMAL(18,2) NOT NULL DEFAULT 0;

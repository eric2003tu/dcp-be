-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "Counter" (
    "key" TEXT NOT NULL,
    "value" INTEGER NOT NULL,

    CONSTRAINT "Counter_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "Cooperative" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sector" TEXT NOT NULL,
    "district" TEXT NOT NULL,
    "province" TEXT NOT NULL DEFAULT '',
    "ref" TEXT,
    "tinNo" TEXT,
    "memberPrefix" TEXT NOT NULL,
    "shareValue" DECIMAL(18,2) NOT NULL DEFAULT 5000,
    "shareValueSetBy" TEXT NOT NULL DEFAULT '',
    "shareValueSetAt" TIMESTAMP(3),
    "cmis" JSONB,
    "registeredAt" TIMESTAMP(3),
    "registeredById" TEXT,
    "acceptedWarnings" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "source" TEXT NOT NULL DEFAULT 'Entered in DCS',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Cooperative_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Account" (
    "id" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "phone" TEXT NOT NULL DEFAULT '',
    "role" TEXT NOT NULL,
    "cooperativeId" TEXT,
    "unit" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'Active',
    "statusReason" TEXT NOT NULL DEFAULT '',
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastLoginAt" TIMESTAMP(3),
    "passwordHash" TEXT NOT NULL,
    "mustChangePassword" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "Account_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AccountNotice" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "detail" TEXT NOT NULL,
    "about" TEXT,

    CONSTRAINT "AccountNotice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditEvent" (
    "id" BIGSERIAL NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actor" TEXT NOT NULL,
    "actorId" TEXT,
    "role" TEXT,
    "action" TEXT NOT NULL,
    "module" TEXT NOT NULL,
    "result" TEXT NOT NULL,
    "recordId" TEXT,
    "cooperativeId" TEXT,
    "detail" TEXT,

    CONSTRAINT "AuditEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefreshToken" (
    "id" TEXT NOT NULL,
    "familyId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "familyExpiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "claims" JSONB,

    CONSTRAINT "RefreshToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RevokedTokenFamily" (
    "familyId" TEXT NOT NULL,
    "revokedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RevokedTokenFamily_pkey" PRIMARY KEY ("familyId")
);

-- CreateTable
CREATE TABLE "StoredFile" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "docType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "mime" TEXT NOT NULL,
    "uploadedBy" TEXT NOT NULL,
    "uploadedById" TEXT NOT NULL,
    "uploadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cooperativeId" TEXT,

    CONSTRAINT "StoredFile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FileBlob" (
    "fileId" TEXT NOT NULL,
    "content" BYTEA NOT NULL,

    CONSTRAINT "FileBlob_pkey" PRIMARY KEY ("fileId")
);

-- CreateTable
CREATE TABLE "RoleSetting" (
    "roleId" TEXT NOT NULL,
    "name" TEXT,
    "shortName" TEXT,
    "description" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "inactiveReason" TEXT,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RoleSetting_pkey" PRIMARY KEY ("roleId")
);

-- CreateTable
CREATE TABLE "PrivilegeChange" (
    "key" TEXT NOT NULL,
    "label" TEXT,
    "note" TEXT,
    "active" BOOLEAN,
    "access" JSONB,
    "availability" TEXT NOT NULL DEFAULT 'live',
    "availabilityNote" TEXT NOT NULL DEFAULT '',
    "availabilityUntil" TEXT NOT NULL DEFAULT '',
    "notify" BOOLEAN NOT NULL DEFAULT true,
    "availabilityBy" TEXT NOT NULL DEFAULT '',
    "availabilityAt" TIMESTAMP(3),
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PrivilegeChange_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "CustomPrivilege" (
    "key" TEXT NOT NULL,
    "module" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CustomPrivilege_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "GovernanceRules" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "termYears" INTEGER NOT NULL,
    "maxConsecutiveTerms" INTEGER NOT NULL,
    "termUpdatedBy" TEXT NOT NULL,
    "termUpdatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GovernanceRules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LeaderCriterion" (
    "id" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "required" BOOLEAN NOT NULL,
    "appliesTo" TEXT NOT NULL DEFAULT 'both',
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LeaderCriterion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Announcement" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'Entered in DCS',
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "audience" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "publishOn" DATE NOT NULL,
    "expiresOn" DATE NOT NULL,
    "attachment" TEXT NOT NULL DEFAULT '',
    "files" JSONB NOT NULL DEFAULT '[]',
    "publishedBy" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "Announcement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Meeting" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'Entered in DCS',
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "type" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "time" TEXT NOT NULL,
    "venue" TEXT NOT NULL,
    "quorumRule" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "invitationsSentBy" TEXT NOT NULL DEFAULT '',
    "invitationsSentAt" TIMESTAMP(3),
    "present" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "attendanceVerifiedBy" TEXT NOT NULL DEFAULT '',
    "quorum" TEXT NOT NULL DEFAULT 'Not yet held',
    "quorumValidatedBy" TEXT NOT NULL DEFAULT '',
    "statusReason" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "Meeting_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MeetingInvitee" (
    "id" SERIAL NOT NULL,
    "meetingId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "response" TEXT NOT NULL DEFAULT 'Pending',
    "reason" TEXT NOT NULL DEFAULT '',
    "respondedAt" TIMESTAMP(3),

    CONSTRAINT "MeetingInvitee_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Minutes" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'Entered in DCS',
    "meetingId" TEXT NOT NULL,
    "meetingTitle" TEXT NOT NULL,
    "summary" TEXT NOT NULL DEFAULT '',
    "resolutions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "attachments" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "files" JSONB NOT NULL DEFAULT '[]',
    "audience" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "takenBy" TEXT NOT NULL,
    "reviewedBy" TEXT NOT NULL DEFAULT '',
    "validatedBy" TEXT NOT NULL DEFAULT '',
    "validatedAt" TIMESTAMP(3),
    "returnReason" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "Minutes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MinutesActionItem" (
    "id" TEXT NOT NULL,
    "minutesId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "task" TEXT NOT NULL,
    "owner" TEXT NOT NULL,
    "due" DATE NOT NULL,
    "done" BOOLEAN NOT NULL DEFAULT false,
    "doneBy" TEXT NOT NULL DEFAULT '',
    "doneAt" TIMESTAMP(3),

    CONSTRAINT "MinutesActionItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Election" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'Entered in DCS',
    "title" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "positions" TEXT[],
    "votingDay" DATE NOT NULL,
    "status" TEXT NOT NULL,
    "eligible" INTEGER NOT NULL DEFAULT 0,
    "note" TEXT NOT NULL DEFAULT '',
    "publishedBy" TEXT NOT NULL DEFAULT '',
    "publishedAt" TIMESTAMP(3),

    CONSTRAINT "Election_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Candidate" (
    "id" TEXT NOT NULL,
    "electionId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "position" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "claim" TEXT NOT NULL DEFAULT '',
    "replaces" TEXT NOT NULL DEFAULT '',
    "addedBy" TEXT NOT NULL,
    "reviewedBy" TEXT NOT NULL DEFAULT '',
    "votes" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "Candidate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Ballot" (
    "id" SERIAL NOT NULL,
    "electionId" TEXT NOT NULL,
    "voterId" TEXT NOT NULL,
    "voter" TEXT NOT NULL,
    "position" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Ballot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Member" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'Entered in DCS',
    "name" TEXT NOT NULL,
    "nationalId" TEXT NOT NULL,
    "gender" TEXT NOT NULL,
    "birthYear" INTEGER NOT NULL,
    "phone" TEXT NOT NULL DEFAULT '',
    "joined" DATE NOT NULL,
    "shares" INTEGER NOT NULL DEFAULT 0,
    "nida" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "statusReason" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "Member_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShareOffer" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'Entered in DCS',
    "title" TEXT NOT NULL,
    "shareValue" DECIMAL(18,2) NOT NULL,
    "minShares" INTEGER NOT NULL,
    "maxShares" INTEGER NOT NULL,
    "installments" INTEGER NOT NULL,
    "closesOn" DATE NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL,
    "publishedBy" TEXT NOT NULL,
    "publishedOn" DATE NOT NULL,

    CONSTRAINT "ShareOffer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SharePayment" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'Entered in DCS',
    "member" TEXT NOT NULL,
    "offerId" TEXT NOT NULL DEFAULT '',
    "shares" INTEGER NOT NULL DEFAULT 0,
    "amount" DECIMAL(18,2) NOT NULL,
    "type" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "transactionId" TEXT NOT NULL DEFAULT '',
    "date" DATE NOT NULL,
    "status" TEXT NOT NULL,
    "verifiedBy" TEXT NOT NULL DEFAULT '',
    "verifiedOn" DATE,
    "rejectReason" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "SharePayment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SharePayout" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'Entered in DCS',
    "member" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "shares" INTEGER NOT NULL,
    "capital" DECIMAL(18,2) NOT NULL,
    "profit" DECIMAL(18,2) NOT NULL,
    "total" DECIMAL(18,2) NOT NULL,
    "date" DATE NOT NULL,
    "status" TEXT NOT NULL,

    CONSTRAINT "SharePayout_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MemberDocument" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'Entered in DCS',
    "kind" TEXT NOT NULL,
    "member" TEXT NOT NULL,
    "memberNumber" TEXT NOT NULL,
    "cooperative" TEXT NOT NULL,
    "shares" INTEGER NOT NULL DEFAULT 0,
    "value" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "title" TEXT NOT NULL DEFAULT '',
    "period" TEXT NOT NULL DEFAULT '',
    "reason" TEXT NOT NULL DEFAULT '',
    "validUntil" DATE,
    "issuedBy" TEXT NOT NULL,
    "issuedByRole" TEXT NOT NULL,
    "issuedOn" DATE NOT NULL,
    "chairperson" TEXT NOT NULL DEFAULT '',
    "secretary" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL,

    CONSTRAINT "MemberDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Season" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "from" DATE NOT NULL,
    "to" DATE NOT NULL,
    "status" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Season_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CatalogueCluster" (
    "id" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "english" TEXT NOT NULL DEFAULT '',
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CatalogueCluster_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CatalogueValueChain" (
    "id" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "clusterId" INTEGER NOT NULL,
    "isic" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CatalogueValueChain_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CropCategory" (
    "id" TEXT NOT NULL,
    "valueChainId" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CropCategory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Crop" (
    "id" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "variety" TEXT NOT NULL DEFAULT '',
    "unit" TEXT NOT NULL DEFAULT 'kg',
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Crop_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CoopValueChain" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'Entered in DCS',
    "valueChainId" INTEGER NOT NULL,
    "valueChain" TEXT NOT NULL,
    "clusterId" INTEGER NOT NULL,
    "cluster" TEXT NOT NULL,
    "isic" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "reason" TEXT NOT NULL DEFAULT '',
    "requestedBy" TEXT NOT NULL DEFAULT '',
    "reviewedBy" TEXT NOT NULL DEFAULT '',
    "reviewNote" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "CoopValueChain_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Product" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'Entered in DCS',
    "valueChain" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "variety" TEXT NOT NULL DEFAULT '',
    "unit" TEXT NOT NULL DEFAULT 'kg',
    "status" TEXT NOT NULL,

    CONSTRAINT "Product_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Plan" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'Entered in DCS',
    "member" TEXT NOT NULL,
    "season" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "valueChain" TEXT NOT NULL,
    "area" DOUBLE PRECISION NOT NULL,
    "planned" DOUBLE PRECISION NOT NULL,
    "status" TEXT NOT NULL,
    "reviewedBy" TEXT NOT NULL DEFAULT '',
    "reason" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "Plan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Harvest" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'Entered in DCS',
    "member" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "batch" TEXT NOT NULL,
    "grade" TEXT NOT NULL,
    "quantity" DOUBLE PRECISION NOT NULL,
    "loss" DOUBLE PRECISION NOT NULL,
    "net" DOUBLE PRECISION NOT NULL,
    "status" TEXT NOT NULL,
    "reviewedBy" TEXT NOT NULL DEFAULT '',
    "reason" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "Harvest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Sale" (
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
    "date" DATE NOT NULL,
    "buyer" TEXT NOT NULL,
    "quantity" DOUBLE PRECISION NOT NULL,
    "price" DECIMAL(18,2) NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "payment" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "reviewedBy" TEXT NOT NULL DEFAULT '',
    "reason" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "Sale_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BankAccount" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'Entered in DCS',
    "bank" TEXT NOT NULL,
    "accountName" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'RWF',
    "openingBalance" DECIMAL(18,2) NOT NULL,
    "openingDate" DATE NOT NULL,
    "signatories" TEXT[],
    "status" TEXT NOT NULL,
    "statusReason" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "BankAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Transaction" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'Entered in DCS',
    "accountId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "direction" INTEGER NOT NULL,
    "category" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "party" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "date" DATE NOT NULL,
    "method" TEXT NOT NULL,
    "files" JSONB NOT NULL DEFAULT '[]',
    "status" TEXT NOT NULL,
    "recordedBy" TEXT NOT NULL,
    "validatedBy" TEXT NOT NULL DEFAULT '',
    "reason" TEXT NOT NULL DEFAULT '',
    "reversalOf" TEXT NOT NULL DEFAULT '',
    "transferId" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "Transaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Transfer" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'Entered in DCS',
    "fromAccountId" TEXT NOT NULL,
    "toAccountId" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "requestedBy" TEXT NOT NULL,
    "decidedBy" TEXT NOT NULL DEFAULT '',
    "decisionNote" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "Transfer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProfitStatement" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'Entered in DCS',
    "period" TEXT NOT NULL,
    "from" DATE NOT NULL,
    "to" DATE NOT NULL,
    "accountId" TEXT NOT NULL DEFAULT '',
    "income" DECIMAL(18,2) NOT NULL,
    "expenses" DECIMAL(18,2) NOT NULL,
    "profit" DECIMAL(18,2) NOT NULL,
    "status" TEXT NOT NULL,
    "calculatedBy" TEXT NOT NULL,
    "validatedBy" TEXT NOT NULL DEFAULT '',
    "reason" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "ProfitStatement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BalanceSheet" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'Entered in DCS',
    "asOf" DATE NOT NULL,
    "lines" JSONB NOT NULL,
    "status" TEXT NOT NULL,
    "recordedBy" TEXT NOT NULL,
    "validatedBy" TEXT NOT NULL DEFAULT '',
    "reason" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "BalanceSheet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LedgerEntry" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'Entered in DCS',
    "date" DATE NOT NULL,
    "entry" TEXT NOT NULL,
    "debit" DECIMAL(18,2) NOT NULL,
    "credit" DECIMAL(18,2) NOT NULL,
    "status" TEXT NOT NULL,
    "recordedBy" TEXT NOT NULL,
    "validatedBy" TEXT NOT NULL DEFAULT '',
    "reason" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "LedgerEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Asset" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'Entered in DCS',
    "name" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "acquired" DATE NOT NULL,
    "custodian" TEXT NOT NULL,
    "cost" DECIMAL(18,2) NOT NULL,
    "method" TEXT NOT NULL DEFAULT 'Straight line',
    "rate" DOUBLE PRECISION NOT NULL,
    "status" TEXT NOT NULL,
    "statusReason" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "Asset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Depreciation" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "method" TEXT NOT NULL,
    "rate" DOUBLE PRECISION NOT NULL,
    "charge" DECIMAL(18,2) NOT NULL,
    "bookValue" DECIMAL(18,2) NOT NULL,
    "recordedBy" TEXT NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Depreciation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Liability" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'Entered in DCS',
    "party" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'Loan',
    "description" TEXT NOT NULL DEFAULT '',
    "principal" DECIMAL(18,2) NOT NULL,
    "rate" DOUBLE PRECISION NOT NULL,
    "startDate" DATE NOT NULL,
    "maturity" DATE NOT NULL,
    "status" TEXT NOT NULL,

    CONSTRAINT "Liability_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LoanInstallment" (
    "id" TEXT NOT NULL,
    "liabilityId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "of" INTEGER NOT NULL,
    "due" DATE NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "principal" DECIMAL(18,2) NOT NULL,
    "interest" DECIMAL(18,2) NOT NULL,
    "status" TEXT NOT NULL,
    "paidOn" DATE,
    "proof" JSONB,
    "markedBy" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "LoanInstallment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ComplianceCase" (
    "ref" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "cooperative" TEXT NOT NULL,
    "origin" TEXT NOT NULL,
    "requester" TEXT NOT NULL,
    "requesterId" TEXT,
    "requesterRole" TEXT NOT NULL,
    "urgency" TEXT NOT NULL,
    "requestedOn" DATE NOT NULL,
    "description" TEXT NOT NULL,
    "stage" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "category" TEXT,
    "scope" TEXT,
    "period" TEXT,
    "lead" TEXT,
    "team" TEXT,
    "schedule" TEXT,
    "location" TEXT,
    "conflictCheck" TEXT,
    "records" JSONB,
    "checklist" JSONB,
    "findings" JSONB,
    "report" JSONB,
    "responses" JSONB,
    "closedReason" TEXT,
    "decision" TEXT,
    "dispute" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ComplianceCase_pkey" PRIMARY KEY ("ref")
);

-- CreateTable
CREATE TABLE "ExternalReview" (
    "ref" TEXT NOT NULL,
    "caseRef" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "finding" TEXT NOT NULL,
    "requestedBy" TEXT NOT NULL,
    "requestedOn" DATE NOT NULL,
    "reason" TEXT NOT NULL,
    "files" INTEGER NOT NULL DEFAULT 0,
    "stage" INTEGER NOT NULL,
    "officer" TEXT,
    "reportSummary" TEXT,

    CONSTRAINT "ExternalReview_pkey" PRIMARY KEY ("ref")
);

-- CreateTable
CREATE TABLE "GaItem" (
    "id" SERIAL NOT NULL,
    "caseRef" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "agendaItem" TEXT NOT NULL,
    "meetingDate" DATE NOT NULL,
    "resolution" TEXT NOT NULL DEFAULT '',
    "decision" TEXT NOT NULL,
    "papers" TEXT[],
    "quorum" TEXT,
    "recordedBy" TEXT,
    "note" TEXT,

    CONSTRAINT "GaItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CorrectiveAction" (
    "ref" TEXT NOT NULL,
    "caseRef" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "owner" TEXT NOT NULL,
    "ownerRole" TEXT NOT NULL,
    "due" DATE NOT NULL,
    "evidence" TEXT NOT NULL DEFAULT '',
    "verification" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "progressNote" TEXT,
    "returnReason" TEXT,
    "verifiedBy" TEXT,

    CONSTRAINT "CorrectiveAction_pkey" PRIMARY KEY ("ref")
);

-- CreateIndex
CREATE UNIQUE INDEX "Cooperative_ref_key" ON "Cooperative"("ref");

-- CreateIndex
CREATE UNIQUE INDEX "Cooperative_tinNo_key" ON "Cooperative"("tinNo");

-- CreateIndex
CREATE UNIQUE INDEX "Account_username_key" ON "Account"("username");

-- CreateIndex
CREATE UNIQUE INDEX "Account_email_key" ON "Account"("email");

-- CreateIndex
CREATE INDEX "Account_cooperativeId_idx" ON "Account"("cooperativeId");

-- CreateIndex
CREATE INDEX "Account_role_idx" ON "Account"("role");

-- CreateIndex
CREATE INDEX "AccountNotice_accountId_at_idx" ON "AccountNotice"("accountId", "at");

-- CreateIndex
CREATE INDEX "AuditEvent_at_idx" ON "AuditEvent"("at");

-- CreateIndex
CREATE INDEX "AuditEvent_recordId_idx" ON "AuditEvent"("recordId");

-- CreateIndex
CREATE INDEX "AuditEvent_cooperativeId_at_idx" ON "AuditEvent"("cooperativeId", "at");

-- CreateIndex
CREATE INDEX "RefreshToken_familyId_idx" ON "RefreshToken"("familyId");

-- CreateIndex
CREATE INDEX "RefreshToken_userId_idx" ON "RefreshToken"("userId");

-- CreateIndex
CREATE INDEX "RefreshToken_familyExpiresAt_idx" ON "RefreshToken"("familyExpiresAt");

-- CreateIndex
CREATE INDEX "StoredFile_cooperativeId_idx" ON "StoredFile"("cooperativeId");

-- CreateIndex
CREATE INDEX "Announcement_cooperativeId_publishOn_idx" ON "Announcement"("cooperativeId", "publishOn");

-- CreateIndex
CREATE INDEX "Meeting_cooperativeId_date_idx" ON "Meeting"("cooperativeId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "MeetingInvitee_meetingId_name_key" ON "MeetingInvitee"("meetingId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "Minutes_meetingId_key" ON "Minutes"("meetingId");

-- CreateIndex
CREATE INDEX "Minutes_cooperativeId_idx" ON "Minutes"("cooperativeId");

-- CreateIndex
CREATE INDEX "MinutesActionItem_minutesId_position_idx" ON "MinutesActionItem"("minutesId", "position");

-- CreateIndex
CREATE INDEX "Election_cooperativeId_votingDay_idx" ON "Election"("cooperativeId", "votingDay");

-- CreateIndex
CREATE INDEX "Candidate_electionId_seq_idx" ON "Candidate"("electionId", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "Ballot_electionId_voterId_position_key" ON "Ballot"("electionId", "voterId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "Member_nationalId_key" ON "Member"("nationalId");

-- CreateIndex
CREATE INDEX "Member_cooperativeId_name_idx" ON "Member"("cooperativeId", "name");

-- CreateIndex
CREATE INDEX "ShareOffer_cooperativeId_status_idx" ON "ShareOffer"("cooperativeId", "status");

-- CreateIndex
CREATE INDEX "SharePayment_cooperativeId_member_idx" ON "SharePayment"("cooperativeId", "member");

-- CreateIndex
CREATE INDEX "SharePayout_cooperativeId_idx" ON "SharePayout"("cooperativeId");

-- CreateIndex
CREATE INDEX "MemberDocument_cooperativeId_member_idx" ON "MemberDocument"("cooperativeId", "member");

-- CreateIndex
CREATE UNIQUE INDEX "Season_name_key" ON "Season"("name");

-- CreateIndex
CREATE INDEX "CoopValueChain_cooperativeId_idx" ON "CoopValueChain"("cooperativeId");

-- CreateIndex
CREATE INDEX "Product_cooperativeId_idx" ON "Product"("cooperativeId");

-- CreateIndex
CREATE INDEX "Plan_cooperativeId_member_idx" ON "Plan"("cooperativeId", "member");

-- CreateIndex
CREATE INDEX "Harvest_cooperativeId_member_idx" ON "Harvest"("cooperativeId", "member");

-- CreateIndex
CREATE INDEX "Harvest_planId_idx" ON "Harvest"("planId");

-- CreateIndex
CREATE INDEX "Sale_cooperativeId_member_idx" ON "Sale"("cooperativeId", "member");

-- CreateIndex
CREATE UNIQUE INDEX "BankAccount_number_key" ON "BankAccount"("number");

-- CreateIndex
CREATE INDEX "BankAccount_cooperativeId_idx" ON "BankAccount"("cooperativeId");

-- CreateIndex
CREATE INDEX "Transaction_cooperativeId_date_idx" ON "Transaction"("cooperativeId", "date");

-- CreateIndex
CREATE INDEX "Transaction_accountId_status_idx" ON "Transaction"("accountId", "status");

-- CreateIndex
CREATE INDEX "Transfer_cooperativeId_idx" ON "Transfer"("cooperativeId");

-- CreateIndex
CREATE INDEX "ProfitStatement_cooperativeId_idx" ON "ProfitStatement"("cooperativeId");

-- CreateIndex
CREATE INDEX "BalanceSheet_cooperativeId_idx" ON "BalanceSheet"("cooperativeId");

-- CreateIndex
CREATE INDEX "LedgerEntry_cooperativeId_date_idx" ON "LedgerEntry"("cooperativeId", "date");

-- CreateIndex
CREATE INDEX "Asset_cooperativeId_idx" ON "Asset"("cooperativeId");

-- CreateIndex
CREATE UNIQUE INDEX "Depreciation_assetId_year_key" ON "Depreciation"("assetId", "year");

-- CreateIndex
CREATE INDEX "Liability_cooperativeId_idx" ON "Liability"("cooperativeId");

-- CreateIndex
CREATE UNIQUE INDEX "LoanInstallment_liabilityId_number_key" ON "LoanInstallment"("liabilityId", "number");

-- CreateIndex
CREATE INDEX "ComplianceCase_cooperativeId_requestedOn_idx" ON "ComplianceCase"("cooperativeId", "requestedOn");

-- CreateIndex
CREATE INDEX "ExternalReview_caseRef_idx" ON "ExternalReview"("caseRef");

-- CreateIndex
CREATE INDEX "GaItem_caseRef_idx" ON "GaItem"("caseRef");

-- CreateIndex
CREATE INDEX "CorrectiveAction_caseRef_idx" ON "CorrectiveAction"("caseRef");

-- CreateIndex
CREATE INDEX "CorrectiveAction_cooperativeId_due_idx" ON "CorrectiveAction"("cooperativeId", "due");

-- AddForeignKey
ALTER TABLE "Account" ADD CONSTRAINT "Account_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountNotice" ADD CONSTRAINT "AccountNotice_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FileBlob" ADD CONSTRAINT "FileBlob_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "StoredFile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MeetingInvitee" ADD CONSTRAINT "MeetingInvitee_meetingId_fkey" FOREIGN KEY ("meetingId") REFERENCES "Meeting"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Minutes" ADD CONSTRAINT "Minutes_meetingId_fkey" FOREIGN KEY ("meetingId") REFERENCES "Meeting"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MinutesActionItem" ADD CONSTRAINT "MinutesActionItem_minutesId_fkey" FOREIGN KEY ("minutesId") REFERENCES "Minutes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Candidate" ADD CONSTRAINT "Candidate_electionId_fkey" FOREIGN KEY ("electionId") REFERENCES "Election"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Ballot" ADD CONSTRAINT "Ballot_electionId_fkey" FOREIGN KEY ("electionId") REFERENCES "Election"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CatalogueValueChain" ADD CONSTRAINT "CatalogueValueChain_clusterId_fkey" FOREIGN KEY ("clusterId") REFERENCES "CatalogueCluster"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CropCategory" ADD CONSTRAINT "CropCategory_valueChainId_fkey" FOREIGN KEY ("valueChainId") REFERENCES "CatalogueValueChain"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Crop" ADD CONSTRAINT "Crop_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "CropCategory"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "BankAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Depreciation" ADD CONSTRAINT "Depreciation_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "Asset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LoanInstallment" ADD CONSTRAINT "LoanInstallment_liabilityId_fkey" FOREIGN KEY ("liabilityId") REFERENCES "Liability"("id") ON DELETE CASCADE ON UPDATE CASCADE;

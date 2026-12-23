-- LAB-3740: the daily limit of model calls per member, and provider failures counted apart from rejected answers.
-- A new table and a new column with a default; no stored value changes.

-- AlterTable
ALTER TABLE "MemberAiSummary" ADD COLUMN     "providerFailures" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "MemberAiSummaryCall" (
    "memberUid" TEXT NOT NULL,
    "slot" INTEGER NOT NULL,
    "calledAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MemberAiSummaryCall_pkey" PRIMARY KEY ("memberUid","slot")
);

-- AddForeignKey
ALTER TABLE "MemberAiSummaryCall" ADD CONSTRAINT "MemberAiSummaryCall_memberUid_fkey" FOREIGN KEY ("memberUid") REFERENCES "Member"("uid") ON DELETE CASCADE ON UPDATE CASCADE;


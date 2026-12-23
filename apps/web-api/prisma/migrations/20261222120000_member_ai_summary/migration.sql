-- LAB-3740: AI summaries of Job Aspirants for the Candidates page.
-- A new table and two enums only; no existing row or column changes.

-- CreateEnum
CREATE TYPE "MemberAiSummarySource" AS ENUM ('CV', 'PROFILE');

-- CreateEnum
CREATE TYPE "MemberAiSummaryStatus" AS ENUM ('RUNNING', 'READY', 'FAILED');

-- CreateTable
CREATE TABLE "MemberAiSummary" (
    "memberUid" TEXT NOT NULL,
    "source" "MemberAiSummarySource" NOT NULL,
    "status" "MemberAiSummaryStatus" NOT NULL,
    "inputHash" TEXT NOT NULL,
    "promptVersion" INTEGER NOT NULL,
    "brief" TEXT,
    "points" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "model" TEXT,
    "generatedAt" TIMESTAMP(3),
    "inputTokens" INTEGER,
    "outputTokens" INTEGER,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3),
    "errorCode" TEXT,
    "claimToken" TEXT,
    "claimedUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MemberAiSummary_pkey" PRIMARY KEY ("memberUid")
);

-- AddForeignKey
ALTER TABLE "MemberAiSummary" ADD CONSTRAINT "MemberAiSummary_memberUid_fkey" FOREIGN KEY ("memberUid") REFERENCES "Member"("uid") ON DELETE CASCADE ON UPDATE CASCADE;


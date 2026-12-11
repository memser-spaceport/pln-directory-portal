-- AlterEnum
ALTER TYPE "TeamClosureCandidateState" ADD VALUE 'REACTIVATED';

-- CreateEnum
CREATE TYPE "TeamClosureCandidateSource" AS ENUM ('AFFINITY', 'ACTIVITY_SCORECARD');

-- AlterTable (existing rows all came from Affinity: the column default backfills them)
ALTER TABLE "TeamClosureCandidate" ADD COLUMN "source" "TeamClosureCandidateSource" NOT NULL DEFAULT 'AFFINITY',
ADD COLUMN "score" INTEGER,
ADD COLUMN "autoConfirmed" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "reactivatedAt" TIMESTAMP(3),
ADD COLUMN "reactivatedByEmail" TEXT;

-- CreateIndex
CREATE INDEX "TeamClosureCandidate_source_state_idx" ON "TeamClosureCandidate"("source", "state");

-- CreateTable
CREATE TABLE "TeamActivityScorecard" (
    "id" SERIAL NOT NULL,
    "teamUid" TEXT NOT NULL,
    "score" INTEGER,
    "stage" TEXT,
    "aliveSignal" JSONB,
    "website" JSONB,
    "consecutiveWebsiteFailures" INTEGER NOT NULL DEFAULT 0,
    "aiSummary" TEXT,
    "aiEvidence" JSONB,
    "aiModel" TEXT,
    "aiUsage" JSONB,
    "checkedAt" TIMESTAMP(3),
    "aiScoredAt" TIMESTAMP(3),
    "claimedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TeamActivityScorecard_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TeamActivityScorecard_teamUid_key" ON "TeamActivityScorecard"("teamUid");

-- CreateIndex
CREATE INDEX "TeamActivityScorecard_score_idx" ON "TeamActivityScorecard"("score");

-- CreateIndex
CREATE INDEX "TeamActivityScorecard_checkedAt_idx" ON "TeamActivityScorecard"("checkedAt");

-- AddForeignKey
ALTER TABLE "TeamActivityScorecard" ADD CONSTRAINT "TeamActivityScorecard_teamUid_fkey" FOREIGN KEY ("teamUid") REFERENCES "Team"("uid") ON DELETE CASCADE ON UPDATE CASCADE;

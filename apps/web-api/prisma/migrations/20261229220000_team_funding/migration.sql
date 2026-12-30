-- CreateEnum
CREATE TYPE "TeamFundingRoundStatus" AS ENUM ('OPEN', 'CLOSED');

-- CreateEnum
CREATE TYPE "TeamFundingEnrichmentOutcome" AS ENUM ('OK', 'NO_SOURCES', 'EXTRACT_FAILED', 'SKIPPED');

-- CreateTable
CREATE TABLE "TeamFundingRound" (
    "id" SERIAL NOT NULL,
    "uid" TEXT NOT NULL,
    "teamUid" TEXT NOT NULL,
    "status" "TeamFundingRoundStatus" NOT NULL,
    "stage" TEXT,
    "announcedAt" TIMESTAMP(3),
    "amountUsd" DECIMAL(20,2),
    "sourceUrl" TEXT NOT NULL,
    "sourceName" TEXT NOT NULL,
    "newsItemUid" TEXT,
    "investorNames" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "lastCheckedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TeamFundingRound_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FundInvestment" (
    "id" SERIAL NOT NULL,
    "uid" TEXT NOT NULL,
    "fundTeamUid" TEXT NOT NULL,
    "backedTeamUid" TEXT,
    "backedTeamName" TEXT NOT NULL,
    "roundUid" TEXT,
    "announcedAt" TIMESTAMP(3),
    "amountUsd" DECIMAL(20,2),
    "sourceUrl" TEXT NOT NULL,
    "sourceName" TEXT NOT NULL,
    "lastCheckedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FundInvestment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TeamFundingEnrichment" (
    "id" SERIAL NOT NULL,
    "teamUid" TEXT NOT NULL,
    "lastRunAt" TIMESTAMP(3),
    "lastOutcome" "TeamFundingEnrichmentOutcome",
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TeamFundingEnrichment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TeamFundingRound_uid_key" ON "TeamFundingRound"("uid");

-- CreateIndex
CREATE INDEX "TeamFundingRound_teamUid_idx" ON "TeamFundingRound"("teamUid");

-- CreateIndex
CREATE INDEX "TeamFundingRound_status_idx" ON "TeamFundingRound"("status");

-- CreateIndex
CREATE INDEX "TeamFundingRound_announcedAt_idx" ON "TeamFundingRound"("announcedAt");

-- CreateIndex
CREATE UNIQUE INDEX "TeamFundingRound_teamUid_sourceUrl_status_announcedAt_key" ON "TeamFundingRound"("teamUid", "sourceUrl", "status", "announcedAt");

-- CreateIndex
CREATE UNIQUE INDEX "FundInvestment_uid_key" ON "FundInvestment"("uid");

-- CreateIndex
CREATE INDEX "FundInvestment_fundTeamUid_idx" ON "FundInvestment"("fundTeamUid");

-- CreateIndex
CREATE INDEX "FundInvestment_backedTeamUid_idx" ON "FundInvestment"("backedTeamUid");

-- CreateIndex
CREATE UNIQUE INDEX "FundInvestment_fundTeamUid_sourceUrl_backedTeamName_key" ON "FundInvestment"("fundTeamUid", "sourceUrl", "backedTeamName");

-- CreateIndex
CREATE UNIQUE INDEX "TeamFundingEnrichment_teamUid_key" ON "TeamFundingEnrichment"("teamUid");

-- CreateIndex
CREATE INDEX "TeamFundingEnrichment_lastRunAt_idx" ON "TeamFundingEnrichment"("lastRunAt");

-- AddForeignKey
ALTER TABLE "TeamFundingRound" ADD CONSTRAINT "TeamFundingRound_teamUid_fkey" FOREIGN KEY ("teamUid") REFERENCES "Team"("uid") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamFundingRound" ADD CONSTRAINT "TeamFundingRound_newsItemUid_fkey" FOREIGN KEY ("newsItemUid") REFERENCES "TeamNewsItem"("uid") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FundInvestment" ADD CONSTRAINT "FundInvestment_fundTeamUid_fkey" FOREIGN KEY ("fundTeamUid") REFERENCES "Team"("uid") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FundInvestment" ADD CONSTRAINT "FundInvestment_backedTeamUid_fkey" FOREIGN KEY ("backedTeamUid") REFERENCES "Team"("uid") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FundInvestment" ADD CONSTRAINT "FundInvestment_roundUid_fkey" FOREIGN KEY ("roundUid") REFERENCES "TeamFundingRound"("uid") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamFundingEnrichment" ADD CONSTRAINT "TeamFundingEnrichment_teamUid_fkey" FOREIGN KEY ("teamUid") REFERENCES "Team"("uid") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateEnum
CREATE TYPE "ProjectStatus" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "ProjectActivityProposal" AS ENUM ('ACTIVE', 'INACTIVE', 'UNCLASSIFIED');

-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "status" "ProjectStatus" NOT NULL DEFAULT 'ACTIVE';

-- CreateTable
CREATE TABLE "ProjectActivityAssessment" (
    "id" SERIAL NOT NULL,
    "uid" TEXT NOT NULL,
    "projectUid" TEXT NOT NULL,
    "proposal" "ProjectActivityProposal" NOT NULL DEFAULT 'UNCLASSIFIED',
    "reasons" JSONB NOT NULL DEFAULT '[]',
    "evidence" JSONB,
    "websiteFailures" INTEGER NOT NULL DEFAULT 0,
    "websiteFailedAt" TIMESTAMP(3),
    "checkedAt" TIMESTAMP(3),
    "claimedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "decidedStatus" "ProjectStatus",
    "decidedOnProposal" "ProjectActivityProposal",
    "decidedAt" TIMESTAMP(3),
    "decidedByEmail" TEXT,
    "decisionNote" VARCHAR(500),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProjectActivityAssessment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ProjectActivityAssessment_uid_key" ON "ProjectActivityAssessment"("uid");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectActivityAssessment_projectUid_key" ON "ProjectActivityAssessment"("projectUid");

-- AddForeignKey
ALTER TABLE "ProjectActivityAssessment" ADD CONSTRAINT "ProjectActivityAssessment_projectUid_fkey" FOREIGN KEY ("projectUid") REFERENCES "Project"("uid") ON DELETE CASCADE ON UPDATE CASCADE;


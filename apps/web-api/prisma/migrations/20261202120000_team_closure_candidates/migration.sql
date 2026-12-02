-- CreateEnum
CREATE TYPE "TeamClosureCandidateState" AS ENUM ('OPEN', 'CONFIRMED', 'DISMISSED');

-- CreateTable
CREATE TABLE "TeamClosureCandidate" (
    "id" SERIAL NOT NULL,
    "uid" TEXT NOT NULL,
    "teamUid" TEXT NOT NULL,
    "affinityCompanyUid" TEXT,
    "state" "TeamClosureCandidateState" NOT NULL DEFAULT 'OPEN',
    "signals" JSONB NOT NULL,
    "evidence" JSONB NOT NULL,
    "evidenceHash" VARCHAR(64) NOT NULL,
    "detectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewedAt" TIMESTAMP(3),
    "reviewedByEmail" TEXT,
    "reviewNote" VARCHAR(500),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TeamClosureCandidate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TeamClosureCandidate_uid_key" ON "TeamClosureCandidate"("uid");

-- CreateIndex
CREATE INDEX "TeamClosureCandidate_state_idx" ON "TeamClosureCandidate"("state");

-- CreateIndex
CREATE INDEX "TeamClosureCandidate_teamUid_idx" ON "TeamClosureCandidate"("teamUid");

-- AddForeignKey
ALTER TABLE "TeamClosureCandidate" ADD CONSTRAINT "TeamClosureCandidate_teamUid_fkey" FOREIGN KEY ("teamUid") REFERENCES "Team"("uid") ON DELETE CASCADE ON UPDATE CASCADE;


-- At most one open closure candidate per team (partial index; not expressible in Prisma schema)
CREATE UNIQUE INDEX "TeamClosureCandidate_teamUid_open_key" ON "TeamClosureCandidate"("teamUid") WHERE "state" = 'OPEN';

-- A role typed into the Job Board stays here until a Directory Admin approves it.
CREATE TYPE "JobOpeningSubmissionStatus" AS ENUM ('OPEN', 'APPROVED', 'REJECTED');

CREATE TABLE "JobOpeningSubmission" (
    "id" SERIAL NOT NULL,
    "uid" TEXT NOT NULL,
    "teamUid" TEXT NOT NULL,
    "authorMemberUid" TEXT NOT NULL,
    "roleTitle" TEXT NOT NULL,
    "roleCategory" TEXT NOT NULL,
    "seniority" TEXT NOT NULL,
    "workMode" TEXT NOT NULL,
    "location" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "descriptionHtml" TEXT NOT NULL,
    "status" "JobOpeningSubmissionStatus" NOT NULL DEFAULT 'OPEN',
    "jobOpeningUid" TEXT,
    "reviewedByMemberUid" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "JobOpeningSubmission_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "JobOpeningSubmission_uid_key" ON "JobOpeningSubmission"("uid");
CREATE UNIQUE INDEX "JobOpeningSubmission_jobOpeningUid_key" ON "JobOpeningSubmission"("jobOpeningUid");
CREATE INDEX "JobOpeningSubmission_teamUid_idx" ON "JobOpeningSubmission"("teamUid");
CREATE INDEX "JobOpeningSubmission_authorMemberUid_idx" ON "JobOpeningSubmission"("authorMemberUid");
CREATE INDEX "JobOpeningSubmission_status_idx" ON "JobOpeningSubmission"("status");
CREATE INDEX "JobOpeningSubmission_createdAt_idx" ON "JobOpeningSubmission"("createdAt");

ALTER TABLE "JobOpeningSubmission" ADD CONSTRAINT "JobOpeningSubmission_teamUid_fkey" FOREIGN KEY ("teamUid") REFERENCES "Team"("uid") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "JobOpeningSubmission" ADD CONSTRAINT "JobOpeningSubmission_authorMemberUid_fkey" FOREIGN KEY ("authorMemberUid") REFERENCES "Member"("uid") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "JobOpeningSubmission" ADD CONSTRAINT "JobOpeningSubmission_jobOpeningUid_fkey" FOREIGN KEY ("jobOpeningUid") REFERENCES "JobOpening"("uid") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "JobOpeningSubmission" ADD CONSTRAINT "JobOpeningSubmission_reviewedByMemberUid_fkey" FOREIGN KEY ("reviewedByMemberUid") REFERENCES "Member"("uid") ON DELETE SET NULL ON UPDATE CASCADE;

-- A lead or admin can hide a manual or enriched role without changing the crawler status.
ALTER TABLE "JobOpening" ADD COLUMN "inactiveAt" TIMESTAMP(3);
ALTER TABLE "JobOpening" ADD COLUMN "restoredAt" TIMESTAMP(3);
CREATE INDEX "JobOpening_inactiveAt_idx" ON "JobOpening"("inactiveAt");

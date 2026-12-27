-- Admin-controlled Candidates access. Team leads keep access without this flag.

-- AlterTable
ALTER TABLE "Member" ADD COLUMN "canViewCandidates" BOOLEAN NOT NULL DEFAULT false;

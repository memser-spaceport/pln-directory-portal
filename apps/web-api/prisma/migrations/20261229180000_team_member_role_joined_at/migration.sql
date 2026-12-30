-- LAB-3815. Two steps on purpose: added without a default, the old rows stay NULL ("not known"); a default in ADD COLUMN
-- would give every old member the date of this deploy.
--
-- Each migration of LAB-3815 locks one table that is in use. Prisma runs a file as one transaction, so a file that locks
-- "TeamMemberRole" and then "Team" can deadlock with a team save, which takes them the other way round.
ALTER TABLE "TeamMemberRole" ADD COLUMN "joinedAt" TIMESTAMP(3);
ALTER TABLE "TeamMemberRole" ALTER COLUMN "joinedAt" SET DEFAULT (now() AT TIME ZONE 'UTC');

-- LAB-3814: Team Admin. A constant default does not rewrite the table.
ALTER TABLE "TeamMemberRole" ADD COLUMN "teamAdmin" BOOLEAN NOT NULL DEFAULT false;

-- One person has one role on a team. Every stored row passes, because the column above is false in all of them.
ALTER TABLE "TeamMemberRole"
  ADD CONSTRAINT "TeamMemberRole_one_mark_check" CHECK (NOT ("teamLead" AND "teamAdmin"));

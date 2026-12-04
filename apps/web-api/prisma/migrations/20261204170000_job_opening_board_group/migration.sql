-- A source board listed as its own group under the host team (LAB-3516). Null for the team's own roles.
ALTER TABLE "JobOpening" ADD COLUMN "boardGroup" TEXT;

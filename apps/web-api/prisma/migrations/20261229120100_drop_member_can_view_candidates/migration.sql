-- Candidates access now uses the candidates.view permission (LAB-3812).

ALTER TABLE "Member" DROP COLUMN "canViewCandidates";

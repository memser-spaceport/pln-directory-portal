-- Sign-up attribution: the invite code and the link that carried it (invite, digest, job_share).
ALTER TABLE "Member" ADD COLUMN "referralCode" TEXT,
ADD COLUMN "referralLinkType" TEXT;

-- Optional posting URL on a form submission. Approve copies it to JobOpening.sourceLink.
ALTER TABLE "JobOpeningSubmission" ADD COLUMN "sourceLink" TEXT;

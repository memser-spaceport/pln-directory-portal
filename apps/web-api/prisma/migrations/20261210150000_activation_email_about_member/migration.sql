-- LAB-3600: the member an activation email is about (T2 "Viewed a member"), so T2 goes out once per viewer and viewed
-- member. Additive only: a nullable column, null for every existing row, so no backfill.

-- AlterTable
ALTER TABLE "ActivationEmailSend" ADD COLUMN     "aboutMemberUid" TEXT;

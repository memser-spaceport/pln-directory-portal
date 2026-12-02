-- LAB-3506: shared send rules for activation emails. Additive only: nullable columns, a default-true
-- boolean and a new table, so existing rows need no backfill.

-- AlterTable
ALTER TABLE "Member" ADD COLUMN "lastSeenAt" TIMESTAMP(3),
ADD COLUMN "profileUpdatedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Team" ADD COLUMN "profileUpdatedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "NotificationSetting" ADD COLUMN "activationEmailsEnabled" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "ActivationEmailSend" (
    "uid" TEXT NOT NULL,
    "memberUid" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "teamUid" TEXT,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ActivationEmailSend_pkey" PRIMARY KEY ("uid")
);

-- CreateIndex
CREATE INDEX "ActivationEmailSend_memberUid_sentAt_idx" ON "ActivationEmailSend"("memberUid", "sentAt");

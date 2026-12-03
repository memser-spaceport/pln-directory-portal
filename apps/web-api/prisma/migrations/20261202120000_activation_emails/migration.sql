-- LAB-3506: shared send rules for activation emails. Additive only: a default-true boolean and new tables, so
-- existing rows need no backfill. The activity timestamps live in MemberActivity / TeamActivity, not on Member
-- and Team, so no member or team read (Prisma `include` returns every scalar) can expose them.

-- AlterTable
ALTER TABLE "NotificationSetting" ADD COLUMN     "activationEmailsEnabled" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "ActivationEmailSend" (
    "uid" TEXT NOT NULL,
    "memberUid" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "teamUid" TEXT,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ActivationEmailSend_pkey" PRIMARY KEY ("uid")
);

-- CreateTable
CREATE TABLE "MemberActivity" (
    "memberUid" TEXT NOT NULL,
    "lastSeenAt" TIMESTAMP(3),
    "profileUpdatedAt" TIMESTAMP(3),

    CONSTRAINT "MemberActivity_pkey" PRIMARY KEY ("memberUid")
);

-- CreateTable
CREATE TABLE "TeamActivity" (
    "teamUid" TEXT NOT NULL,
    "profileUpdatedAt" TIMESTAMP(3),

    CONSTRAINT "TeamActivity_pkey" PRIMARY KEY ("teamUid")
);

-- CreateIndex
CREATE INDEX "ActivationEmailSend_memberUid_sentAt_idx" ON "ActivationEmailSend"("memberUid", "sentAt");

-- AddForeignKey
ALTER TABLE "MemberActivity" ADD CONSTRAINT "MemberActivity_memberUid_fkey" FOREIGN KEY ("memberUid") REFERENCES "Member"("uid") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamActivity" ADD CONSTRAINT "TeamActivity_teamUid_fkey" FOREIGN KEY ("teamUid") REFERENCES "Team"("uid") ON DELETE CASCADE ON UPDATE CASCADE;


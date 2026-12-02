-- AlterEnum
ALTER TYPE "PushNotificationCategory" ADD VALUE IF NOT EXISTS 'OFFICE_HOURS_REQUEST';

-- CreateTable
CREATE TABLE "TimeRequest" (
    "id" SERIAL NOT NULL,
    "uid" TEXT NOT NULL,
    "requesterUid" TEXT NOT NULL,
    "targetMemberUid" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TimeRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TimeRequest_uid_key" ON "TimeRequest"("uid");

-- CreateIndex
CREATE INDEX "TimeRequest_targetMemberUid_createdAt_idx" ON "TimeRequest"("targetMemberUid", "createdAt");

-- AddForeignKey
ALTER TABLE "TimeRequest" ADD CONSTRAINT "TimeRequest_requesterUid_fkey" FOREIGN KEY ("requesterUid") REFERENCES "Member"("uid") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TimeRequest" ADD CONSTRAINT "TimeRequest_targetMemberUid_fkey" FOREIGN KEY ("targetMemberUid") REFERENCES "Member"("uid") ON DELETE RESTRICT ON UPDATE CASCADE;


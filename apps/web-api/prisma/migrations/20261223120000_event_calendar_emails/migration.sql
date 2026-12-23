-- LAB-3751 stage 2: the daily email about events in calendars.
-- Additive only: three new tables, one enum, a nullable column and a column with a constant default (on), so no
-- existing row changes meaning.

-- CreateEnum
CREATE TYPE "PLEventCalendarEmailStatus" AS ENUM ('CLAIMED', 'SENT', 'FAILED', 'PREVIEW');

-- AlterTable
ALTER TABLE "PLEventCalendar" ADD COLUMN     "ownerNotifiedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "NotificationSetting" ADD COLUMN     "calendarUpdateEmailsEnabled" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "PLEventCalendarEmailItem" (
    "uid" TEXT NOT NULL,
    "memberUid" TEXT NOT NULL,
    "changeUid" TEXT NOT NULL,
    "eventUid" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL,
    "emailUid" TEXT,
    "closedAt" TIMESTAMP(3),

    CONSTRAINT "PLEventCalendarEmailItem_pkey" PRIMARY KEY ("uid")
);

-- CreateTable
CREATE TABLE "PLEventCalendarEmail" (
    "uid" TEXT NOT NULL,
    "memberUid" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "status" "PLEventCalendarEmailStatus" NOT NULL,
    "events" INTEGER NOT NULL,
    "sesMessageId" TEXT,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL,
    "sentAt" TIMESTAMP(3),

    CONSTRAINT "PLEventCalendarEmail_pkey" PRIMARY KEY ("uid")
);

-- CreateTable
CREATE TABLE "PLEventCalendarEmailState" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "emailSendingStartedAt" TIMESTAMP(3),
    "lastRunAt" TIMESTAMP(3),

    CONSTRAINT "PLEventCalendarEmailState_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PLEventCalendarEmailItem_closedAt_createdAt_idx" ON "PLEventCalendarEmailItem"("closedAt", "createdAt");

-- CreateIndex
CREATE INDEX "PLEventCalendarEmailItem_emailUid_idx" ON "PLEventCalendarEmailItem"("emailUid");

-- CreateIndex
CREATE UNIQUE INDEX "PLEventCalendarEmailItem_memberUid_changeUid_key" ON "PLEventCalendarEmailItem"("memberUid", "changeUid");

-- CreateIndex
CREATE UNIQUE INDEX "PLEventCalendarEmail_memberUid_day_key" ON "PLEventCalendarEmail"("memberUid", "day");

-- AddForeignKey
ALTER TABLE "PLEventCalendarEmailItem" ADD CONSTRAINT "PLEventCalendarEmailItem_memberUid_fkey" FOREIGN KEY ("memberUid") REFERENCES "Member"("uid") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PLEventCalendarEmailItem" ADD CONSTRAINT "PLEventCalendarEmailItem_changeUid_fkey" FOREIGN KEY ("changeUid") REFERENCES "PLEventCalendarChange"("uid") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PLEventCalendarEmailItem" ADD CONSTRAINT "PLEventCalendarEmailItem_emailUid_fkey" FOREIGN KEY ("emailUid") REFERENCES "PLEventCalendarEmail"("uid") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PLEventCalendarEmail" ADD CONSTRAINT "PLEventCalendarEmail_memberUid_fkey" FOREIGN KEY ("memberUid") REFERENCES "Member"("uid") ON DELETE CASCADE ON UPDATE CASCADE;


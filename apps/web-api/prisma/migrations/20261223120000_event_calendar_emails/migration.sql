-- LAB-3751: calendar emails (right away S1/S2, combined, weekly S3). Additive only: new enums and tables, two new
-- columns with safe defaults (NotificationSetting.calendarUpdateEmailsEnabled true, PLEventCalendar.ownerNotifiedAt null).
-- No row of an existing table is changed.

-- CreateEnum
CREATE TYPE "PLEventCalendarEmailFrequency" AS ENUM ('WEEKLY', 'INSTANT', 'OFF');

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
    "instantEmailUid" TEXT,
    "instantHeldAt" TIMESTAMP(3),
    "instantClosedAt" TIMESTAMP(3),
    "weeklyEmailUid" TEXT,
    "weeklyClosedAt" TIMESTAMP(3),

    CONSTRAINT "PLEventCalendarEmailItem_pkey" PRIMARY KEY ("uid")
);

-- CreateTable
CREATE TABLE "PLEventCalendarEmailSetting" (
    "uid" TEXT NOT NULL,
    "memberUid" TEXT NOT NULL,
    "calendarKind" "FollowEntityType" NOT NULL,
    "calendarValue" TEXT NOT NULL,
    "frequency" "PLEventCalendarEmailFrequency" NOT NULL DEFAULT 'WEEKLY',
    "frequencyBeforeStop" "PLEventCalendarEmailFrequency",
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PLEventCalendarEmailSetting_pkey" PRIMARY KEY ("uid")
);

-- CreateTable
CREATE TABLE "PLEventCalendarEmail" (
    "uid" TEXT NOT NULL,
    "memberUid" TEXT NOT NULL,
    "sendKey" TEXT NOT NULL,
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
CREATE INDEX "PLEventCalendarEmailItem_instantClosedAt_createdAt_idx" ON "PLEventCalendarEmailItem"("instantClosedAt", "createdAt");

-- CreateIndex
CREATE INDEX "PLEventCalendarEmailItem_weeklyClosedAt_memberUid_idx" ON "PLEventCalendarEmailItem"("weeklyClosedAt", "memberUid");

-- CreateIndex
CREATE INDEX "PLEventCalendarEmailItem_instantEmailUid_idx" ON "PLEventCalendarEmailItem"("instantEmailUid");

-- CreateIndex
CREATE INDEX "PLEventCalendarEmailItem_weeklyEmailUid_idx" ON "PLEventCalendarEmailItem"("weeklyEmailUid");

-- CreateIndex
CREATE UNIQUE INDEX "PLEventCalendarEmailItem_memberUid_changeUid_key" ON "PLEventCalendarEmailItem"("memberUid", "changeUid");

-- CreateIndex
CREATE UNIQUE INDEX "PLEventCalendarEmailSetting_memberUid_calendarKind_calendar_key" ON "PLEventCalendarEmailSetting"("memberUid", "calendarKind", "calendarValue");

-- CreateIndex
CREATE INDEX "PLEventCalendarEmail_memberUid_createdAt_idx" ON "PLEventCalendarEmail"("memberUid", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PLEventCalendarEmail_memberUid_sendKey_key" ON "PLEventCalendarEmail"("memberUid", "sendKey");

-- AddForeignKey
ALTER TABLE "PLEventCalendarEmailItem" ADD CONSTRAINT "PLEventCalendarEmailItem_memberUid_fkey" FOREIGN KEY ("memberUid") REFERENCES "Member"("uid") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PLEventCalendarEmailItem" ADD CONSTRAINT "PLEventCalendarEmailItem_changeUid_fkey" FOREIGN KEY ("changeUid") REFERENCES "PLEventCalendarChange"("uid") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PLEventCalendarEmailItem" ADD CONSTRAINT "PLEventCalendarEmailItem_instantEmailUid_fkey" FOREIGN KEY ("instantEmailUid") REFERENCES "PLEventCalendarEmail"("uid") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PLEventCalendarEmailItem" ADD CONSTRAINT "PLEventCalendarEmailItem_weeklyEmailUid_fkey" FOREIGN KEY ("weeklyEmailUid") REFERENCES "PLEventCalendarEmail"("uid") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PLEventCalendarEmailSetting" ADD CONSTRAINT "PLEventCalendarEmailSetting_memberUid_fkey" FOREIGN KEY ("memberUid") REFERENCES "Member"("uid") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PLEventCalendarEmail" ADD CONSTRAINT "PLEventCalendarEmail_memberUid_fkey" FOREIGN KEY ("memberUid") REFERENCES "Member"("uid") ON DELETE CASCADE ON UPDATE CASCADE;


-- LAB-3751: in-app notices about new, changed and cancelled events in calendars.
-- Additive only: four new tables, and a column with a constant default, so existing owners get notices too.

-- CreateEnum
CREATE TYPE "PLEventCalendarChangeKind" AS ENUM ('NEW', 'UPDATED', 'CANCELLED');

-- AlterTable
ALTER TABLE "PLEventCalendar" ADD COLUMN     "ownerNotified" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "PLEventCalendarSnapshot" (
    "eventUid" TEXT NOT NULL,
    "state" JSONB NOT NULL,
    "eventUpdatedAt" TIMESTAMP(3) NOT NULL,
    "gatheringUid" TEXT,
    "gathering" TEXT,
    "gatheringTimezone" TEXT,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "ownMemberUids" TEXT[] DEFAULT ARRAY[]::TEXT[],

    CONSTRAINT "PLEventCalendarSnapshot_pkey" PRIMARY KEY ("eventUid")
);

-- CreateTable
CREATE TABLE "PLEventCalendarChange" (
    "uid" TEXT NOT NULL,
    "eventUid" TEXT NOT NULL,
    "kind" "PLEventCalendarChangeKind" NOT NULL,
    "fields" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "before" JSONB,
    "after" JSONB,
    "changedAt" TIMESTAMP(3) NOT NULL,
    "detectedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PLEventCalendarChange_pkey" PRIMARY KEY ("uid")
);

-- CreateTable
CREATE TABLE "PLEventCalendarNotice" (
    "uid" TEXT NOT NULL,
    "memberUid" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "changeUid" TEXT,
    "position" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL,
    "sentAt" TIMESTAMP(3),
    "skippedAt" TIMESTAMP(3),

    CONSTRAINT "PLEventCalendarNotice_pkey" PRIMARY KEY ("uid")
);

-- CreateTable
CREATE TABLE "PLEventCalendarScanState" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "lastScanAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PLEventCalendarScanState_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PLEventCalendarSnapshot_endsAt_idx" ON "PLEventCalendarSnapshot"("endsAt");

-- CreateIndex
CREATE INDEX "PLEventCalendarChange_detectedAt_idx" ON "PLEventCalendarChange"("detectedAt");

-- CreateIndex
CREATE INDEX "PLEventCalendarNotice_createdAt_idx" ON "PLEventCalendarNotice"("createdAt");

-- CreateIndex
CREATE INDEX "PLEventCalendarNotice_changeUid_idx" ON "PLEventCalendarNotice"("changeUid");

-- CreateIndex
CREATE UNIQUE INDEX "PLEventCalendarNotice_memberUid_dedupeKey_key" ON "PLEventCalendarNotice"("memberUid", "dedupeKey");

-- AddForeignKey
ALTER TABLE "PLEventCalendarNotice" ADD CONSTRAINT "PLEventCalendarNotice_memberUid_fkey" FOREIGN KEY ("memberUid") REFERENCES "Member"("uid") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PLEventCalendarNotice" ADD CONSTRAINT "PLEventCalendarNotice_changeUid_fkey" FOREIGN KEY ("changeUid") REFERENCES "PLEventCalendarChange"("uid") ON DELETE CASCADE ON UPDATE CASCADE;


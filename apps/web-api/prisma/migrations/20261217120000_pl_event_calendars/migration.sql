-- LAB-3664: custom events calendars, and follows of focus areas, cities and shared calendars.
-- Additive only. No statement here uses the new FollowEntityType values, so adding them in this migration is safe
-- (Postgres refuses a value added by ALTER TYPE ... ADD VALUE only when the same transaction uses it).

-- CreateEnum
CREATE TYPE "PLEventCalendarVisibility" AS ENUM ('PRIVATE', 'MEMBERS', 'LINK');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "FollowEntityType" ADD VALUE 'FOCUS_AREA';
ALTER TYPE "FollowEntityType" ADD VALUE 'CITY';
ALTER TYPE "FollowEntityType" ADD VALUE 'EVENT_CALENDAR';

-- CreateTable
CREATE TABLE "PLEventCalendar" (
    "id" SERIAL NOT NULL,
    "uid" TEXT NOT NULL,
    "ownerUid" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "focus" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "city" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "host" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "topic" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "visibility" "PLEventCalendarVisibility" NOT NULL DEFAULT 'PRIVATE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PLEventCalendar_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PLEventCalendar_uid_key" ON "PLEventCalendar"("uid");

-- CreateIndex
CREATE INDEX "PLEventCalendar_ownerUid_idx" ON "PLEventCalendar"("ownerUid");

-- AddForeignKey
ALTER TABLE "PLEventCalendar" ADD CONSTRAINT "PLEventCalendar_ownerUid_fkey" FOREIGN KEY ("ownerUid") REFERENCES "Member"("uid") ON DELETE CASCADE ON UPDATE CASCADE;


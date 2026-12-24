-- LAB-3794: later calendar changes wait for one Monday in-app summary. Additive only.

-- CreateTable
CREATE TABLE "PLEventCalendarWeeklyItem" (
    "uid" TEXT NOT NULL,
    "memberUid" TEXT NOT NULL,
    "changeUid" TEXT NOT NULL,
    "eventUid" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL,
    "closedAt" TIMESTAMP(3),

    CONSTRAINT "PLEventCalendarWeeklyItem_pkey" PRIMARY KEY ("uid")
);

-- CreateIndex
CREATE INDEX "PLEventCalendarWeeklyItem_closedAt_createdAt_idx" ON "PLEventCalendarWeeklyItem"("closedAt", "createdAt");

-- CreateIndex
CREATE INDEX "PLEventCalendarWeeklyItem_memberUid_closedAt_idx" ON "PLEventCalendarWeeklyItem"("memberUid", "closedAt");

-- CreateIndex
CREATE UNIQUE INDEX "PLEventCalendarWeeklyItem_memberUid_changeUid_key" ON "PLEventCalendarWeeklyItem"("memberUid", "changeUid");

-- AddForeignKey
ALTER TABLE "PLEventCalendarWeeklyItem" ADD CONSTRAINT "PLEventCalendarWeeklyItem_memberUid_fkey" FOREIGN KEY ("memberUid") REFERENCES "Member"("uid") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PLEventCalendarWeeklyItem" ADD CONSTRAINT "PLEventCalendarWeeklyItem_changeUid_fkey" FOREIGN KEY ("changeUid") REFERENCES "PLEventCalendarChange"("uid") ON DELETE CASCADE ON UPDATE CASCADE;

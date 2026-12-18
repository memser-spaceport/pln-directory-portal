-- AlterTable
ALTER TABLE "PLEventAssociation" ADD COLUMN     "fromHostName" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "PLEventGuestOptOut" (
    "id" SERIAL NOT NULL,
    "uid" TEXT NOT NULL,
    "eventUid" TEXT NOT NULL,
    "memberUid" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PLEventGuestOptOut_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PLEventGuestOptOut_uid_key" ON "PLEventGuestOptOut"("uid");

-- CreateIndex
CREATE INDEX "PLEventGuestOptOut_memberUid_idx" ON "PLEventGuestOptOut"("memberUid");

-- CreateIndex
CREATE UNIQUE INDEX "PLEventGuestOptOut_eventUid_memberUid_key" ON "PLEventGuestOptOut"("eventUid", "memberUid");

-- AddForeignKey
ALTER TABLE "PLEventGuestOptOut" ADD CONSTRAINT "PLEventGuestOptOut_eventUid_fkey" FOREIGN KEY ("eventUid") REFERENCES "PLEvent"("uid") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PLEventGuestOptOut" ADD CONSTRAINT "PLEventGuestOptOut_memberUid_fkey" FOREIGN KEY ("memberUid") REFERENCES "Member"("uid") ON DELETE CASCADE ON UPDATE CASCADE;


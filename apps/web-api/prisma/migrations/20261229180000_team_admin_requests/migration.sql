-- LAB-3815. Two steps on purpose: added without a default, the old rows stay NULL ("not known"); a default in ADD COLUMN
-- would give every old member the date of this deploy.
ALTER TABLE "TeamMemberRole" ADD COLUMN "joinedAt" TIMESTAMP(3);
ALTER TABLE "TeamMemberRole" ALTER COLUMN "joinedAt" SET DEFAULT CURRENT_TIMESTAMP;

-- CreateEnum
CREATE TYPE "TeamAdminRequestStatus" AS ENUM ('OPEN', 'APPROVED', 'DECLINED', 'CLOSED');

-- CreateTable
CREATE TABLE "TeamAdminRequest" (
    "id" SERIAL NOT NULL,
    "uid" TEXT NOT NULL,
    "teamUid" TEXT NOT NULL,
    "memberUid" TEXT NOT NULL,
    "status" "TeamAdminRequestStatus" NOT NULL DEFAULT 'OPEN',
    "decidedByUid" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TeamAdminRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TeamAdminRequest_uid_key" ON "TeamAdminRequest"("uid");

-- CreateIndex
CREATE INDEX "TeamAdminRequest_teamUid_status_idx" ON "TeamAdminRequest"("teamUid", "status");

-- CreateIndex
CREATE INDEX "TeamAdminRequest_memberUid_createdAt_idx" ON "TeamAdminRequest"("memberUid", "createdAt");

-- One open request per member and team. Prisma cannot describe a partial index, so it is only here.
CREATE UNIQUE INDEX "TeamAdminRequest_open_key" ON "TeamAdminRequest"("teamUid", "memberUid") WHERE "status" = 'OPEN';

-- AddForeignKey
ALTER TABLE "TeamAdminRequest" ADD CONSTRAINT "TeamAdminRequest_teamUid_fkey" FOREIGN KEY ("teamUid") REFERENCES "Team"("uid") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamAdminRequest" ADD CONSTRAINT "TeamAdminRequest_memberUid_fkey" FOREIGN KEY ("memberUid") REFERENCES "Member"("uid") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamAdminRequest" ADD CONSTRAINT "TeamAdminRequest_decidedByUid_fkey" FOREIGN KEY ("decidedByUid") REFERENCES "Member"("uid") ON DELETE SET NULL ON UPDATE CASCADE;

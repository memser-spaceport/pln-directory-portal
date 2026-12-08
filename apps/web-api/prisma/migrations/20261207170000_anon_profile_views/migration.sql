-- LAB-3554: daily profile views by signed-out visitors (hashed cookie id). Additive only: two new tables.
CREATE TABLE "MemberProfileAnonViewDay" (
    "profileUid" TEXT NOT NULL,
    "visitorHash" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "views" INTEGER NOT NULL DEFAULT 1,
    "lastViewedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MemberProfileAnonViewDay_pkey" PRIMARY KEY ("profileUid","visitorHash","day")
);

CREATE INDEX "MemberProfileAnonViewDay_profileUid_day_idx" ON "MemberProfileAnonViewDay"("profileUid", "day");
CREATE INDEX "MemberProfileAnonViewDay_day_idx" ON "MemberProfileAnonViewDay"("day");

CREATE TABLE "TeamPageAnonViewDay" (
    "teamUid" TEXT NOT NULL,
    "visitorHash" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "views" INTEGER NOT NULL DEFAULT 1,
    "lastViewedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TeamPageAnonViewDay_pkey" PRIMARY KEY ("teamUid","visitorHash","day")
);

CREATE INDEX "TeamPageAnonViewDay_teamUid_day_idx" ON "TeamPageAnonViewDay"("teamUid", "day");
CREATE INDEX "TeamPageAnonViewDay_day_idx" ON "TeamPageAnonViewDay"("day");

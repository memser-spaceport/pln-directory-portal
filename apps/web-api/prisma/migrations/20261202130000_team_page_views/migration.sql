-- LAB-3507: daily team page views per member. Additive only: a new table, no change to existing rows.
CREATE TABLE "TeamPageViewDay" (
    "teamUid" TEXT NOT NULL,
    "memberUid" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "views" INTEGER NOT NULL DEFAULT 1,
    "lastViewedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TeamPageViewDay_pkey" PRIMARY KEY ("teamUid","memberUid","day")
);

CREATE INDEX "TeamPageViewDay_teamUid_day_idx" ON "TeamPageViewDay"("teamUid", "day");
CREATE INDEX "TeamPageViewDay_memberUid_idx" ON "TeamPageViewDay"("memberUid");

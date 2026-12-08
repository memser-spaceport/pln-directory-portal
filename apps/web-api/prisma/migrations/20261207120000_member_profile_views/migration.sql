-- LAB-3546: daily member profile views per viewer. Additive only: a new table, no change to existing rows.
CREATE TABLE "MemberProfileViewDay" (
    "profileUid" TEXT NOT NULL,
    "viewerUid" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "views" INTEGER NOT NULL DEFAULT 1,
    "lastViewedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MemberProfileViewDay_pkey" PRIMARY KEY ("profileUid","viewerUid","day")
);

CREATE INDEX "MemberProfileViewDay_profileUid_day_idx" ON "MemberProfileViewDay"("profileUid", "day");
CREATE INDEX "MemberProfileViewDay_viewerUid_idx" ON "MemberProfileViewDay"("viewerUid");

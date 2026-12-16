-- Per-app admin: manage access, audience, and deploys for one app.
-- Delete and teardown stay with the owner and directory admins.
CREATE TABLE "AiAppAdmin" (
    "appUid" TEXT NOT NULL,
    "memberUid" TEXT NOT NULL,
    "addedByUid" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiAppAdmin_pkey" PRIMARY KEY ("appUid","memberUid")
);

CREATE INDEX "AiAppAdmin_memberUid_idx" ON "AiAppAdmin"("memberUid");

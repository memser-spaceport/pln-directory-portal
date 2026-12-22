-- Additional owners of an AI App (LAB-2325). The primary owner stays on AiApp.memberUid.
CREATE TABLE "AiAppOwner" (
    "appUid" TEXT NOT NULL,
    "memberUid" TEXT NOT NULL,
    "addedByUid" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiAppOwner_pkey" PRIMARY KEY ("appUid","memberUid")
);

CREATE INDEX "AiAppOwner_memberUid_idx" ON "AiAppOwner"("memberUid");

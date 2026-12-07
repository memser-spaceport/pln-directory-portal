-- Last run that read the team's board successfully (LAB-3414). Drives the stale-feed flag.
ALTER TABLE "TeamJobEnrichment" ADD COLUMN "lastSuccessfulRefreshAt" TIMESTAMP(3);

-- Best available start value: the last run, where that run's read worked.
UPDATE "TeamJobEnrichment"
SET "lastSuccessfulRefreshAt" = "lastEnrichmentDate"
WHERE "careersPageUrl" IS NOT NULL
  AND "careersPageUrl" <> ''
  AND ("dataDiscrepancyFlag" IS NULL OR "dataDiscrepancyFlag" <> 'DEAD_URL');

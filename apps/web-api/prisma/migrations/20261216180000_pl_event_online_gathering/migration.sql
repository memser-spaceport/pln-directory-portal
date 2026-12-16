-- One shared gathering for an online event and for an event with no city, so attendance has a place to go.
-- Reuses a gathering already named Online. Idempotent.

INSERT INTO "PLEventLocation" ("uid", "location", "resources", "isDeleted", "isAggregated", "createdAt", "updatedAt")
SELECT 'loc-online', 'Online', ARRAY[]::jsonb[], false, false, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
WHERE NOT EXISTS (
  SELECT 1 FROM "PLEventLocation"
  WHERE lower("location") = 'online' AND "isDeleted" = false
);

UPDATE "PLEvent" AS event
SET "locationUid" = gathering.uid,
    "locationStatus" = 'AUTO_MAPPED'
FROM (
  SELECT uid FROM "PLEventLocation"
  WHERE lower("location") = 'online' AND "isDeleted" = false
  ORDER BY "createdAt" ASC
  LIMIT 1
) AS gathering
WHERE event."locationUid" IS NULL;

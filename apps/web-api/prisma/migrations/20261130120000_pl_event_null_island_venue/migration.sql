-- LAB-3446: the old events service sent latitude 0, longitude 0 for an event with no address, and the sync stored it
-- as a position (open sea). 0,0 is never a real venue, so it becomes no position. Idempotent; updatedAt is left alone.
UPDATE "PLEvent" SET "latitude" = NULL, "longitude" = NULL WHERE "latitude" = 0 AND "longitude" = 0;

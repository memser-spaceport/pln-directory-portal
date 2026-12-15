-- LAB-3642. Run once, after the fix is released. Marks the scores made without a web search for rescoring.
-- Scores, closure candidates and team statuses are not changed. Rolls back on any other row count.
BEGIN;

DO $$
DECLARE
  expected CONSTANT integer := 98;
  changed integer;
BEGIN
  UPDATE "TeamActivityScorecard"
  SET "aiScoredAt" = NULL, "updatedAt" = timezone('utc', now())
  WHERE "aiScoredAt" < TIMESTAMP '2026-12-15 12:00:00';
  GET DIAGNOSTICS changed = ROW_COUNT;
  IF changed <> expected THEN
    RAISE EXCEPTION 'Expected % rows, got %. Rolled back.', expected, changed;
  END IF;
  RAISE NOTICE 'Marked % scores for rescoring.', changed;
END $$;

COMMIT;

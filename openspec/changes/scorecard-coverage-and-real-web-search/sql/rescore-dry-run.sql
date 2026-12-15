-- LAB-3642. Read-only: the scores made without a web search, which rescore-apply.sql marks for rescoring.
-- Expected: total 98, on prod on 2026-12-15. If it differs, update the cutoff and expected count in rescore-apply.sql.
SELECT count(*) AS total,
       count(*) FILTER (WHERE score >= 50) AS at_or_above_review,
       min("aiScoredAt") AS first_scored,
       max("aiScoredAt") AS last_scored
FROM "TeamActivityScorecard"
WHERE "aiScoredAt" < TIMESTAMP '2026-12-15 12:00:00';

-- Scores after the cutoff. Before the fix is released this must be 0.
SELECT count(*) AS after_cutoff
FROM "TeamActivityScorecard"
WHERE "aiScoredAt" >= TIMESTAMP '2026-12-15 12:00:00';

-- LAB-3737: capped Telegram retries for intro requests. Additive only, no backfill.
ALTER TABLE "IntroRequest" ADD COLUMN "telegramAttempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "telegramRetryAt" TIMESTAMP(3),
ADD COLUMN "telegramFailedAt" TIMESTAMP(3);

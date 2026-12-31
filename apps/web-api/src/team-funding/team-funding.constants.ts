/** A closed round is recent when it was announced in this many months. */
export const RECENT_FUNDING_MONTHS = 3;

/** 03:00 UTC on the 1st and 15th of each month. */
export const TEAM_FUNDING_ENRICHMENT_DEFAULT_CRON = '0 3 1,15 * *';

export const TEAM_FUNDING_RERUN_AFTER_DAYS = 14;

/** Extract uses this model. It does not follow `AI_PROVIDER` or `CLAUDE_MODEL`. */
export const TEAM_FUNDING_MODEL = 'claude-sonnet-5-6';

export const TEAM_FUNDING_MODEL_OPTIONS = {
  providerOverride: 'anthropic' as const,
  modelOverride: TEAM_FUNDING_MODEL,
  useSearchGrounding: false,
};

export const TEAM_FUNDING_FETCH_TIMEOUT_MS = 8000;

export const TEAM_FUNDING_PAGE_TEXT_LIMIT = 12000;

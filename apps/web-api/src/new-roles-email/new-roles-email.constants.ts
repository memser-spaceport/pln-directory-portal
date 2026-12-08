/**
 * J3 "New roles for you" (LAB-3505): the Job Aspirant activation email. Send delay and cohort size wait on LAB-3489,
 * so they are code constants here, not env vars.
 */

/** A Job Aspirant gets J3 only when not seen for this many days (the copy says "Last month"). */
export const J3_INACTIVE_DAYS = 30;

/** Saved roles, marked interest and applications of the last this many days are the J3 signals. */
export const J3_SIGNAL_DAYS = 90;

/** Role cards in the email: the best-ranked matching roles (title score, then newest). */
export const J3_MAX_CARDS = 3;

/** A card gets the "New" badge when its role was published at most this many days ago. */
export const J3_NEW_BADGE_DAYS = 7;

/** Role categories named in "Last month you looked at {topics} roles." */
export const J3_MAX_TOPICS = 2;

/** Every J3 link carries this, on top of the shared activation parameters. */
export const J3_UTM_CAMPAIGN = 'utm_campaign=j3';

/** The weekly J3 cron runs only while this is `true` in any letter case. */
export function isJ3Enabled(): boolean {
  return process.env.ACTIVATION_J3_ENABLED?.toLowerCase() === 'true';
}

/** Default: Tuesday 09:00 UTC, the day after F1. */
export const J3_DEFAULT_CRON = '0 9 * * 2';

/** Members read per query in a cron run. */
export const J3_MEMBER_BATCH = 200;

/**
 * Job nouns that say what kind of job it is, not what it is about: within one category ("Engineering") almost every
 * title has one, so "Engineer" against "Engineer" is no evidence that two roles are alike. A J3 signal title scores
 * with these words only when it has no other word (a member who saved just "Engineer" still gets engineer roles).
 * Stems, lower case as `tokenizeJobMatchText` returns words: a word is generic when it starts with one ("engineer"
 * covers "engineers" and "engineering", "manage" covers "manager" and "management"). Seniority words never get here:
 * the For You stoplist drops them first.
 */
export const J3_GENERIC_TITLE_STEMS: readonly string[] = [
  'engineer',
  'develop',
  'manage',
  'specialist',
  'associate',
  'analyst',
  'director',
  'coordinator',
  'consultant',
  'officer',
  'representative',
];

/**
 * Location entries that mean "no fixed place" (LAB-3535). A `JobOpening.location` entry is remote when, normalized
 * (trimmed, lower case, spaces collapsed), it contains one of these as a whole word or phrase ("Remote", "Remote - EU",
 * "Anywhere", "Work from home"). A remote entry never builds the member's location, and a role with one always passes
 * the location filter.
 */
export const J3_REMOTE_LOCATION_WORDS: readonly string[] = ['remote', 'anywhere', 'worldwide', 'work from home', 'wfh'];

/** The location filter applies only when at least this many distinct signal roles with a place share one. */
export const J3_MIN_LOCATED_SIGNAL_ROLES = 2;

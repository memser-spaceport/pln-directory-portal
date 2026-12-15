/**
 * The "update your team" email (LAB-3606, parent LAB-3561): one activation email to team leads with who viewed the team
 * (F1) and the things the lead can do now (the F2, F3 and F4 rules and the focus areas).
 */

/** Every link of the email carries this, on top of the shared activation parameters. */
export const TEAM_UPDATE_UTM_CAMPAIGN = 'utm_campaign=team_update';

/** The weekly cron runs only while this is `true` in any letter case. */
export function isTeamUpdateEnabled(): boolean {
  return process.env.ACTIVATION_TEAM_UPDATE_ENABLED?.toLowerCase() === 'true';
}

/** Default: Monday 09:00 US Eastern, F1's slot (this email replaces F1). The clock stays 09:00 through daylight saving. */
export const TEAM_UPDATE_DEFAULT_CRON = '0 9 * * 1';
export const TEAM_UPDATE_CRON_TIME_ZONE = 'America/New_York';

/**
 * A team's leads get the email only when this many different signed-in members viewed the team in F1's window
 * (`TEAM_VIEWERS_WINDOW_DAYS`, F1's `viewerRows`). Visitors who were not signed in never count toward it; the email still
 * shows them in its count and role mix. Not F1's minimum (`meetsF1Minimum`): 3 signed-in viewers are enough here.
 */
export const TEAM_UPDATE_MIN_SIGNED_IN_VIEWERS = 2;

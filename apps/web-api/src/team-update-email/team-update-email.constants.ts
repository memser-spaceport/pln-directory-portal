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

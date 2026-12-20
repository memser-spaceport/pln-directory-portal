/**
 * The "update your team" email (LAB-3606, parent LAB-3561): one activation email to team leads with who viewed the team
 * (F1) and the rows (LAB-3640): focus areas and the F2 deal rule when they apply, events and post news always.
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

/**
 * The events card when the reader's profile place has no upcoming event, or the reader has no place (LAB-3670): Vova
 * decided on 2026-12-17 on `'static'`, the card's static line. `'soonest-anywhere'` would give the line of the soonest
 * event in any city (LAB-3661's rule); it stays so a change is one line.
 */
export type TeamUpdateEventCityMiss = 'static' | 'soonest-anywhere';
export const TEAM_UPDATE_EVENT_CITY_MISS: TeamUpdateEventCityMiss = 'static';

/**
 * Only events that start within this many days of the run decide the events card's case and can fill its line
 * (LAB-3670): none in the lead's city gives `TEAM_UPDATE_EVENT_CITY_MISS`, one gives its line, two or more the count
 * line. The count is every upcoming event in the city, so it equals the page it links. `null`: no window, which Vova
 * decided on 2026-12-17 (no time limit); the option stays so a change is one line.
 */
export const TEAM_UPDATE_EVENT_WINDOW_DAYS: number | null = null;

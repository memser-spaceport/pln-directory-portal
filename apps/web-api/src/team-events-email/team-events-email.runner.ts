import { Injectable } from '@nestjs/common';
import type { TeamEventsRunTeamStatus } from 'libs/contracts/src/schema/team-events-email';
import { isTeamHiddenFromPublic } from '../teams/team-public-visibility';
import { matchEvents, type F3Match, type F3Team } from './team-events-email.logic';
import { TeamEventsEmailService } from './team-events-email.service';

/** A live team with its matching events, best first, and the first check it fails; null when the rule applies to it. */
export type TeamEventsTeam = { team: F3Team; matches: F3Match[]; failed: TeamEventsRunTeamStatus | null };

/**
 * The "Add events you're going to" rule F3 (LAB-3599): a public team that lists no upcoming event while a network event
 * starts within `F3_EVENT_WINDOW_DAYS` in its city or one of its focus areas. It only reads: F3 is not an email of its
 * own (LAB-3605), and the caller picks the leads.
 */
@Injectable()
export class TeamEventsEmailRunner {
  constructor(private readonly teamEvents: TeamEventsEmailService) {}

  /** The given teams, or every team, by uid. A team that is `INACTIVE` or does not exist is not in the map. */
  async eligibility(teamUids: string[] | null, now = new Date()): Promise<Map<string, TeamEventsTeam>> {
    const events = await this.teamEvents.upcomingEvents(now);
    const checked = new Map<string, TeamEventsTeam>();
    for (const team of await this.teamEvents.teams(teamUids)) {
      const matches = matchEvents(team, events);
      let failed: TeamEventsRunTeamStatus | null = null;
      if (!matches.length) failed = 'no-matching-events';
      // F1's lead rule does not look at the team's access level.
      else if (isTeamHiddenFromPublic(team.accessLevel)) failed = 'team-not-public';
      checked.set(team.uid, { team, matches, failed });
    }
    const open = [...checked.values()].filter(({ failed }) => failed === null).map(({ team }) => team.uid);
    for (const uid of await this.teamEvents.teamsListingEvents(open, now)) {
      const entry = checked.get(uid);
      if (entry) entry.failed = 'lists-events';
    }
    return checked;
  }
}

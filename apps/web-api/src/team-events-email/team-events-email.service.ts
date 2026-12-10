import { Injectable } from '@nestjs/common';
import { DAY_MS } from '../activation-emails/activation-emails.constants';
import { VISIBLE_PL_EVENT_WHERE } from '../pl-events/pl-event-visibility';
import { currentTeamMemberRoleWhere, teamUpcomingGuestWhere } from '../pl-events/profile-events';
import { PrismaService } from '../shared/prisma.service';
import { LIVE_TEAM_WHERE } from '../team-viewers/team-lead-where';
import { UID_CHUNK } from '../team-viewers/team-viewers.constants';
import { F3_EVENT_WINDOW_DAYS } from './team-events-email.constants';
import type { F3Event, F3Team } from './team-events-email.logic';

/** The reads of F3 (LAB-3599): the events about to start, the teams, and which teams already list an event. */
@Injectable()
export class TeamEventsEmailService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Visible events that start within `F3_EVENT_WINDOW_DAYS`, soonest first. An event with no gathering is left out: a
   * guest row needs one, so nobody can mark it as going, and that is what the email asks for.
   */
  async upcomingEvents(now: Date): Promise<F3Event[]> {
    return this.prisma.pLEvent.findMany({
      where: {
        ...VISIBLE_PL_EVENT_WHERE,
        startDate: { gt: now, lte: new Date(now.getTime() + F3_EVENT_WINDOW_DAYS * DAY_MS) },
        locationUid: { not: null },
      },
      orderBy: { startDate: 'asc' },
      select: {
        uid: true,
        name: true,
        startDate: true,
        endDate: true,
        timezone: true,
        format: true,
        tags: true,
        venueAddress: true,
        location: { select: { location: true, country: true, timezone: true } },
        pLEventLocationAssociation: { select: { city: true, country: true } },
      },
    });
  }

  /** The teams that are not `INACTIVE`, as for F1; only `uids` when given. */
  async teams(uids: string[] | null): Promise<F3Team[]> {
    return this.prisma.team.findMany({
      where: { ...LIVE_TEAM_WHERE, ...(uids ? { uid: { in: uids } } : {}) },
      select: {
        uid: true,
        name: true,
        accessLevel: true,
        location: true,
        locations: true,
        teamFocusAreas: {
          select: { focusArea: { select: { title: true } }, ancestorArea: { select: { title: true } } },
        },
      },
    });
  }

  /**
   * The teams among `teamUids` that list an upcoming event: the Events section of the profile has one (the rule of
   * `GET v1/teams/:uid/events`), or the team itself is associated with one, so a host is not asked whether it is going.
   */
  async teamsListingEvents(teamUids: string[], now: Date): Promise<Set<string>> {
    const listing = new Set<string>();
    for (const chunk of chunks(teamUids)) {
      const roles = await this.prisma.teamMemberRole.findMany({
        where: currentTeamMemberRoleWhere({ in: chunk }, now),
        select: { teamUid: true, memberUid: true },
      });
      const going = new Set<string>();
      for (const memberUids of chunks([...new Set(roles.map((role) => role.memberUid))])) {
        const guests = await this.prisma.pLEventGuest.findMany({
          where: teamUpcomingGuestWhere(memberUids, now),
          distinct: ['memberUid'],
          select: { memberUid: true },
        });
        for (const guest of guests) going.add(guest.memberUid);
      }
      for (const role of roles) if (going.has(role.memberUid)) listing.add(role.teamUid);

      const associations = await this.prisma.pLEventAssociation.findMany({
        where: { teamUid: { in: chunk }, event: { ...VISIBLE_PL_EVENT_WHERE, endDate: { gt: now } } },
        select: { teamUid: true },
      });
      for (const { teamUid } of associations) if (teamUid) listing.add(teamUid);
    }
    return listing;
  }
}

function chunks<T>(items: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += UID_CHUNK) out.push(items.slice(i, i + UID_CHUNK));
  return out;
}

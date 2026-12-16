import { Injectable } from '@nestjs/common';
import { TeamStatus } from '@prisma/client';
import type { ResponsePLEventContributors } from 'libs/contracts/src/schema/pl-event-contributors';
import { directoryVisibleMemberWhere } from '../members/member-visibility';
import { PrismaService } from '../shared/prisma.service';
import { PUBLICLY_VISIBLE_TEAM_WHERE } from '../teams/team-public-visibility';
import {
  buildContributors,
  CONTRIBUTOR_EVENT_SELECT,
  CONTRIBUTOR_GUEST_SELECT,
  ContributorEventRow,
  ContributorGuestRow,
  ContributorMemberRow,
  contributorGuestWhere,
  ContributorTeamRow,
  contributorWindowStart,
  EVENTS_PLACEHOLDER_TEAM_UID,
} from './pl-event-contributors';
import { VISIBLE_PL_EVENT_WHERE } from './pl-event-visibility';

/**
 * `GET /v1/irl/contributors` (LAB-3645): four queries, whatever the number of contributors. The events of the window
 * first, then the guest rows with a mark on them (or on their gatherings), then the members and the teams the page
 * may show.
 */
@Injectable()
export class PLEventContributorsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(now: Date = new Date()): Promise<ResponsePLEventContributors> {
    const events = (await this.prisma.pLEvent.findMany({
      where: { ...VISIBLE_PL_EVENT_WHERE, startDate: { gte: contributorWindowStart(now) } },
      select: CONTRIBUTOR_EVENT_SELECT,
    })) as ContributorEventRow[];
    const eventUids = events.map((event) => event.uid);
    const gatheringUids = [...new Set(events.map((event) => event.locationUid).filter((uid): uid is string => !!uid))];

    const guests = (await this.prisma.pLEventGuest.findMany({
      where: contributorGuestWhere(eventUids, gatheringUids),
      select: CONTRIBUTOR_GUEST_SELECT,
    })) as ContributorGuestRow[];
    const memberUids = [...new Set(guests.map((guest) => guest.memberUid))];
    const teamUids = [...new Set(guests.map((guest) => guest.teamUid).filter((uid): uid is string => !!uid))];

    // Every card links to /members/<uid>: members whose public profile is reachable, and not deleted. A hidden
    // member's rows still count for their team.
    const members = (await this.prisma.member.findMany({
      where: { uid: { in: memberUids }, deletedAt: null, AND: [directoryVisibleMemberWhere()] },
      select: {
        uid: true,
        name: true,
        image: { select: { url: true } },
        location: { select: { city: true } },
        teamMemberRoles: {
          select: {
            id: true,
            role: true,
            mainTeam: true,
            team: { select: { uid: true, name: true, accessLevel: true, status: true } },
          },
        },
      },
    })) as ContributorMemberRow[];

    // Teams whose profile a signed-out visitor can open (the crawl index rule): not deleted and not L0. Never the
    // events placeholder team; the person on its rows still counts.
    const teams = (await this.prisma.team.findMany({
      where: {
        uid: { in: teamUids.filter((uid) => uid !== EVENTS_PLACEHOLDER_TEAM_UID) },
        status: { not: TeamStatus.INACTIVE },
        AND: [PUBLICLY_VISIBLE_TEAM_WHERE],
      },
      select: { uid: true, name: true, logo: { select: { url: true } }, location: true },
    })) as ContributorTeamRow[];

    return buildContributors({ events, guests, members, teams }, now);
  }
}

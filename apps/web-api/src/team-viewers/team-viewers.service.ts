import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type {
  TeamProfileMissingField,
  TeamViewer,
  TeamViewerRole,
  TeamViewerRoleCount,
  TeamViewersResponse,
} from 'libs/contracts/src/schema/team-viewers';
import { directoryAdminMemberWhere } from '../members/member-directory-admin-where';
import { investorMemberWhere } from '../members/member-investor-where';
import { directoryVisibleMemberWhere } from '../members/member-visibility';
import { currentTeamMemberRoleWhere, teamUpcomingGuestWhere } from '../pl-events/profile-events';
import { PrismaService } from '../shared/prisma.service';
import { TEAM_VIEWERS_WINDOW_DAYS, UID_CHUNK } from './team-viewers.constants';
import { primaryRole, roleMixLabel, roleMixOf, viewerRole, windowStartDay } from './team-viewers.logic';

/** One viewer of one team in the window. */
export type TeamViewerRow = { teamUid: string; memberUid: string; views: number; lastViewedAt: Date };

export type TeamViewersTeam = { uid: string; name: string; logoUrl: string | null };

/** The visitors who were not signed in (LAB-3554) of one team in the window: distinct visitor ids. */
export type TeamOutsideRow = { teamUid: string; count: number; lastViewedAt: Date };

/** Everything F1 and the viewers page show about a team. */
export type TeamViewersSummary = Omit<TeamViewersResponse, 'windowDays'> & { investorCount: number };

/**
 * The viewers who count, after the SQL exclusions: members the directory shows (`directoryVisibleMemberWhere`) who are
 * not directory admins (`directoryAdminMemberWhere`, LAB-3534 R3). Both need permission subqueries, so they run
 * through Prisma.
 */
export function countedViewerWhere(): Prisma.MemberWhereInput {
  return { AND: [directoryVisibleMemberWhere(), { NOT: directoryAdminMemberWhere() }] };
}

/**
 * Who viewed a team (LAB-3504, design D1–D4). Reads `TeamPageViewDay` and, for visitors who were not signed in,
 * `TeamPageAnonViewDay` (LAB-3554, aggregated by `outsideRows`, LAB-3556). For the signed-in viewers it applies the
 * exclusions the write leaves to the reader: the team's own members (any role row on the team, leads included),
 * directory admins, deleted, `Rejected` and directory-hidden members. A PL Infra member counts. The viewers page and
 * the F1 email (count, role mix, investor count) all read through here, so they always show the same set.
 */
@Injectable()
export class TeamViewersService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * The viewers of the given teams (all teams when `teamUids` is null) in the window, one row per team and member.
   *
   * Raw SQL (rule 21): `TeamPageViewDay` has no Prisma relations, and Prisma cannot group it with the anti-join on
   * `TeamMemberRole`. Per team it reads the `(teamUid, day)` index; for all teams it scans
   * the table once (one row per team, member and day). The directory-visibility and directory-admin rules need
   * permission subqueries, so they are applied after, through Prisma (`countedViewerWhere`).
   */
  async viewerRows(teamUids: string[] | null, now = new Date()): Promise<TeamViewerRow[]> {
    if (teamUids && !teamUids.length) return [];
    const teamFilter = teamUids ? Prisma.sql`AND v."teamUid" IN (${Prisma.join(teamUids)})` : Prisma.empty;
    const rows = await this.prisma.$queryRaw<TeamViewerRow[]>`
      SELECT v."teamUid", v."memberUid", SUM(v."views")::int AS "views", MAX(v."lastViewedAt") AS "lastViewedAt"
      FROM "TeamPageViewDay" v
      JOIN "Team" t ON t."uid" = v."teamUid" AND t."status" <> 'INACTIVE'
      JOIN "Member" m ON m."uid" = v."memberUid" AND m."deletedAt" IS NULL AND m."accessLevel" IS DISTINCT FROM 'Rejected'
      WHERE v."day" >= ${windowStartDay(now)}::date
        ${teamFilter}
        AND NOT EXISTS (
          SELECT 1 FROM "TeamMemberRole" r WHERE r."teamUid" = v."teamUid" AND r."memberUid" = v."memberUid"
        )
      GROUP BY v."teamUid", v."memberUid"
    `;
    const counted = await this.membersMatching([...new Set(rows.map((row) => row.memberUid))], countedViewerWhere());
    return rows.filter((row) => counted.has(row.memberUid));
  }

  /**
   * The signed-out visitors of the given teams (all teams when `teamUids` is null) in the window, one row per team that
   * has any (LAB-3556): distinct `visitorHash` values in `TeamPageAnonViewDay`, on teams that are not `INACTIVE`.
   * A visitor is never a signed-in member at the time of the view, so the member exclusions of `viewerRows` do not
   * apply. Raw SQL for the same reason as `viewerRows` (no Prisma relations on the table).
   */
  async outsideRows(teamUids: string[] | null, now = new Date()): Promise<TeamOutsideRow[]> {
    if (teamUids && !teamUids.length) return [];
    const teamFilter = teamUids ? Prisma.sql`AND v."teamUid" IN (${Prisma.join(teamUids)})` : Prisma.empty;
    return this.prisma.$queryRaw<TeamOutsideRow[]>`
      SELECT v."teamUid", COUNT(DISTINCT v."visitorHash")::int AS "count", MAX(v."lastViewedAt") AS "lastViewedAt"
      FROM "TeamPageAnonViewDay" v
      JOIN "Team" t ON t."uid" = v."teamUid" AND t."status" <> 'INACTIVE'
      WHERE v."day" >= ${windowStartDay(now)}::date
        ${teamFilter}
      GROUP BY v."teamUid"
    `;
  }

  /**
   * True when the member has a current role on the team (LAB-3534 R4): any `TeamMemberRole` row, lead or not, that is
   * current by `currentTeamMemberRoleWhere` (no end date, or one in the future).
   */
  async isCurrentTeamMember(teamUid: string, memberUid: string, now = new Date()): Promise<boolean> {
    const role = await this.prisma.teamMemberRole.findFirst({
      where: { ...currentTeamMemberRoleWhere(teamUid, now), memberUid },
      select: { id: true },
    });
    return Boolean(role);
  }

  /** A live team (not INACTIVE), or null. */
  async liveTeam(teamUid: string): Promise<TeamViewersTeam | null> {
    const team = await this.prisma.team.findUnique({
      where: { uid: teamUid },
      select: { uid: true, name: true, status: true, logo: { select: { url: true } } },
    });
    if (!team || team.status === 'INACTIVE') return null;
    return { uid: team.uid, name: team.name, logoUrl: team.logo?.url ?? null };
  }

  /** The viewers page and F1 content for one team. */
  async summary(team: TeamViewersTeam, now = new Date()): Promise<TeamViewersSummary> {
    const rows = await this.viewerRows([team.uid], now);
    const outside = (await this.outsideRows([team.uid], now))[0];
    const outsideCount = outside?.count ?? 0;
    const memberUids = rows.map((row) => row.memberUid);
    const [members, investors, missing] = await Promise.all([
      this.viewerMembers(memberUids),
      this.membersMatching(memberUids, investorMemberWhere()),
      this.missingFields(team.uid, now),
    ]);
    const viewers: TeamViewer[] = [];
    const roles: TeamViewerRole[] = [];
    for (const row of rows) {
      const member = members.get(row.memberUid);
      if (!member) continue;
      const isInvestor = investors.has(row.memberUid);
      const main = primaryRole(member.teamMemberRoles);
      roles.push(viewerRole({ isInvestor, roles: member.teamMemberRoles }));
      viewers.push({
        memberUid: member.uid,
        name: member.name,
        imageUrl: member.image?.url ?? null,
        roleTitle: main?.role?.trim() || null,
        teamName: main?.team?.name ?? null,
        isInvestor,
        views: row.views,
        lastViewedAt: row.lastViewedAt.toISOString(),
      });
    }
    viewers.sort((a, b) => b.lastViewedAt.localeCompare(a.lastViewedAt) || a.memberUid.localeCompare(b.memberUid));
    const roleMix: TeamViewerRoleCount[] = roleMixOf(roles);
    // F1 keeps "1 other" for signed-in viewers with no known role; only signed-out visitors are "outside the network".
    const labelParts = [roleMixLabel(roleMix)];
    if (outsideCount > 0) labelParts.push(`${outsideCount} outside the network`);
    return {
      team,
      total: viewers.length + outsideCount,
      outsideNetwork: { count: outsideCount, lastViewedAt: outside ? outside.lastViewedAt.toISOString() : null },
      roleMix,
      roleMixLabel: labelParts.filter(Boolean).join(' · '),
      viewers,
      missing,
      investorCount: viewers.filter((viewer) => viewer.isInvestor).length,
    };
  }

  /** `GET v1/teams/:uid/viewers` body. */
  toResponse(summary: TeamViewersSummary): TeamViewersResponse {
    return {
      team: summary.team,
      windowDays: TEAM_VIEWERS_WINDOW_DAYS,
      total: summary.total,
      outsideNetwork: summary.outsideNetwork,
      roleMix: summary.roleMix,
      roleMixLabel: summary.roleMixLabel,
      viewers: summary.viewers,
      missing: summary.missing,
    };
  }

  /**
   * The empty fields of the team profile, in display order (design D4): no focus area; no upcoming event by the
   * team profile's own rule; no active deal and no deal submission waiting for review.
   */
  async missingFields(teamUid: string, now = new Date()): Promise<TeamProfileMissingField[]> {
    const [focusAreas, hasEvents, activeDeals, openSubmissions] = await Promise.all([
      this.prisma.teamFocusArea.count({ where: { teamUid } }),
      this.hasUpcomingEvents(teamUid, now),
      this.prisma.deal.count({ where: { vendorTeamUid: teamUid, status: 'ACTIVE' } }),
      this.prisma.dealSubmission.count({
        where: { status: 'OPEN', OR: [{ vendorTeamUid: teamUid }, { authorTeamUid: teamUid }] },
      }),
    ]);
    const missing: TeamProfileMissingField[] = [];
    if (!focusAreas) missing.push('focusAreas');
    if (!hasEvents) missing.push('events');
    if (!activeDeals && !openSubmissions) missing.push('deals');
    return missing;
  }

  /** The rule of `GET v1/teams/:uid/events` upcoming: a current member going to a visible event that has not ended. */
  private async hasUpcomingEvents(teamUid: string, now: Date): Promise<boolean> {
    const members = await this.prisma.teamMemberRole.findMany({
      where: currentTeamMemberRoleWhere(teamUid, now),
      select: { memberUid: true },
    });
    if (!members.length) return false;
    const going = await this.prisma.pLEventGuest.count({
      where: teamUpcomingGuestWhere(
        members.map((member) => member.memberUid),
        now
      ),
    });
    return going > 0;
  }

  private async viewerMembers(memberUids: string[]) {
    const byUid = new Map<string, Awaited<ReturnType<TeamViewersService['loadMembers']>>[number]>();
    for (const chunk of chunks(memberUids)) {
      for (const member of await this.loadMembers(chunk)) byUid.set(member.uid, member);
    }
    return byUid;
  }

  private loadMembers(memberUids: string[]) {
    return this.prisma.member.findMany({
      where: { uid: { in: memberUids } },
      select: {
        uid: true,
        name: true,
        image: { select: { url: true } },
        teamMemberRoles: {
          select: { id: true, role: true, roleTags: true, mainTeam: true, team: { select: { name: true } } },
        },
      },
    });
  }

  /** The uids among `memberUids` that match `where`. */
  private async membersMatching(memberUids: string[], where: Prisma.MemberWhereInput): Promise<Set<string>> {
    const matching = new Set<string>();
    for (const chunk of chunks(memberUids)) {
      const rows = await this.prisma.member.findMany({
        where: { uid: { in: chunk }, AND: [where] },
        select: { uid: true },
      });
      for (const row of rows) matching.add(row.uid);
    }
    return matching;
  }
}

function chunks<T>(items: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += UID_CHUNK) out.push(items.slice(i, i + UID_CHUNK));
  return out;
}

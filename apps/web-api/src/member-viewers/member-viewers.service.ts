import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { MemberProfileMissingField, MemberViewersResponse } from 'libs/contracts/src/schema/member-viewers';
import type { TeamViewer, TeamViewerRole } from 'libs/contracts/src/schema/team-viewers';
import { investorMemberWhere } from '../members/member-investor-where';
import { PrismaService } from '../shared/prisma.service';
import { UID_CHUNK } from '../team-viewers/team-viewers.constants';
import { primaryRole, roleMixLabel, roleMixOf, viewerRole } from '../team-viewers/team-viewers.logic';
import { MEMBER_VIEWERS_WINDOW_DAYS } from './member-viewers.constants';
import { memberMissingFields, memberWindowStartDay } from './member-viewers.logic';

/** One viewer of one member profile in the window. */
export type MemberViewerRow = { profileUid: string; memberUid: string; views: number; lastViewedAt: Date };

export type MemberViewersMember = { uid: string; name: string };

/** Everything M1 and the viewers page show about a member profile. */
export type MemberViewersSummary = Omit<MemberViewersResponse, 'windowDays'> & { investorCount: number };

/** The visitors who were not signed in (LAB-3554) for one profile in the window: distinct visitor ids. */
export type MemberOutsideRow = { profileUid: string; count: number; lastViewedAt: Date };

/**
 * Who viewed a member profile (LAB-3547). Reads `MemberProfileViewDay` (LAB-3546) and, for visitors who were not
 * signed in, `MemberProfileAnonViewDay` (LAB-3554, aggregated by `outsideRows`) for the last
 * `MEMBER_VIEWERS_WINDOW_DAYS` UTC days. A viewer counts once per profile. Not counted: the member's own views (the
 * write already drops them), and viewers who are deleted or rejected (`Member.accessLevel = 'Rejected'` or approval
 * `REJECTED`). R7 "no other exclusions": unlike F1, directory admins, directory-hidden members and PL Infra members
 * count. The viewers page and the M1 email (count, role mix, investor count) both read through here.
 */
@Injectable()
export class MemberViewersService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * The viewers of the given profiles (all profiles when `profileUids` is null) in the window, one row per profile and
   * viewer, on live (not deleted) profiles only.
   *
   * Raw SQL (rule 21): `MemberProfileViewDay` has no Prisma relations, and Prisma cannot group it with the viewer
   * joins. Per profile it reads the `(profileUid, day)` index; for all profiles it scans the window once.
   */
  async viewerRows(profileUids: string[] | null, now = new Date()): Promise<MemberViewerRow[]> {
    if (profileUids && !profileUids.length) return [];
    const profileFilter = profileUids ? Prisma.sql`AND v."profileUid" IN (${Prisma.join(profileUids)})` : Prisma.empty;
    return this.prisma.$queryRaw<MemberViewerRow[]>`
      SELECT v."profileUid", v."viewerUid" AS "memberUid", SUM(v."views")::int AS "views",
        MAX(v."lastViewedAt") AS "lastViewedAt"
      FROM "MemberProfileViewDay" v
      JOIN "Member" p ON p."uid" = v."profileUid" AND p."deletedAt" IS NULL
      JOIN "Member" m ON m."uid" = v."viewerUid" AND m."deletedAt" IS NULL AND m."accessLevel" IS DISTINCT FROM 'Rejected'
      WHERE v."day" >= ${memberWindowStartDay(now)}::date
        ${profileFilter}
        AND v."viewerUid" <> v."profileUid"
        AND NOT EXISTS (
          SELECT 1 FROM "MemberApproval" a WHERE a."memberUid" = v."viewerUid" AND a."state" = 'REJECTED'
        )
      GROUP BY v."profileUid", v."viewerUid"
    `;
  }

  /**
   * The signed-out visitors of the given profiles (all profiles when `profileUids` is null) in the window, one row
   * per profile that has any (LAB-3555): distinct `visitorHash` values in `MemberProfileAnonViewDay`, on live
   * profiles only.
   */
  async outsideRows(profileUids: string[] | null, now = new Date()): Promise<MemberOutsideRow[]> {
    if (profileUids && !profileUids.length) return [];
    const profileFilter = profileUids ? Prisma.sql`AND v."profileUid" IN (${Prisma.join(profileUids)})` : Prisma.empty;
    return this.prisma.$queryRaw<MemberOutsideRow[]>`
      SELECT v."profileUid", COUNT(DISTINCT v."visitorHash")::int AS "count", MAX(v."lastViewedAt") AS "lastViewedAt"
      FROM "MemberProfileAnonViewDay" v
      JOIN "Member" p ON p."uid" = v."profileUid" AND p."deletedAt" IS NULL
      WHERE v."day" >= ${memberWindowStartDay(now)}::date
        ${profileFilter}
      GROUP BY v."profileUid"
    `;
  }

  /** A live (not deleted) member, or null. */
  async liveMember(uid: string): Promise<MemberViewersMember | null> {
    const member = await this.prisma.member.findUnique({
      where: { uid },
      select: { uid: true, name: true, deletedAt: true },
    });
    if (!member || member.deletedAt) return null;
    return { uid: member.uid, name: member.name };
  }

  /** The uid of the live session member, or null (no email, no member, or a deleted member). */
  async callerUid(userEmail: string | undefined): Promise<string | null> {
    if (!userEmail) return null;
    const member = await this.prisma.member.findUnique({
      where: { email: userEmail.toLowerCase().trim() },
      select: { uid: true, deletedAt: true },
    });
    return member && !member.deletedAt ? member.uid : null;
  }

  /** The viewers page and M1 content for one member. */
  async summary(member: MemberViewersMember, now = new Date()): Promise<MemberViewersSummary> {
    const rows = await this.viewerRows([member.uid], now);
    const outside = (await this.outsideRows([member.uid], now))[0];
    const outsideCount = outside?.count ?? 0;
    const memberUids = rows.map((row) => row.memberUid);
    const [viewerMembers, investors, missing] = await Promise.all([
      this.viewerMembers(memberUids),
      this.membersMatching(memberUids, investorMemberWhere()),
      this.missingFields(member.uid),
    ]);
    const viewers: TeamViewer[] = [];
    const roles: TeamViewerRole[] = [];
    for (const row of rows) {
      const viewer = viewerMembers.get(row.memberUid);
      if (!viewer) continue;
      const isInvestor = investors.has(row.memberUid);
      const main = primaryRole(viewer.teamMemberRoles);
      roles.push(viewerRole({ isInvestor, roles: viewer.teamMemberRoles }));
      viewers.push({
        memberUid: viewer.uid,
        name: viewer.name,
        imageUrl: viewer.image?.url ?? null,
        roleTitle: main?.role?.trim() || null,
        teamName: main?.team?.name ?? null,
        isInvestor,
        views: row.views,
        lastViewedAt: row.lastViewedAt.toISOString(),
      });
    }
    viewers.sort((a, b) => b.lastViewedAt.localeCompare(a.lastViewedAt) || a.memberUid.localeCompare(b.memberUid));
    const roleMix = roleMixOf(roles);
    const labelParts = [roleMixLabel(roleMix, { otherAsMember: true })];
    if (outsideCount > 0) labelParts.push(`${outsideCount} outside the network`);
    return {
      member,
      total: viewers.length + outsideCount,
      outsideNetwork: { count: outsideCount, lastViewedAt: outside ? outside.lastViewedAt.toISOString() : null },
      roleMix,
      roleMixLabel: labelParts.filter(Boolean).join(' · '),
      viewers,
      missing,
      investorCount: viewers.filter((viewer) => viewer.isInvestor).length,
    };
  }

  /** `GET v1/members/:uid/viewers` body. */
  toResponse(summary: MemberViewersSummary): MemberViewersResponse {
    return {
      member: summary.member,
      windowDays: MEMBER_VIEWERS_WINDOW_DAYS,
      total: summary.total,
      outsideNetwork: summary.outsideNetwork,
      roleMix: summary.roleMix,
      roleMixLabel: summary.roleMixLabel,
      viewers: summary.viewers,
      missing: summary.missing,
    };
  }

  /** The empty fields of the member profile, in display order: bio, skills, office hours. */
  async missingFields(memberUid: string): Promise<MemberProfileMissingField[]> {
    const member = await this.prisma.member.findUnique({
      where: { uid: memberUid },
      select: { bio: true, officeHours: true, _count: { select: { skills: true } } },
    });
    if (!member) return [];
    return memberMissingFields({ bio: member.bio, officeHours: member.officeHours, skillCount: member._count.skills });
  }

  private async viewerMembers(memberUids: string[]) {
    const byUid = new Map<string, Awaited<ReturnType<MemberViewersService['loadMembers']>>[number]>();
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
  async membersMatching(memberUids: string[], where: Prisma.MemberWhereInput): Promise<Set<string>> {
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

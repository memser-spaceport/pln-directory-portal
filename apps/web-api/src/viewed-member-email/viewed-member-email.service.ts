import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DAY_MS } from '../activation-emails/activation-emails.constants';
import { PrismaService } from '../shared/prisma.service';
import { PUBLICLY_HIDDEN_TEAM_ACCESS_LEVEL } from '../teams/team-public-visibility';
import {
  T2_MAX_VIEW_AGE_DAYS,
  T2_MIN_VIEW_AGE_DAYS,
  T2_OFFICE_HOURS_INTERACTION_TYPES,
} from './viewed-member-email.constants';

/** A viewer who opened a member, and that member's team, on the same UTC day in the T2 window. */
export type ViewedMemberRow = {
  /** The viewer. */
  memberUid: string;
  viewedMemberUid: string;
  teamUid: string;
  teamName: string;
  /** The viewed member's role on that team. */
  teamRole: string | null;
  /** The UTC day of the view, `YYYY-MM-DD`. */
  day: string;
  lastViewedAt: Date;
  /** The viewer opened the member again on a later day. */
  viewedAgain: boolean;
  /** The viewer asked for the member's Office Hours on the day of the view or later. */
  requestedOfficeHours: boolean;
  /** The viewer asked for an intro to the member on the day of the view or later. */
  requestedIntro: boolean;
  /** Both have a current role on one team, this one or another. */
  sameTeam: boolean;
  /** T2 about this member already went to the viewer. */
  alreadySent: boolean;
};

/** The first and last UTC day of the views T2 is about, `YYYY-MM-DD`. */
export function t2ViewDays(now: Date): { from: string; to: string } {
  const day = (daysAgo: number) => new Date(now.getTime() - daysAgo * DAY_MS).toISOString().slice(0, 10);
  return { from: day(T2_MAX_VIEW_AGE_DAYS), to: day(T2_MIN_VIEW_AGE_DAYS) };
}

/** Reads who opened a member from a team page for T2 (LAB-3600). */
@Injectable()
export class ViewedMemberEmailService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * One row per viewer and viewed member, for the given viewers (all when `viewerUids` is null), with what excludes
   * the pair, so the run can count each reason.
   *
   * Profile views do not record where they came from. "Opened a member from a team page" is inferred: on the same UTC
   * day the viewer opened the page (`TeamPageViewDay`) of a live team that is public (not `L0`) and the profile
   * (`MemberProfileViewDay`) of a current member of that team. Several such days in the window: the last one. Several teams on that day: the member's main
   * team, else the team opened last.
   *
   * Raw SQL (rule 21): the view tables have no Prisma relations, and Prisma cannot join them on the day.
   */
  async viewRows(viewerUids: string[] | null, now = new Date()): Promise<ViewedMemberRow[]> {
    if (viewerUids && !viewerUids.length) return [];
    const viewerFilter = viewerUids ? Prisma.sql`AND v."viewerUid" IN (${Prisma.join(viewerUids)})` : Prisma.empty;
    const { from, to } = t2ViewDays(now);
    const at = now.toISOString();
    return this.prisma.$queryRaw<ViewedMemberRow[]>`
      SELECT DISTINCT ON (v."viewerUid", v."profileUid")
        v."viewerUid" AS "memberUid", v."profileUid" AS "viewedMemberUid",
        t."uid" AS "teamUid", t."name" AS "teamName", r."role" AS "teamRole",
        to_char(v."day", 'YYYY-MM-DD') AS "day", v."lastViewedAt",
        EXISTS (
          SELECT 1 FROM "MemberProfileViewDay" later
          WHERE later."profileUid" = v."profileUid" AND later."viewerUid" = v."viewerUid" AND later."day" > v."day"
        ) AS "viewedAgain",
        (
          EXISTS (
            SELECT 1 FROM "TimeRequest" q
            WHERE q."requesterUid" = v."viewerUid" AND q."targetMemberUid" = v."profileUid" AND q."createdAt" >= v."day"
          )
          OR EXISTS (
            SELECT 1 FROM "MemberInteraction" i
            WHERE i."sourceMemberUid" = v."viewerUid" AND i."targetMemberUid" = v."profileUid"
              AND i."type" IN (${Prisma.join([...T2_OFFICE_HOURS_INTERACTION_TYPES])}) AND i."createdAt" >= v."day"
          )
        ) AS "requestedOfficeHours",
        EXISTS (
          SELECT 1 FROM "IntroRequest" n
          WHERE n."requesterUid" = v."viewerUid" AND n."type" = 'MEMBER' AND n."targetUid" = v."profileUid"
            AND n."createdAt" >= v."day"
        ) AS "requestedIntro",
        EXISTS (
          SELECT 1 FROM "TeamMemberRole" own
          JOIN "TeamMemberRole" theirs ON theirs."teamUid" = own."teamUid" AND theirs."memberUid" = v."profileUid"
          WHERE own."memberUid" = v."viewerUid"
            AND (own."endDate" IS NULL OR own."endDate" > ${at}::timestamp)
            AND (theirs."endDate" IS NULL OR theirs."endDate" > ${at}::timestamp)
        ) AS "sameTeam",
        EXISTS (
          SELECT 1 FROM "ActivationEmailSend" s
          WHERE s."memberUid" = v."viewerUid" AND s."kind" = 'viewed-member' AND s."aboutMemberUid" = v."profileUid"
        ) AS "alreadySent"
      FROM "MemberProfileViewDay" v
      JOIN "TeamPageViewDay" p ON p."memberUid" = v."viewerUid" AND p."day" = v."day"
      JOIN "TeamMemberRole" r ON r."teamUid" = p."teamUid" AND r."memberUid" = v."profileUid"
        AND (r."endDate" IS NULL OR r."endDate" > ${at}::timestamp)
      JOIN "Team" t ON t."uid" = p."teamUid" AND t."status" <> 'INACTIVE'
        AND t."accessLevel" IS DISTINCT FROM ${PUBLICLY_HIDDEN_TEAM_ACCESS_LEVEL}
      WHERE v."day" BETWEEN ${from}::date AND ${to}::date
        AND v."viewerUid" <> v."profileUid"
        ${viewerFilter}
      ORDER BY v."viewerUid", v."profileUid", v."day" DESC, r."mainTeam" DESC, p."lastViewedAt" DESC, t."uid"
    `;
  }
}

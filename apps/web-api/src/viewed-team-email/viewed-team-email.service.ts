import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DAY_MS } from '../activation-emails/activation-emails.constants';
import { PrismaService } from '../shared/prisma.service';
import { PUBLICLY_HIDDEN_TEAM_ACCESS_LEVEL } from '../teams/team-public-visibility';
import { T2_MIN_VIEW_DAYS, T2_QUIET_DAYS, T2_VIEW_WINDOW_DAYS } from './viewed-team-email.constants';

/** A viewer who opened a live, public team's page on `T2_MIN_VIEW_DAYS` or more UTC dates in the window. */
export type ViewedTeamRow = {
  /** The viewer. */
  memberUid: string;
  teamUid: string;
  teamName: string;
  /** Different UTC dates in the window with a view of the team's page. */
  viewDays: number;
  /** The last view in the window. */
  lastViewedAt: Date;
  /** A view of the team on today's UTC date or the 6 before it. */
  viewedRecently: boolean;
  /** An intro request from the viewer to the team, at any time. */
  requestedIntro: boolean;
  /** The viewer has a current role on the team. */
  teamMember: boolean;
  /** T2 about this team already went to the viewer. */
  alreadySent: boolean;
};

/**
 * The UTC dates T2 reads, `YYYY-MM-DD`: views from `from` on count toward the minimum (the 30 dates before the run's
 * date, and the run's date), and a view from `quietFrom` on (today and the 6 dates before it) holds the email back.
 */
export function t2ViewDays(now: Date): { from: string; quietFrom: string } {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const day = (daysAgo: number) => new Date(today - daysAgo * DAY_MS).toISOString().slice(0, 10);
  return { from: day(T2_VIEW_WINDOW_DAYS), quietFrom: day(T2_QUIET_DAYS - 1) };
}

/** Reads who opened the same team's page on several days, for T2 (LAB-3625). */
@Injectable()
export class ViewedTeamEmailService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * One row per viewer and team, for the given viewers (all when `viewerUids` is null), with what excludes the pair, so
   * the run can count each reason. Only teams that are live (not `INACTIVE`) and public (not `L0`, null included).
   *
   * `TeamPageViewDay` has one row per team, member and UTC date, so the row count is the number of view days.
   *
   * Raw SQL (rule 21): `TeamPageViewDay` has no Prisma relations, and the flags are correlated subqueries per pair.
   */
  async viewRows(viewerUids: string[] | null, now = new Date()): Promise<ViewedTeamRow[]> {
    if (viewerUids && !viewerUids.length) return [];
    const viewerFilter = viewerUids ? Prisma.sql`AND v."memberUid" IN (${Prisma.join(viewerUids)})` : Prisma.empty;
    const { from, quietFrom } = t2ViewDays(now);
    const at = now.toISOString();
    return this.prisma.$queryRaw<ViewedTeamRow[]>`
      SELECT
        v."memberUid", v."teamUid", t."name" AS "teamName",
        COUNT(*)::int AS "viewDays", MAX(v."lastViewedAt") AS "lastViewedAt",
        EXISTS (
          SELECT 1 FROM "TeamPageViewDay" recent
          WHERE recent."memberUid" = v."memberUid" AND recent."teamUid" = v."teamUid" AND recent."day" >= ${quietFrom}::date
        ) AS "viewedRecently",
        EXISTS (
          SELECT 1 FROM "IntroRequest" n
          WHERE n."requesterUid" = v."memberUid" AND n."type" = 'TEAM' AND n."targetUid" = v."teamUid"
        ) AS "requestedIntro",
        EXISTS (
          SELECT 1 FROM "TeamMemberRole" own
          WHERE own."memberUid" = v."memberUid" AND own."teamUid" = v."teamUid"
            AND (own."endDate" IS NULL OR own."endDate" > ${at}::timestamp)
        ) AS "teamMember",
        EXISTS (
          SELECT 1 FROM "ActivationEmailSend" s
          WHERE s."memberUid" = v."memberUid" AND s."kind" = 'viewed-team' AND s."teamUid" = v."teamUid"
        ) AS "alreadySent"
      FROM "TeamPageViewDay" v
      JOIN "Team" t ON t."uid" = v."teamUid" AND t."status" <> 'INACTIVE'
        AND t."accessLevel" IS DISTINCT FROM ${PUBLICLY_HIDDEN_TEAM_ACCESS_LEVEL}
      WHERE v."day" >= ${from}::date
        ${viewerFilter}
      GROUP BY v."memberUid", v."teamUid", t."name"
      HAVING COUNT(*) >= ${T2_MIN_VIEW_DAYS}
      ORDER BY v."memberUid", v."teamUid"
    `;
  }
}

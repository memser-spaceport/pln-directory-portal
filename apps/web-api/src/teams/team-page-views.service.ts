import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { hashVisitorId, isBotUserAgent } from '../anon-views/anon-views.util';
import { PrismaService } from '../shared/prisma.service';

/**
 * Records team profile page views for F1 (LAB-3507): one `TeamPageViewDay` row per team, member and UTC day.
 * Writes never filter the viewer (own team, PL Infra, bots): F1 applies its exclusions when it reads.
 */
@Injectable()
export class TeamPageViewsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Counts one view of the team by the session member. A team that does not exist or is deleted (status INACTIVE)
   * answers 404 and stores nothing. One statement: the team check and the upsert cannot race, and the team row,
   * its `updatedAt` and the caches stay untouched.
   *
   * A call less than 10 seconds after the row's `lastViewedAt` adds no view but still moves `lastViewedAt`, so a
   * member cannot inflate the count by looping the call. It is the same 10 seconds as the backfill's
   * `DUPLICATE_WINDOW_SECONDS`. The upsert always touches the row, so 0 rows still means only "no live team".
   */
  async recordView(userEmail: string | undefined, teamUid: string): Promise<void> {
    const memberUid = await this.resolveMemberUid(userEmail);
    const recorded = await this.prisma.$executeRaw`
      INSERT INTO "TeamPageViewDay" ("teamUid", "memberUid", "day", "views", "lastViewedAt")
      SELECT t.uid, ${memberUid}, (now() AT TIME ZONE 'UTC')::date, 1, now() AT TIME ZONE 'UTC'
      FROM "Team" t
      WHERE t.uid = ${teamUid} AND t.status <> 'INACTIVE'
      ON CONFLICT ("teamUid", "memberUid", "day")
      DO UPDATE SET
        "views" = CASE
          WHEN "TeamPageViewDay"."lastViewedAt" <= EXCLUDED."lastViewedAt" - interval '10 seconds'
          THEN "TeamPageViewDay"."views" + 1
          ELSE "TeamPageViewDay"."views"
        END,
        "lastViewedAt" = EXCLUDED."lastViewedAt"
    `;
    if (recorded === 0) {
      throw new NotFoundException(`Team not found with uid ${teamUid}.`);
    }
  }

  /**
   * Counts one view of the team by a visitor who is not signed in (LAB-3554), into `TeamPageAnonViewDay` keyed by
   * the hashed visitor id. Bots answer success and store nothing. Same 10-second rule and 404 as the signed-in path.
   */
  async recordAnonView(visitorId: string, userAgent: string | undefined, teamUid: string): Promise<void> {
    if (isBotUserAgent(userAgent)) return;
    const visitorHash = hashVisitorId(visitorId);
    const recorded = await this.prisma.$executeRaw`
      INSERT INTO "TeamPageAnonViewDay" ("teamUid", "visitorHash", "day", "views", "lastViewedAt")
      SELECT t.uid, ${visitorHash}, (now() AT TIME ZONE 'UTC')::date, 1, now() AT TIME ZONE 'UTC'
      FROM "Team" t
      WHERE t.uid = ${teamUid} AND t.status <> 'INACTIVE'
      ON CONFLICT ("teamUid", "visitorHash", "day")
      DO UPDATE SET
        "views" = CASE
          WHEN "TeamPageAnonViewDay"."lastViewedAt" <= EXCLUDED."lastViewedAt" - interval '10 seconds'
          THEN "TeamPageAnonViewDay"."views" + 1
          ELSE "TeamPageAnonViewDay"."views"
        END,
        "lastViewedAt" = EXCLUDED."lastViewedAt"
    `;
    if (recorded === 0) {
      throw new NotFoundException(`Team not found with uid ${teamUid}.`);
    }
  }

  /** The session member. Same rule as the invite link: no member, a deleted member or a `Rejected` member is 403. */
  private async resolveMemberUid(userEmail: string | undefined): Promise<string> {
    const member = userEmail
      ? await this.prisma.member.findUnique({
          where: { email: userEmail.toLowerCase().trim() },
          select: { uid: true, deletedAt: true, accessLevel: true },
        })
      : null;
    if (!member || member.deletedAt || member.accessLevel === 'Rejected') {
      throw new ForbiddenException('Member not found');
    }
    return member.uid;
  }
}

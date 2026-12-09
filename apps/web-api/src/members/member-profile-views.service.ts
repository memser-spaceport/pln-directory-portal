import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { ANON_NEW_VISITORS_PER_PROFILE_PER_DAY, hashVisitorId, isBotUserAgent } from '../anon-views/anon-views.util';
import { PrismaService } from '../shared/prisma.service';

/**
 * Records member profile views for M1 (LAB-3546): one `MemberProfileViewDay` row per profile, viewer and UTC day.
 * A view of the viewer's own profile is not stored. Other exclusions (PL Infra, bots) are applied when M1 reads.
 */
@Injectable()
export class MemberProfileViewsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Counts one view of the profile by the session member. A profile that does not exist or is deleted answers 404
   * and stores nothing. The viewer's own profile answers success and stores nothing. One statement: the profile
   * check and the upsert cannot race, and the member row, its `updatedAt` and the caches stay untouched.
   *
   * A call less than 10 seconds after the row's `lastViewedAt` adds no view but still moves `lastViewedAt`, so a
   * member cannot inflate the count by looping the call. It is the same 10 seconds as the backfill's
   * `DUPLICATE_WINDOW_SECONDS`. The upsert always touches the row, so 0 rows still means only "no live profile".
   */
  async recordView(userEmail: string | undefined, profileUid: string): Promise<void> {
    const viewerUid = await this.resolveViewerUid(userEmail);
    if (viewerUid === profileUid) return;
    const recorded = await this.upsertProfileView(viewerUid, profileUid);
    if (recorded === 0) {
      throw new NotFoundException(`Member not found with uid ${profileUid}.`);
    }
  }

  /**
   * Counts one view of each profile by the same member (an MCP lookup of several profiles). Resolves the viewer
   * once. Skips the viewer's own profile and a profile that does not exist or is deleted, and does not throw for
   * those. The upsert is the same one `recordView` uses, including the 10-second rule.
   */
  async recordViews(userEmail: string | undefined, profileUids: string[]): Promise<void> {
    const uids = [...new Set(profileUids.filter((uid) => uid.length > 0))];
    if (uids.length === 0) return;
    const viewerUid = await this.resolveViewerUid(userEmail);
    for (const profileUid of uids) {
      if (viewerUid === profileUid) continue;
      await this.upsertProfileView(viewerUid, profileUid);
    }
  }

  private upsertProfileView(viewerUid: string, profileUid: string): PromiseLike<number> {
    return this.prisma.$executeRaw`
      INSERT INTO "MemberProfileViewDay" ("profileUid", "viewerUid", "day", "views", "lastViewedAt")
      SELECT m.uid, ${viewerUid}, (now() AT TIME ZONE 'UTC')::date, 1, now() AT TIME ZONE 'UTC'
      FROM "Member" m
      WHERE m.uid = ${profileUid} AND m."deletedAt" IS NULL
      ON CONFLICT ("profileUid", "viewerUid", "day")
      DO UPDATE SET
        "views" = CASE
          WHEN "MemberProfileViewDay"."lastViewedAt" <= EXCLUDED."lastViewedAt" - interval '10 seconds'
          THEN "MemberProfileViewDay"."views" + 1
          ELSE "MemberProfileViewDay"."views"
        END,
        "lastViewedAt" = EXCLUDED."lastViewedAt"
    `;
  }

  /**
   * Counts one view of the profile by a visitor who is not signed in (LAB-3554), into `MemberProfileAnonViewDay`
   * keyed by the hashed visitor id. Bots (by User-Agent) answer success and store nothing. Same 10-second rule and
   * same 404 for an unknown or deleted profile as the signed-in path.
   */
  async recordAnonView(visitorId: string, userAgent: string | undefined, profileUid: string): Promise<void> {
    if (isBotUserAgent(userAgent)) return;
    const visitorHash = hashVisitorId(visitorId);
    const recorded = await this.prisma.$executeRaw`
      INSERT INTO "MemberProfileAnonViewDay" ("profileUid", "visitorHash", "day", "views", "lastViewedAt")
      SELECT m.uid, ${visitorHash}, (now() AT TIME ZONE 'UTC')::date, 1, now() AT TIME ZONE 'UTC'
      FROM "Member" m
      WHERE m.uid = ${profileUid} AND m."deletedAt" IS NULL
        AND (
          EXISTS (
            SELECT 1 FROM "MemberProfileAnonViewDay" e
            WHERE e."profileUid" = m.uid AND e."visitorHash" = ${visitorHash} AND e."day" = (now() AT TIME ZONE 'UTC')::date
          )
          OR (
            SELECT COUNT(*) FROM "MemberProfileAnonViewDay" c
            WHERE c."profileUid" = m.uid AND c."day" = (now() AT TIME ZONE 'UTC')::date
          ) < ${ANON_NEW_VISITORS_PER_PROFILE_PER_DAY}
        )
      ON CONFLICT ("profileUid", "visitorHash", "day")
      DO UPDATE SET
        "views" = CASE
          WHEN "MemberProfileAnonViewDay"."lastViewedAt" <= EXCLUDED."lastViewedAt" - interval '10 seconds'
          THEN "MemberProfileAnonViewDay"."views" + 1
          ELSE "MemberProfileAnonViewDay"."views"
        END,
        "lastViewedAt" = EXCLUDED."lastViewedAt"
    `;
    if (recorded === 0) {
      // 0 rows: no live profile (404), or the profile is over its daily cap of new anonymous visitors (204, stored nothing).
      const live = await this.prisma.member.count({ where: { uid: profileUid, deletedAt: null } });
      if (!live) throw new NotFoundException(`Member not found with uid ${profileUid}.`);
    }
  }

  /** The session member. No member, a deleted member or a `Rejected` member is 403. */
  private async resolveViewerUid(userEmail: string | undefined): Promise<string> {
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

import { CACHE_MANAGER, Inject, Injectable } from '@nestjs/common';
import { Prisma, TeamStatus } from '@prisma/client';
import { Cache } from 'cache-manager';
import type { ProfileSuggestion } from 'libs/contracts/src/schema/profile-suggestions';
import { isMemberIndexable, memberCrawlIndexWhere } from '../members/member-crawl-index';
import { directoryVisibleMemberWhere } from '../members/member-visibility';
import { MemberWithRelations } from '../recommendations/recommendations.engine';
import { LogService } from '../shared/log.service';
import { PrismaService } from '../shared/prisma.service';
import { LISTED_TEAM_CONDITIONS } from '../teams/listed-team-conditions';
import {
  memberSubtitle,
  rankMembers,
  rankTeams,
  ScoringMember,
  ScoringTeam,
  SUGGESTIONS_SHOWN,
  teamSubtitle,
  toEngineMember,
} from './profile-suggestions.logic';

/**
 * How long a profile's ranking is kept: 6 hours. Its inputs (roles, focus areas, tags) change rarely, and what a
 * visitor sees is read live, so an old ranking can only be a little out of order. `CacheService.reset` (member and team
 * edits) clears it earlier, but a member ranking made in the next minutes can still come from the candidates loaded
 * before the edit (`MEMBER_POOL_TTL_MS`). So who may appear must be checked in the live read, never only in the
 * ranking. Six hours lets a crawler's pass over all profiles reuse most rankings, and shows new members and teams the
 * same day.
 */
export const RANKING_TTL_SECONDS = 6 * 60 * 60;

/** How long one process keeps the members it ranks from, so that a crawl does not reload them for every profile. */
export const MEMBER_POOL_TTL_MS = 5 * 60 * 1000;

/** How long a page waits for the cached ranking. The Redis client queues reads while disconnected and never fails them. */
export const CACHE_READ_LIMIT_MS = 200;

/** The teams `GET /v1/members/:uid` shows on a member's profile: all but deleted ones. L0 teams are shown there. */
const TEAM_ON_MEMBER_PROFILE_WHERE: Prisma.TeamWhereInput = { status: { not: TeamStatus.INACTIVE } };

/** Members we may link to: listed in the crawl index and not deleted. `isMemberIndexable` is checked on the rows. */
const suggestedMemberWhere = (): Prisma.MemberWhereInput => ({ AND: [memberCrawlIndexWhere(), { deletedAt: null }] });

const SCORING_TEAM_SELECT = {
  uid: true,
  teamFocusAreas: { select: { focusArea: { select: { title: true } } } },
  industryTags: { select: { title: true } },
};

@Injectable()
export class ProfileSuggestionsService {
  private memberPool: { loadedAt: number; members: Promise<MemberWithRelations[]> } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
    private readonly logger: LogService
  ) {}

  /** Up to 3 members like this one. Empty when the profile is unknown or not public, so nothing is leaked. */
  async forMember(uid: string): Promise<ProfileSuggestion[]> {
    const subject = await this.prisma.member.findFirst({
      where: { AND: [{ uid, deletedAt: null }, directoryVisibleMemberWhere()] },
      select: { teamMemberRoles: { where: { team: TEAM_ON_MEMBER_PROFILE_WHERE }, select: { teamUid: true } } },
    });
    if (!subject) return [];
    const ranked = await this.cachedRanking('member', uid, () => this.rankMembersFor(uid));
    return this.showMembers(
      ranked,
      subject.teamMemberRoles.map((role) => role.teamUid)
    );
  }

  /** Up to 3 teams like this one. Empty when the team is unknown or not public. */
  async forTeam(uid: string): Promise<ProfileSuggestion[]> {
    const subject = await this.prisma.team.findFirst({
      where: { AND: [{ uid }, ...LISTED_TEAM_CONDITIONS] },
      select: { uid: true },
    });
    if (!subject) return [];
    const ranked = await this.cachedRanking('team', uid, () => this.rankTeamsFor(uid));
    return this.showTeams(ranked);
  }

  /**
   * The ranked uids from the cache, or ranked now and stored. The page must render without Redis, also when Redis does
   * not answer at all: the read has a time limit, and nobody waits for the write.
   */
  private async cachedRanking(kind: 'member' | 'team', uid: string, rank: () => Promise<string[]>): Promise<string[]> {
    // Raise the version when a ranking rule changes, so that no ranking by the old rule outlives a deploy.
    const key = `${process.env.ENVIRONMENT}:profile-suggestions:v2:${kind}:${uid}`;
    try {
      const cached = await withTimeLimit(this.cache.get<string[]>(key), CACHE_READ_LIMIT_MS);
      if (Array.isArray(cached)) return cached;
    } catch (error) {
      this.logger.error(`Profile suggestions: cache read failed for ${key}: ${error?.message}`);
    }
    const ranked = await rank();
    void this.storeRanking(key, ranked);
    return ranked;
  }

  /** Never rejects, so it is safe not to wait for it. */
  private async storeRanking(key: string, ranked: string[]): Promise<void> {
    try {
      await this.cache.set(key, ranked, { ttl: RANKING_TTL_SECONDS });
    } catch (error) {
      this.logger.error(`Profile suggestions: cache write failed for ${key}: ${error?.message}`);
    }
  }

  /** The profile's own data is read now; only the candidates come from the shared pool. */
  private async rankMembersFor(uid: string): Promise<string[]> {
    const [subject, pool] = await Promise.all([
      this.prisma.member.findUnique({
        where: { uid },
        select: {
          teamMemberRoles: {
            where: { team: TEAM_ON_MEMBER_PROFILE_WHERE },
            select: { role: true, roleTags: true, team: { select: SCORING_TEAM_SELECT } },
          },
        },
      }),
      this.loadMemberPool(),
    ]);
    if (!subject?.teamMemberRoles.length) return [];
    return rankMembers({ uid, roles: subject.teamMemberRoles }, pool);
  }

  private loadMemberPool(): Promise<MemberWithRelations[]> {
    if (this.memberPool && Date.now() - this.memberPool.loadedAt < MEMBER_POOL_TTL_MS) return this.memberPool.members;
    const pool = { loadedAt: Date.now(), members: this.queryMemberPool() };
    this.memberPool = pool;
    // A failed load is not kept, so the next request tries again.
    pool.members.catch(() => {
      if (this.memberPool === pool) this.memberPool = null;
    });
    return pool.members;
  }

  /**
   * Every member who may be suggested, with only what the engine scores on. Teams are read once and shared between
   * their members. Bios are read only where there is no photo.
   */
  private async queryMemberPool(): Promise<MemberWithRelations[]> {
    const where = suggestedMemberWhere();
    const [members, biosWithoutPhoto, teams] = await Promise.all([
      this.prisma.member.findMany({
        where,
        select: {
          uid: true,
          imageUid: true,
          teamMemberRoles: {
            where: { team: TEAM_ON_MEMBER_PROFILE_WHERE },
            select: { role: true, roleTags: true, teamUid: true },
          },
        },
      }),
      this.prisma.member.findMany({
        where: { AND: [where, { imageUid: null }, { bio: { not: null } }] },
        select: { uid: true, bio: true },
      }),
      this.prisma.team.findMany({ where: TEAM_ON_MEMBER_PROFILE_WHERE, select: SCORING_TEAM_SELECT }),
    ]);
    const bios = new Map(biosWithoutPhoto.map((row) => [row.uid, row.bio]));
    const teamByUid = new Map<string, ScoringTeam>(teams.map((team) => [team.uid, team]));
    return members
      .filter((row) => isMemberIndexable({ imageUid: row.imageUid, bio: bios.get(row.uid) }))
      .map((row) => {
        const member: ScoringMember = {
          uid: row.uid,
          roles: row.teamMemberRoles.flatMap(({ role, roleTags, teamUid }) => {
            const team = teamByUid.get(teamUid);
            return team ? [{ role, roleTags, team }] : [];
          }),
        };
        return toEngineMember(member);
      });
  }

  private async rankTeamsFor(uid: string): Promise<string[]> {
    const subject = await this.prisma.team.findUnique({
      where: { uid },
      select: { teamFocusAreas: { select: { focusAreaUid: true } }, industryTags: { select: { uid: true } } },
    });
    if (!subject) return [];
    const focusAreas = { focusAreaUid: { in: subject.teamFocusAreas.map((area) => area.focusAreaUid) } };
    const tags = { uid: { in: subject.industryTags.map((tag) => tag.uid) } };
    const candidates = await this.prisma.team.findMany({
      where: {
        AND: [
          ...LISTED_TEAM_CONDITIONS,
          { uid: { not: uid } },
          { OR: [{ teamFocusAreas: { some: focusAreas } }, { industryTags: { some: tags } }] },
        ],
      },
      // All areas and tags, not only the shared ones: the overlap needs both teams' totals.
      select: {
        uid: true,
        teamFocusAreas: { select: { focusAreaUid: true } },
        industryTags: { select: { uid: true } },
      },
    });
    return rankTeams(uid, subject, candidates);
  }

  /**
   * Reads the ranked members now, so one hidden or deleted since the ranking, or now in one of the profile's teams, is
   * never linked.
   */
  private async showMembers(ranked: string[], ownTeamUids: string[]): Promise<ProfileSuggestion[]> {
    if (!ranked.length) return [];
    const rows = await this.prisma.member.findMany({
      where: {
        AND: [
          suggestedMemberWhere(),
          { uid: { in: ranked } },
          { teamMemberRoles: { none: { teamUid: { in: ownTeamUids } } } },
        ],
      },
      select: {
        uid: true,
        name: true,
        imageUid: true,
        bio: true,
        image: { select: { url: true } },
        teamMemberRoles: {
          where: { team: TEAM_ON_MEMBER_PROFILE_WHERE },
          select: { id: true, mainTeam: true, role: true, team: { select: { name: true, accessLevel: true } } },
        },
      },
    });
    return inRankOrder(ranked, rows.filter(isMemberIndexable)).map((row) => ({
      uid: row.uid,
      name: row.name,
      image: row.image?.url ?? null,
      subtitle: memberSubtitle(row.teamMemberRoles),
    }));
  }

  private async showTeams(ranked: string[]): Promise<ProfileSuggestion[]> {
    if (!ranked.length) return [];
    const rows = await this.prisma.team.findMany({
      where: { AND: [...LISTED_TEAM_CONDITIONS, { uid: { in: ranked } }] },
      select: { uid: true, name: true, shortDescription: true, logo: { select: { url: true } } },
    });
    return inRankOrder(ranked, rows).map((row) => ({
      uid: row.uid,
      name: row.name,
      image: row.logo?.url ?? null,
      subtitle: teamSubtitle(row.shortDescription),
    }));
  }
}

/** The rows that are still public, in the ranking's order, cut to what the page shows. */
function inRankOrder<T extends { uid: string }>(ranked: string[], rows: T[]): T[] {
  const byUid = new Map(rows.map((row) => [row.uid, row]));
  return ranked.flatMap((uid) => byUid.get(uid) ?? []).slice(0, SUGGESTIONS_SHOWN);
}

/** Rejects when `work` takes longer. `work` goes on; `Promise.race` also handles its rejection when that comes late. */
async function withTimeLimit<T>(work: Promise<T>, limitMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer in ${limitMs} ms`)), limitMs);
  });
  try {
    return await Promise.race([work, limit]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

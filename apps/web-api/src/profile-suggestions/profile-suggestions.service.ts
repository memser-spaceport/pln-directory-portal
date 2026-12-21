import { CACHE_MANAGER, Inject, Injectable } from '@nestjs/common';
import { Prisma, TeamStatus } from '@prisma/client';
import { Cache } from 'cache-manager';
import type { ProfileSuggestion } from 'libs/contracts/src/schema/profile-suggestions';
import { isMemberIndexable, memberCrawlIndexWhere } from '../members/member-crawl-index';
import { directoryVisibleMemberWhere } from '../members/member-visibility';
import { LogService } from '../shared/log.service';
import { PrismaService } from '../shared/prisma.service';
import { LISTED_TEAM_CONDITIONS } from '../teams/listed-team-conditions';
import { MemberIndex, ScoringTeam } from './member-index';
import { memberSubtitle, rankTeams, SUGGESTIONS_SHOWN, teamSubtitle } from './profile-suggestions.logic';
import { RecentPromises } from './recent-promises';

/**
 * How long a profile's ranking is kept: 6 hours. Its inputs (roles, focus areas, tags) change rarely, and what a
 * visitor sees is read live, so an old ranking can only be a little out of order. `CacheService.reset` (member and team
 * edits) clears it earlier, but in the next minutes a ranking can still be the one this process keeps
 * (`RECENT_RANKING_TTL_MS`), or come from the candidates loaded before the edit (`MEMBER_POOL_TTL_MS`). So who may
 * appear must be checked in the live read, never only in the ranking. Six hours lets a crawler's pass over all profiles
 * reuse most rankings, and shows new members and teams the same day.
 */
export const RANKING_TTL_SECONDS = 6 * 60 * 60;

/** How long one process keeps the members it ranks from, so that a crawl does not reload them for every profile. */
export const MEMBER_POOL_TTL_MS = 5 * 60 * 1000;

/**
 * How long, and how many, rankings one process keeps besides the shared cache. Pages loading at once then share one read
 * and one ranking per profile, also when the cache is slow or gone. It is short because `CacheService.reset` does not
 * reach it, and must stay below `MEMBER_POOL_TTL_MS`. A thousand rankings take about 1 MB.
 */
export const RECENT_RANKING_TTL_MS = 60 * 1000;
export const RECENT_RANKINGS_MAX = 1000;

/** A cache that fails does so on every request, so each kind of failure is logged once in this time. */
export const CACHE_FAILURE_LOG_INTERVAL_MS = 60 * 1000;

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
  private memberPool: { loadedAt: number; index: Promise<MemberIndex> } | null = null;
  private readonly recentRankings = new RecentPromises<string[]>(RECENT_RANKING_TTL_MS, RECENT_RANKINGS_MAX);
  private readonly cacheFailures = {
    read: { loggedAt: -Infinity, notLogged: 0 },
    write: { loggedAt: -Infinity, notLogged: 0 },
  };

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
    const ranked = await this.ranking('member', uid, () => this.rankMembersFor(uid));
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
    const ranked = await this.ranking('team', uid, () => this.rankTeamsFor(uid));
    return this.showTeams(ranked);
  }

  /** The ranked uids: those this process used in the last minute, or being read or ranked now, else from the cache. */
  private ranking(kind: 'member' | 'team', uid: string, rank: () => Promise<string[]>): Promise<string[]> {
    // Raise the version when a ranking rule changes, so that no ranking by the old rule outlives a deploy.
    const key = `${process.env.ENVIRONMENT}:profile-suggestions:v2:${kind}:${uid}`;
    return this.recentRankings.get(key, () => this.cachedRanking(key, rank));
  }

  /**
   * The ranked uids from the cache, or ranked now and stored. The page must render without Redis, also when Redis does
   * not answer at all: the read has a time limit, and nobody waits for the write.
   */
  private async cachedRanking(key: string, rank: () => Promise<string[]>): Promise<string[]> {
    try {
      const cached = await withTimeLimit(this.cache.get<string[]>(key), CACHE_READ_LIMIT_MS);
      if (Array.isArray(cached)) return cached;
    } catch (error) {
      this.logCacheFailure('read', key, error);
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
      this.logCacheFailure('write', key, error);
    }
  }

  private logCacheFailure(action: 'read' | 'write', key: string, error: Error): void {
    const failures = this.cacheFailures[action];
    if (Date.now() - failures.loggedAt < CACHE_FAILURE_LOG_INTERVAL_MS) {
      failures.notLogged++;
      return;
    }
    const more = failures.notLogged ? ` (${failures.notLogged} more since the last line)` : '';
    this.logger.error(`Profile suggestions: cache ${action} failed for ${key}: ${error?.message}${more}`);
    this.cacheFailures[action] = { loggedAt: Date.now(), notLogged: 0 };
  }

  /** The profile's own data is read now; only the candidates come from the shared pool. */
  private async rankMembersFor(uid: string): Promise<string[]> {
    const [subject, index] = await Promise.all([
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
    return index.rank({ uid, roles: subject.teamMemberRoles });
  }

  private loadMemberPool(): Promise<MemberIndex> {
    if (this.memberPool && Date.now() - this.memberPool.loadedAt < MEMBER_POOL_TTL_MS) return this.memberPool.index;
    const pool = { loadedAt: Date.now(), index: this.queryMemberPool() };
    this.memberPool = pool;
    // A failed load is not kept, so the next request tries again.
    pool.index.catch(() => {
      if (this.memberPool === pool) this.memberPool = null;
    });
    return pool.index;
  }

  /**
   * Every member who may be suggested, with only what the ranking compares. Teams are read once and shared between
   * their members. Bios are read only where there is no photo.
   */
  private async queryMemberPool(): Promise<MemberIndex> {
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
    return new MemberIndex(
      members
        .filter((row) => isMemberIndexable({ imageUid: row.imageUid, bio: bios.get(row.uid) }))
        .map((row) => ({
          uid: row.uid,
          roles: row.teamMemberRoles.flatMap(({ role, roleTags, teamUid }) => {
            const team = teamByUid.get(teamUid);
            return team ? [{ role, roleTags, team }] : [];
          }),
        }))
    );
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

/**
 * Rejects when `work` takes longer. `work` goes on; `Promise.race` also handles its rejection when that comes late.
 *
 * In a busy process the answer may be here already, but unread: Node runs the timers that are due before it reads its
 * sockets. So when the time is up, `setImmediate` lets it read them once before we give up.
 */
async function withTimeLimit<T>(work: Promise<T>, limitMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => setImmediate(() => reject(new Error(`no answer in ${limitMs} ms`))), limitMs);
  });
  try {
    return await Promise.race([work, limit]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

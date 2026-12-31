import { Injectable } from '@nestjs/common';
import { SearchResult, SearchResultItem } from 'libs/contracts/src/schema/global-search';
import { OpenSearchService } from '../opensearch/opensearch.service';
import { PrismaService } from '../shared/prisma.service';
import { TeamStatus } from '@prisma/client';
import { directoryVisibleMemberWhere, SHOWS_EMAIL_MEMBER_WHERE } from '../members/member-visibility';
import { truncate } from '../utils/formatters';
import { SearchMetrics, classifyError } from '../metrics/search.metrics';
import { JOB_ASPIRANT_POLICY_CODE } from '../access-control-v2/access-control-v2.constants';

type MemberState = NonNullable<SearchResultItem['memberState']>;

const MAX_SEARCH_RESULTS_PER_INDEX = 50;
const AUTOMCOMPLETE_MAX_LENGTH = 50;
const EMAIL_QUERY_MIN_LENGTH = 3;

/** Prisma `contains` does not escape LIKE wildcards; escape them so "%" and "_" match literally. */
function escapeLikePattern(text: string): string {
  return text.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** A query "looks like an email" when the trimmed text has an "@" and at least 3 characters. */
export function isEmailQuery(text: string | undefined | null): boolean {
  const trimmed = (text ?? '').trim();
  return trimmed.length >= EMAIL_QUERY_MIN_LENGTH && trimmed.includes('@');
}

type FetchAllOptions = {
  strict?: boolean;
  canReadForum?: boolean;
  isAuthenticated?: boolean;
  canReadContacts?: boolean; // caller holds member.contacts.read: enables the email lookup
  perIndexSize?: number; // default: MAX_SEARCH_RESULTS_PER_INDEX
  topN?: number; // default: 50 (controls result.top when no pagination)
  page?: number; // 1-based; optional combined pagination
  pageSize?: number; // optional combined pagination
};

type SourceType = 'full' | 'autocomplete' | 'posts' | 'hydrate';
const strictLabel = (v?: boolean) => String(!!v); // "true" | "false"

/**
 * Fields a query matches on but the results never show as a match. An event's `additionalInfo` (tags, host, agenda)
 * is indexed as a JSON string, so its highlighted piece would read as raw JSON.
 */
export const SEARCH_ONLY_FIELDS = new Set(['additionalInfo']);

/** A forum post as a result shows it: who wrote it and when. The text of a match is in `matches`. */
const shownPost = (post: any) => ({
  timestamp: post.timestamp,
  author: post.author && { name: post.author.name, image: post.author.image },
});

/**
 * The part of an index document that a full search result needs beside the item's own fields (LAB-3835). The header
 * search reads nothing else, and the documents are most of the answer. Teams, projects and members need nothing.
 */
function shownSource(item: SearchResultItem, doc: any): Record<string, unknown> | undefined {
  if (item.index === 'events') return { eventUrl: doc.eventUrl };
  if (item.index !== 'forumThreads') return undefined;

  const matchedPids = new Set(item.matches.filter((m) => m.field === 'replies.content').map((m) => m.pid));
  const replies: any[] = Array.isArray(doc.replies) ? doc.replies : [];
  return {
    tid: doc.tid,
    cid: doc.cid,
    ...(doc.rootPost && { rootPost: shownPost(doc.rootPost) }),
    replies: replies
      .filter(({ pid }) => matchedPids.has(pid))
      .map((reply) => ({ pid: reply.pid, ...shownPost(reply) })),
  };
}

@Injectable()
export class SearchService {
  constructor(private readonly openSearchService: OpenSearchService, private readonly prisma: PrismaService) {}

  /**
   * Members whose main email contains the query text (case-insensitive).
   * Only directory-visible members who show their email (`preferences.showEmail === true`) match.
   * The email is used for matching only; it is never put in the result item.
   */
  async searchMembersByEmail(text: string, limit = MAX_SEARCH_RESULTS_PER_INDEX): Promise<SearchResultItem[]> {
    const query = (text ?? '').trim();
    if (!isEmailQuery(query)) {
      return [];
    }

    const members = await this.prisma.member.findMany({
      where: {
        AND: [
          directoryVisibleMemberWhere(),
          { deletedAt: null },
          { email: { contains: escapeLikePattern(query), mode: 'insensitive' } },
          SHOWS_EMAIL_MEMBER_WHERE,
        ],
      },
      select: {
        uid: true,
        name: true,
        scheduleMeetingCount: true,
        officeHours: true,
        image: { select: { url: true } },
      },
      orderBy: { name: 'asc' },
      take: limit,
    });

    return members.map((member) => {
      const image = member.image?.url ?? '';
      const officeHoursUrl = member.officeHours && member.officeHours.trim() ? member.officeHours.trim() : null;
      const item: SearchResultItem = {
        uid: member.uid,
        name: member.name ?? '',
        image,
        index: 'members',
        matches: [],
      };
      if (typeof member.scheduleMeetingCount === 'number') item.scheduleMeetingCount = member.scheduleMeetingCount;
      if (officeHoursUrl) item.officeHoursUrl = officeHoursUrl;
      item.availableToConnect = Boolean(officeHoursUrl);
      return item;
    });
  }

  /**
   * Adds the admin-only access fields to team and member results (LAB-3252):
   * `accessLevel` on teams, `memberState` and `isJobAspirant` on members.
   * Call it only for a directory admin. Values come from Postgres, not the search index.
   */
  async addAdminAccessFields(result: SearchResult): Promise<SearchResult> {
    const teamUids = [...new Set((result.teams ?? []).map((item) => item.uid))];
    const memberUids = [...new Set((result.members ?? []).map((item) => item.uid))];
    if (teamUids.length === 0 && memberUids.length === 0) {
      return result;
    }

    const [teams, members, aspirants] = await Promise.all([
      teamUids.length
        ? this.prisma.team.findMany({ where: { uid: { in: teamUids } }, select: { uid: true, accessLevel: true } })
        : [],
      memberUids.length
        ? this.prisma.member.findMany({
            where: { uid: { in: memberUids } },
            select: { uid: true, memberApproval: { select: { state: true } } },
          })
        : [],
      memberUids.length
        ? this.prisma.policyAssignment.findMany({
            where: { memberUid: { in: memberUids }, policy: { code: JOB_ASPIRANT_POLICY_CODE } },
            select: { memberUid: true },
          })
        : [],
    ]);

    const teamLevels = new Map<string, string | null>(
      teams.map((team: { uid: string; accessLevel: string | null }): [string, string | null] => [
        team.uid,
        team.accessLevel ?? null,
      ])
    );
    // Same default as the member profile: a member without an approval row counts as PENDING.
    const memberStates = new Map<string, MemberState>(
      members.map((member: { uid: string; memberApproval: { state: MemberState } | null }): [string, MemberState] => [
        member.uid,
        member.memberApproval?.state ?? 'PENDING',
      ])
    );
    const aspirantUids = new Set<string>(aspirants.map((assignment: { memberUid: string }) => assignment.memberUid));

    const addFields = (item: SearchResultItem): SearchResultItem => {
      if (item.index === 'teams' && teamLevels.has(item.uid)) {
        return { ...item, accessLevel: teamLevels.get(item.uid) };
      }
      if (item.index === 'members' && memberStates.has(item.uid)) {
        return { ...item, memberState: memberStates.get(item.uid), isJobAspirant: aspirantUids.has(item.uid) };
      }
      return item;
    };

    return {
      ...result,
      teams: (result.teams ?? []).map(addFields),
      members: (result.members ?? []).map(addFields),
      top: (result.top ?? []).map(addFields),
    };
  }

  /**
   * Drops deleted teams (status INACTIVE in Postgres, LAB-3192) from team and top results.
   * The search index can still hold a deleted team, so Postgres decides.
   */
  async removeDeletedTeams(result: SearchResult): Promise<SearchResult> {
    const teamUids = [
      ...new Set(
        [...(result.teams ?? []), ...(result.top ?? []).filter((item) => item.index === 'teams')].map(
          (item) => item.uid
        )
      ),
    ];
    if (teamUids.length === 0) {
      return result;
    }
    const deleted = await this.prisma.team.findMany({
      where: { uid: { in: teamUids }, status: TeamStatus.INACTIVE },
      select: { uid: true },
    });
    if (!deleted?.length) {
      return result;
    }
    const deletedUids = new Set<string>(deleted.map((team: { uid: string }) => team.uid));
    const keep = (item: SearchResultItem) => !(item.index === 'teams' && deletedUids.has(item.uid));
    return {
      ...result,
      teams: (result.teams ?? []).filter(keep),
      top: (result.top ?? []).filter(keep),
    };
  }

  private removeForumResults(result: SearchResult): SearchResult {
    return {
      ...result,
      forumThreads: [],
      top: (result.top ?? []).filter((item) => item.index !== 'forumThreads'),
    };
  }

  /** Nulls the office-hours booking link (top-level and inside the raw `source`) for anonymous callers. */
  private redactOfficeHoursForAnonymous(result: SearchResult, isAuthenticated: boolean): SearchResult {
    if (isAuthenticated) {
      return result;
    }
    const redactItem = (item: any) => {
      if (item && typeof item.officeHoursUrl !== 'undefined') {
        item.officeHoursUrl = null;
      }
      if (item?.source && typeof item.source.officeHoursUrl !== 'undefined') {
        item.source = { ...item.source, officeHoursUrl: null };
      }
      return item;
    };
    return {
      ...result,
      members: (result.members ?? []).map(redactItem),
      top: (result.top ?? []).map((item) => (item.index === 'members' ? redactItem(item) : item)),
    };
  }

  /**
   * Loose query (current default behavior): multi_match best_fields.
   * Good for partial text; behaves like OR after analysis.
   */
  private buildLooseQuery(fields: string[], text: string) {
    return {
      query: {
        multi_match: {
          query: text,
          fields,
          type: 'best_fields',
        },
      },
    };
  }

  /**
   * Strict query: boosts text fields, tries exact phrase + phrase_prefix, and keyword terms.
   * Tweak weights (e.g., name^4) if you want per-field importance.
   */
  private buildStrictQuery(fields: string[], text: string) {
    const keywordOnly = new Set<string>([
      'tags',
      'image',
      'name_suggest',
      'tagline_suggest',
      'tags_suggest',
      'shortDescription_suggest',
      'location_suggest',
      'timestamp_suggest',
    ]);

    const textFields = fields.filter((f) => !keywordOnly.has(f));
    const kwFields = fields.filter((f) => keywordOnly.has(f));
    const weightedText = textFields.map((f) => `${f}^3`);

    const bestFields = textFields.length
      ? {
          multi_match: {
            query: text,
            type: 'best_fields',
            fields: weightedText,
            operator: 'and',
            tie_breaker: 0.2,
            boost: 1.2,
          },
        }
      : undefined;

    const exactPhrase = textFields.length
      ? {
          multi_match: {
            query: text,
            type: 'phrase',
            fields: weightedText,
            slop: 0,
            boost: 3.0,
          },
        }
      : undefined;

    const phrasePrefix = textFields.length
      ? {
          multi_match: {
            query: text,
            type: 'phrase_prefix',
            fields: weightedText,
            slop: 0,
            max_expansions: 50,
            boost: 3.0,
          },
        }
      : undefined;

    const keywordClauses: any[] = [
      // exact <field>.keyword if exists
      ...fields.map((f) => ({ term: { [`${f}.keyword`]: { value: text, boost: 10.0 } } })),
      // exact on keyword-only fields
      ...kwFields.map((f) => ({ term: { [f]: { value: text, boost: 10.0 } } })),
    ];

    // For single-word queries, prefix-match over keyword fields as a fallback
    const terms = text.trim().split(/\s+/);
    if (terms.length === 1) {
      for (const f of fields) {
        keywordClauses.push({ prefix: { [`${f}.keyword`]: { value: text.toLowerCase(), boost: 4.0 } } });
      }
    }
    // Prefix for keyword-only fields as well
    for (const f of kwFields) {
      keywordClauses.push({ prefix: { [f]: { value: text.toLowerCase(), boost: 1.5 } } });
    }

    const should: any[] = [
      ...(bestFields ? [bestFields] : []),
      ...(exactPhrase ? [exactPhrase] : []),
      ...(phrasePrefix ? [phrasePrefix] : []),
      ...keywordClauses,
    ];

    return { query: { bool: { minimum_should_match: 1, should } } };
  }

  /** Attach a basic highlighter for the provided fields. */
  private withHighlight(baseBody: any, fields: string[]) {
    const short = new Set(['name', 'topicTitle', 'tagline', 'shortDescription', 'location']);
    const cfg: Record<string, any> = {};
    for (const f of fields) {
      // Searched, never shown: its piece would be raw JSON in the result (LAB-3341).
      if (SEARCH_ONLY_FIELDS.has(f)) continue;
      // For replies.content, allow multiple fragments to capture all matched comments
      if (f === 'replies.content') {
        cfg[f] = { fragment_size: 140, number_of_fragments: 10, no_match_size: 0 };
      } else {
        cfg[f] = short.has(f)
          ? { number_of_fragments: 0 }
          : { fragment_size: 140, number_of_fragments: 1, no_match_size: 0 };
      }
    }

    return {
      ...baseBody,
      highlight: {
        pre_tags: ['<em>'],
        post_tags: ['</em>'],
        require_field_match: false,
        encoder: 'html',
        fields: cfg,
      },
    };
  }

  /**
   * Full search across all logical sections and a combined "top".
   * Forum content is unified under `forumThreads` (sourced from OS index `forum_thread`).
   */
  async fetchAllIndices(text: string, options?: FetchAllOptions): Promise<SearchResult> {
    // Logical section -> [OpenSearch index name, field list]
    const indices: Record<string, [string, string[]]> = {
      events: ['event', ['name', 'description', 'shortDescription', 'additionalInfo', 'location']],
      projects: ['project', ['name', 'tagline', 'description', 'readMe', 'tags']],
      teams: ['team', ['name', 'shortDescription', 'longDescription']],
      members: ['member', ['name', 'bio']],

      // Unified forum threads index: each doc is a whole thread
      forumThreads: [
        'forum_thread',
        [
          'name',
          'topicTitle',
          'topicSlug',
          'topicUrl',
          'rootPost.content',
          'replies.content',
          'rootPost.author.name',
          'replies.author.name',
        ],
      ],
    };

    const perIndexSize = options?.perIndexSize ?? MAX_SEARCH_RESULTS_PER_INDEX;
    const strict = strictLabel(options?.strict);
    const source: SourceType = 'full';

    // Overall (single user operation)
    SearchMetrics.requests.inc({ source, section: 'all', strict });
    const overallEnd = SearchMetrics.duration.startTimer({ source, section: 'all', strict });

    const result: SearchResult = {
      events: [],
      projects: [],
      teams: [],
      members: [],
      forumThreads: [],
      top: [],
    };

    const allHits: Array<SearchResultItem & { score: number }> = [];

    try {
      for (const key of Object.keys(indices)) {
        const [index, fields] = indices[key];
        const queryBody = options?.strict ? this.buildStrictQuery(fields, text) : this.buildLooseQuery(fields, text);
        const body: any = {
          ...this.withHighlight(queryBody, fields),
          sort: [{ _score: 'desc' }],
          track_total_hits: true,
        };
        // Helps highlighter prefer the same query semantics
        if (queryBody?.query) body.highlight.highlight_query = queryBody.query;

        // Per-section metrics
        SearchMetrics.requests.inc({ source, section: key, strict });
        const end = SearchMetrics.duration.startTimer({ source, section: key, strict });

        let res;
        try {
          res = await this.openSearchService.searchWithLimit(index, perIndexSize, body);
        } catch (e) {
          SearchMetrics.errors.inc({ source, section: key, strict, error_type: classifyError(e) });
          throw e;
        } finally {
          end(); // close the per-section timer regardless of success/failure
        }

        const hits = res?.body?.hits?.hits ?? [];
        if (hits.length === 0) {
          SearchMetrics.empty.inc({ source, section: key, strict });
        }

        for (const hit of hits) {
          const src = hit._source || {};
          const hl = (hit as any).highlight || {};
          const matches = Object.entries(hl).map(([field, value]: [string, any]) => ({
            field,
            content: (Array.isArray(value) ? value : [value]).join(' '),
          }));

          // Default shape for the UI
          const item: SearchResultItem = {
            uid: String(hit._id),
            name: src?.name ?? '',
            image: src?.image ?? '',
            index: key as SearchResultItem['index'],
            matches,
          };

          // Extra context for members
          if (key === 'members') {
            if (typeof src.scheduleMeetingCount === 'number') item.scheduleMeetingCount = src.scheduleMeetingCount;
            if (typeof src.officeHoursUrl === 'string') item.officeHoursUrl = src.officeHoursUrl;
            if (typeof src.availableToConnect === 'boolean') item.availableToConnect = src.availableToConnect;
          }

          if (key === 'events') {
            (item as any).eventUrl = src?.eventUrl;
          }

          // Forum threads: decorate title & snippet
          if (key === 'forumThreads') {
            item.kind = 'forum_thread';
            const hlTitle =
              (Array.isArray(hl['topicTitle']) && hl['topicTitle'][0]) ||
              (Array.isArray(hl['name']) && hl['name'][0]) ||
              src?.topicTitle ||
              src?.name ||
              '';

            const hlRootArray = Array.isArray(hl['rootPost.content']) ? hl['rootPost.content'] : [];
            const hlRoot = hlRootArray[0] || '';

            const hlReplies = Array.isArray(hl['replies.content']) ? hl['replies.content'] : [];
            const hlReply = hlReplies[0] || '';

            // Update matches to include pid/uid for root post content
            if (hlRootArray.length > 0) {
              item.matches = item.matches.filter((m) => m.field !== 'rootPost.content');
              hlRootArray.forEach((rootContent) => {
                const match: any = {
                  field: 'rootPost.content',
                  content: rootContent,
                };
                if (src?.rootPost?.pid) match.pid = src.rootPost.pid;
                if (src?.rootPost?.uidAuthor) match.uidAuthor = src.rootPost.uidAuthor;
                item.matches.push(match);
              });
            }

            // Update matches to include all reply highlights with their pids/uids
            if (hlReplies.length > 0) {
              item.matches = item.matches.filter((m) => m.field !== 'replies.content');
              hlReplies.forEach((replyContent) => {
                const cleanContent = replyContent.replace(/<\/?em>/g, '');
                const matchingReply = src?.replies?.find((reply: any) => {
                  const replyText = String(reply.content || '');
                  return replyText.includes(cleanContent) || cleanContent.includes(replyText.substring(0, 100));
                });

                const match: any = {
                  field: 'replies.content',
                  content: replyContent,
                };
                if (matchingReply?.pid) match.pid = matchingReply.pid;
                if (matchingReply?.uidAuthor) match.uidAuthor = matchingReply.uidAuthor;

                item.matches.push(match);
              });
            }

            // Author name matches -> attach pid/uidAuthor
            const hlRootAuthorArr = Array.isArray(hl['rootPost.author.name']) ? hl['rootPost.author.name'] : [];
            if (hlRootAuthorArr.length > 0) {
              item.matches = item.matches.filter((m) => m.field !== 'rootPost.author.name');
              hlRootAuthorArr.forEach((authorName) => {
                const match: any = { field: 'rootPost.author.name', content: authorName };
                if (src?.rootPost?.pid) match.pid = src.rootPost.pid;
                if (src?.rootPost?.uidAuthor) match.uidAuthor = src.rootPost.uidAuthor;
                item.matches.push(match);
              });
            }

            const hlReplyAuthorArr = Array.isArray(hl['replies.author.name']) ? hl['replies.author.name'] : [];
            if (hlReplyAuthorArr.length > 0) {
              item.matches = item.matches.filter((m) => m.field !== 'replies.author.name');
              hlReplyAuthorArr.forEach((authorName) => {
                const cleanName = String(authorName)
                  .replace(/<\/?em>/g, '')
                  .toLowerCase();
                const matchingReplies = Array.isArray(src?.replies)
                  ? src.replies.filter((r: any) =>
                      String(r?.author?.name || '')
                        .toLowerCase()
                        .includes(cleanName)
                    )
                  : [];
                if (matchingReplies.length === 0) {
                  item.matches.push({ field: 'replies.author.name', content: authorName });
                } else {
                  matchingReplies.forEach((r: any) => {
                    const match: any = { field: 'replies.author.name', content: authorName };
                    if (r?.pid) match.pid = r.pid;
                    if (r?.uidAuthor) match.uidAuthor = r.uidAuthor;
                    item.matches.push(match);
                  });
                }
              });
            }

            const summary =
              hlRoot || hlReply || (src?.rootPost?.content ? String(src.rootPost.content).slice(0, 120) : '');

            item.name = hlTitle ? `[${hlTitle}] ${summary}` : src?.name ?? summary;

            item.topicTitle = src?.topicTitle;
            item.topicSlug = src?.topicSlug;
            item.topicUrl = src?.topicUrl;
            item.replyCount = typeof src?.replyCount === 'number' ? src.replyCount : undefined;
            item.lastReplyAt = src?.lastReplyAt ?? undefined;
          }

          // After the forum matches have their post ids: they decide which replies stay.
          const shown = shownSource(item, src);
          if (shown) item.source = shown;

          (result as any)[key].push(item);
          allHits.push({ ...item, score: typeof hit._score === 'number' ? hit._score : 0 });
        }
      }

      // Email lookup (Postgres): only for callers with member.contacts.read and an email-like query.
      // Email matches go first in `members`; a member found by both lookups shows once.
      if (options?.canReadContacts && isEmailQuery(text)) {
        const emailMembers = await this.searchMembersByEmail(text);
        if (emailMembers.length > 0) {
          const emailUids = new Set(emailMembers.map((m) => m.uid));
          result.members = [...emailMembers, ...result.members.filter((m) => !emailUids.has(m.uid))];
          allHits.push(...emailMembers.map((m) => ({ ...m, score: 0 })));
        }
      }

      // If truly nothing was found in any section, mark overall as empty too
      if (allHits.length === 0) {
        SearchMetrics.empty.inc({ source, section: 'all', strict });
      }

      // Global ranking by score (desc)
      allHits.sort((a, b) => b.score - a.score);

      // Combined pagination (optional)
      // const topN = options?.topN ?? 50;
      // if (options?.page && options?.pageSize) {
      //   const start = (options.page - 1) * options.pageSize;
      //   result.top = allHits.slice(start, start + options.pageSize).map(({ score, ...rest }) => rest);
      // } else {
      //   result.top = allHits.slice(0, topN).map(({ score, ...rest }) => rest);
      // }
      // Take top 5 from each index (or fewer if less available)
      result.top = [
        ...result.members.slice(0, 5),
        ...result.teams.slice(0, 5),
        ...result.projects.slice(0, 5),
        ...result.events.slice(0, 5),
        ...result.forumThreads.slice(0, 5),
      ];

      const withForum = options?.canReadForum ? result : this.removeForumResults(result);
      const withoutDeleted = await this.removeDeletedTeams(withForum);
      return this.redactOfficeHoursForAnonymous(withoutDeleted, Boolean(options?.isAuthenticated));
    } catch (e) {
      // Bubble up but record an overall error with a normalized type
      SearchMetrics.errors.inc({ source, section: 'all', strict, error_type: classifyError(e) });
      throw e;
    } finally {
      overallEnd(); // always close the top-level timer
    }
  }

  /**
   * Autocomplete using completion suggesters.
   * Forum: `forum_thread.name_suggest` is used to suggest thread titles/summaries.
   */
  async autocompleteSearch(
    text: string,
    size = 5,
    canReadForum = true,
    isAuthenticated = false
  ): Promise<SearchResult> {
    const indices: Record<string, [string, string[]]> = {
      events: ['event', ['name_suggest', 'shortDescription_suggest', 'location_suggest']],
      projects: ['project', ['name_suggest', 'tagline_suggest', 'tags_suggest']],
      teams: ['team', ['name_suggest', 'shortDescription_suggest']],
      members: ['member', ['name_suggest']],

      // Forum threads suggester
      forumThreads: ['forum_thread', ['name_suggest']],
    };

    const source: SourceType = 'autocomplete';
    const strict = 'false';

    SearchMetrics.requests.inc({ source, section: 'all', strict });
    const overallEnd = SearchMetrics.duration.startTimer({ source, section: 'all', strict });

    const results: SearchResult = {
      events: [],
      teams: [],
      projects: [],
      members: [],
      forumThreads: [],
      top: [],
    };

    let totalFound = 0;

    try {
      for (const key of Object.keys(indices)) {
        const [index, fields] = indices[key];

        SearchMetrics.requests.inc({ source, section: key, strict });
        const end = SearchMetrics.duration.startTimer({ source, section: key, strict });

        const body: any = { suggest: {} };
        fields.forEach((field) => {
          body.suggest[`suggest_${field}`] = {
            prefix: text,
            completion: { field, size },
          };
        });

        let response;
        try {
          response = await this.openSearchService.searchWithLimit(index, MAX_SEARCH_RESULTS_PER_INDEX, body);
        } catch (e) {
          SearchMetrics.errors.inc({ source, section: key, strict, error_type: classifyError(e) });
          throw e;
        } finally {
          end();
        }

        const found: Record<string, SearchResultItem> = {};
        const ids = new Set<string>();

        // Collect suggestion IDs and basic match snippets
        for (const sk in response?.body?.suggest) {
          const suggestions = response.body.suggest[sk];
          const first = Array.isArray(suggestions) ? suggestions[0] : null;
          if (!first || !Array.isArray(first.options)) continue;

          first.options.forEach((opt: any) => {
            const id = String(opt._id);
            ids.add(id);
            if (!found[id]) {
              found[id] = {
                uid: id,
                name: '',
                image: '',
                index: key as SearchResultItem['index'],
                matches: [],
              };
            }
            const field = sk.replace('suggest_', '').replace('_suggest', '');
            found[id].matches.push({ field, content: String(opt.text) });
          });
        }

        if (ids.size === 0) {
          SearchMetrics.empty.inc({ source, section: key, strict });
          (results as any)[key] = [];
          continue;
        }

        // Hydration phase (measured separately)
        const hydrateSource: SourceType = 'hydrate';
        SearchMetrics.requests.inc({ source: hydrateSource, section: key, strict });
        const hydrateEnd = SearchMetrics.duration.startTimer({ source: hydrateSource, section: key, strict });

        try {
          const docs = await this.openSearchService.getDocsByIds(index, Array.from(ids));
          totalFound += docs?.length ?? 0;

          for (const doc of docs as any[]) {
            const src = doc?._source || {};
            const item = found[String(doc?._id)];
            if (!item) continue;

            if (key === 'events') {
              (item as any).eventUrl = src?.eventUrl;
            }

            if (key === 'forumThreads') {
              item.kind = 'forum_thread';
              const summary = src?.rootPost?.content ? String(src.rootPost.content).slice(0, 120) : '';
              item.name = src?.topicTitle ? `[${src.topicTitle}] ${summary}` : src?.name ?? summary;
              item.topicTitle = src?.topicTitle;
              item.topicSlug = src?.topicSlug;
              item.topicUrl = src?.topicUrl;
              item.replyCount = typeof src?.replyCount === 'number' ? src.replyCount : undefined;
              item.lastReplyAt = src?.lastReplyAt ?? undefined;
            } else {
              item.name = src?.name ?? 'unknown';
            }

            item.image = src?.image ?? '';
            item.source = src;

            // Trim matched content snippets for UX
            item.matches.forEach((m) => {
              const full = (src as any)[m.field];
              if (typeof full === 'string') m.content = truncate(full, AUTOMCOMPLETE_MAX_LENGTH);
              else if (Array.isArray(full)) m.content = truncate(full.join(', '), AUTOMCOMPLETE_MAX_LENGTH);
            });

            // Extra context for members (if available)
            if (key === 'members' && typeof src?.scheduleMeetingCount === 'number') {
              item.scheduleMeetingCount = src.scheduleMeetingCount;
            }
            if (key === 'members' && typeof src?.officeHoursUrl === 'string') {
              item.officeHoursUrl = src.officeHoursUrl;
            }
            if (key === 'members' && typeof src?.availableToConnect === 'boolean') {
              item.availableToConnect = src.availableToConnect;
            }
          }
        } catch (e) {
          SearchMetrics.errors.inc({ source: hydrateSource, section: key, strict, error_type: classifyError(e) });
          throw e;
        } finally {
          hydrateEnd();
        }

        (results as any)[key] = Object.values(found);
      }

      if (totalFound === 0) {
        SearchMetrics.empty.inc({ source, section: 'all', strict });
      }

      const withForum = canReadForum ? results : this.removeForumResults(results);
      const withoutDeleted = await this.removeDeletedTeams(withForum);
      return this.redactOfficeHoursForAnonymous(withoutDeleted, isAuthenticated);
    } catch (e) {
      SearchMetrics.errors.inc({ source, section: 'all', strict, error_type: classifyError(e) });
      throw e;
    } finally {
      overallEnd();
    }
  }

  /**
   * Search forum posts only by query
   */
  async searchForumPosts(query: string, limit = 10): Promise<any[]> {
    const source: SourceType = 'posts';
    const section = 'forumThreads';
    const strict = 'false';

    SearchMetrics.requests.inc({ source, section: 'all', strict });
    const overallEnd = SearchMetrics.duration.startTimer({ source, section: 'all', strict });

    try {
      const fields = [
        'name',
        'topicTitle',
        'topicSlug',
        'topicUrl',
        'rootPost.content',
        'replies.content',
        'rootPost.author.name',
        'replies.author.name',
      ];
      const queryBody = this.buildLooseQuery(fields, query);

      // Per-section metrics
      SearchMetrics.requests.inc({ source, section, strict });
      const end = SearchMetrics.duration.startTimer({ source, section, strict });

      let res;
      try {
        res = await this.openSearchService.searchWithLimit('forum_thread', limit, {
          ...queryBody,
          sort: [{ _score: 'desc' }],
          track_total_hits: true,
        });
      } catch (e) {
        SearchMetrics.errors.inc({ source, section, strict, error_type: classifyError(e) });
        throw e;
      } finally {
        end();
      }

      const hits = res?.body?.hits?.hits ?? [];
      if (hits.length === 0) {
        SearchMetrics.empty.inc({ source, section, strict });
      }

      return hits.map((hit: any) => this.mapForumHit(hit));
    } catch (e) {
      SearchMetrics.errors.inc({ source, section: 'all', strict, error_type: classifyError(e) });
      throw e;
    } finally {
      overallEnd();
    }
  }

  private mapForumHit(hit: any) {
    const src = hit._source;
    return {
      tid: src.tid,
      cid: src.cid,
      topicTitle: src.topicTitle,
      topicSlug: src.topicSlug,
      topicUrl: src.topicUrl,
      forumLink: `${process.env.WEB_UI_BASE_URL}/forum/topics/${src.cid}/${src.tid}`,
      rootPost: {
        pid: src.rootPost.pid,
        uidAuthor: src.rootPost.uidAuthor,
        author: src.rootPost.author,
        content: src.rootPost.content,
        timestamp: src.rootPost.timestamp,
      },
      replies:
        src.replies?.map((reply: any) => ({
          pid: reply.pid,
          uidAuthor: reply.uidAuthor,
          author: reply.author,
          content: reply.content,
          timestamp: reply.timestamp,
        })) ?? [],
      replyCount: src.replyCount ?? 0,
      lastReplyAt: src.lastReplyAt,
      score: hit._score,
    };
  }

  async getForumThreadByUid(tid: string): Promise<any | null> {
    const numericTid = Number(tid);
    const res = await this.openSearchService.searchWithLimit('forum_thread', 1, {
      query: { term: { tid: Number.isFinite(numericTid) ? numericTid : tid } },
    });
    const hit = res?.body?.hits?.hits?.[0];
    return hit ? this.mapForumHit(hit) : null;
  }
}

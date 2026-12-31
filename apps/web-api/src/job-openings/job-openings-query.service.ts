import { Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { JobOpeningStatus, Prisma } from '@prisma/client';
import { omit } from 'lodash';
import {
  JOB_TEAM_TYPES,
  PAY_CURRENCY_PATTERN,
  JobsListQueryParams,
  type JobsListQuery,
  type JobTeamType,
} from 'libs/contracts/src/schema/job-opening';
import { PAY_PERIODS } from 'libs/contracts/src/schema/publishable-job';
import { PrismaService } from '../shared/prisma.service';
import { resolveLiveMemberUidByEmail } from '../shared/resolve-live-member-uid.util';
import { PL_PORTFOLIO_COMMUNITY_AFFILIATION } from '../teams/team-affiliation.constants';
import { buildJobOpeningDateWhere } from './job-opening-date.where';
import { toPublicPay } from './job-openings-public-role';
import { isInAppApplyAvailable, pinProtocolLabsThenPage } from './pin-protocol-labs-team';
import { seniorityForms, seniorityValue } from './seniority-level';

const TOP_LEVEL_FOCUS_AREAS = [
  'Digital Human Rights',
  'Economies & Governance',
  'AI & Robotics',
  'Neurotech',
  'Build Innovation Network',
];

const TOP_LEVEL_ORDER = new Map(TOP_LEVEL_FOCUS_AREAS.map((title, i) => [title, i]));

export const HIDDEN_JOB_OPENING_STATUSES: JobOpeningStatus[] = [
  JobOpeningStatus.STALE,
  JobOpeningStatus.CLOSED_DUPLICATE,
  JobOpeningStatus.CLOSED_INCORRECT_SIGNAL,
  JobOpeningStatus.CLOSED_NOT_HIRING_SIGNAL,
  JobOpeningStatus.CLOSED_ROLE_FILLED,
];

/**
 * One board group: a team's own roles (`boardGroup` null), or a source board listed under the
 * team as its own group (e.g. MetaMask under Consensys).
 */
type PagedTeamGroupRow = {
  teamUid: string;
  boardGroup: string | null;
  roleCount: number;
};

const groupKey = (teamUid: string, boardGroup: string | null) =>
  boardGroup === null ? teamUid : `${teamUid}\u0000${boardGroup}`;

type FacetOverrides = {
  dropFunction?: boolean;
  dropSeniority?: boolean;
  dropFocus?: boolean;
  dropLocation?: boolean;
  dropWorkMode?: boolean;
  dropQ?: boolean;
  dropTeamType?: boolean;
  // The whole pay filter: payMin, payCurrency and payPeriod together.
  dropPay?: boolean;
};

/**
 * A team is `portfolio` when it has the "PL Portfolio" community affiliation,
 * the same filter `members.service.ts` uses. Every other team is `network`.
 */
const PORTFOLIO_AFFILIATION_WHERE = { title: PL_PORTFOLIO_COMMUNITY_AFFILIATION };

/** A board group (a role with `boardGroup`) is always network, whatever its host team is. */
export function buildTeamTypeWhere(teamType: JobTeamType): Prisma.JobOpeningWhereInput {
  return teamType === 'portfolio'
    ? { boardGroup: null, team: { communityAffiliations: { some: PORTFOLIO_AFFILIATION_WHERE } } }
    : {
        OR: [{ boardGroup: { not: null } }, { team: { communityAffiliations: { none: PORTFOLIO_AFFILIATION_WHERE } } }],
      };
}

/**
 * The rows `toPublicPay` turns into a public pay range: all four columns set
 * and a known period. The pay facets count only these rows, so the board never
 * offers a currency or a period that no visible pay range carries.
 */
const PUBLIC_PAY_WHERE: Prisma.JobOpeningWhereInput = {
  payMin: { not: null },
  payMax: { not: null },
  payCurrency: { not: null, notIn: [''] },
  payPeriod: { in: [...PAY_PERIODS] },
};

@Injectable()
export class JobOpeningsQueryService {
  constructor(private readonly prisma: PrismaService) {}

  private buildWhere(
    query: JobsListQuery,
    overrides: FacetOverrides = {},
    savedByMemberUid?: string
  ): Prisma.JobOpeningWhereInput {
    const and: Prisma.JobOpeningWhereInput[] = [];

    // The board's Saved tab. Pushed in with the other predicates rather than
    // filtered afterwards, so the paging, the totals and every facet count
    // describe the saved set — and so the narrowing happens in Postgres against
    // SavedJobOpening_memberUid_idx. Not a facet: it survives count-overrides.
    if (savedByMemberUid) {
      and.push({ savedBy: { some: { memberUid: savedByMemberUid } } });
    }

    // Pushed into `and` rather than set alongside the returned `teamUid: { not: null }`,
    // which a second top-level key would overwrite. Not subject to a FacetOverride: the
    // team scope isn't a facet, so it must survive even when counting facets.
    if (query.teamUid) {
      // A team page lists the team's own roles; a board group under it has no team page.
      and.push({ teamUid: query.teamUid, boardGroup: null });
    }

    // Same as teamUid: not a facet, so it survives count-overrides. Used by
    // the board's `?job=` deep link to load one role without paging the list.
    if (query.jobUid) {
      and.push({ uid: query.jobUid });
    }

    if (!overrides.dropQ && query.q) {
      and.push({
        OR: [
          { roleTitle: { contains: query.q, mode: 'insensitive' } },
          { team: { name: { contains: query.q, mode: 'insensitive' } } },
        ],
      });
    }

    if (!overrides.dropFunction && query.roleCategory.length > 0) {
      and.push({ roleCategory: { in: query.roleCategory } });
    }

    if (!overrides.dropSeniority && query.seniority.length > 0) {
      and.push({ seniority: { in: seniorityForms(query.seniority) } });
    }

    if (!overrides.dropLocation && query.location.length > 0) {
      and.push({ location: { hasSome: query.location } });
    }

    if (!overrides.dropWorkMode && query.workMode.length > 0) {
      and.push({ workMode: { in: query.workMode } });
    }

    if (!overrides.dropFocus && query.focus.length > 0) {
      and.push({
        team: {
          teamFocusAreas: {
            some: {
              OR: [{ ancestorArea: { title: { in: query.focus } } }, { focusArea: { title: { in: query.focus } } }],
            },
          },
        },
      });
    }

    if (!overrides.dropTeamType && query.teamType) {
      and.push(buildTeamTypeWhere(query.teamType));
    }

    // The schema accepts all three pay parameters or none. A match needs a
    // public pay range in the same currency and period, with payMax >= payMin.
    // No currency conversion, and a role without pay never matches.
    if (!overrides.dropPay && query.payMin !== undefined && query.payCurrency && query.payPeriod) {
      and.push({
        payMin: { not: null },
        payMax: { gte: query.payMin },
        payCurrency: query.payCurrency,
        payPeriod: query.payPeriod,
      });
    }

    const dateWhere = buildJobOpeningDateWhere(query);
    if (dateWhere) {
      and.push(dateWhere);
    }

    return {
      status: { notIn: HIDDEN_JOB_OPENING_STATUSES },
      inactiveAt: null,
      teamUid: { not: null },
      ...(and.length > 0 ? { AND: and } : {}),
    };
  }

  // Public for JobOpeningsForYouService, which builds its own groups but must
  // stamp interest exactly the way the board does.
  async loadInterestStamps(
    jobUids: string[],
    viewerMemberUid?: string
  ): Promise<{ counts: Map<string, number>; viewerInterested: Set<string> }> {
    if (jobUids.length === 0) {
      return { counts: new Map(), viewerInterested: new Set() };
    }
    const [grouped, viewerRows] = await Promise.all([
      this.prisma.jobOpeningInterest.groupBy({
        by: ['jobOpeningUid'],
        where: { jobOpeningUid: { in: jobUids } },
        _count: { _all: true },
      }),
      viewerMemberUid
        ? this.prisma.jobOpeningInterest.findMany({
            where: { jobOpeningUid: { in: jobUids }, memberUid: viewerMemberUid },
            select: { jobOpeningUid: true },
          })
        : Promise.resolve([]),
    ]);
    return {
      counts: new Map(grouped.map((g) => [g.jobOpeningUid, g._count._all])),
      viewerInterested: new Set(viewerRows.map((r) => r.jobOpeningUid)),
    };
  }

  /**
   * Interest in the teams themselves rather than in their roles, stamped the
   * same way roles are so a page costs two queries, not one per team.
   */
  async loadTeamInterestStamps(
    teamUids: string[],
    viewerMemberUid?: string
  ): Promise<{ counts: Map<string, number>; viewerInterested: Set<string> }> {
    if (teamUids.length === 0) {
      return { counts: new Map(), viewerInterested: new Set() };
    }
    const [grouped, viewerRows] = await Promise.all([
      this.prisma.teamInterest.groupBy({
        by: ['teamUid'],
        where: { teamUid: { in: teamUids } },
        _count: { _all: true },
      }),
      viewerMemberUid
        ? this.prisma.teamInterest.findMany({
            where: { teamUid: { in: teamUids }, memberUid: viewerMemberUid },
            select: { teamUid: true },
          })
        : Promise.resolve([]),
    ]);
    return {
      counts: new Map(grouped.map((g) => [g.teamUid, g._count._all])),
      viewerInterested: new Set(viewerRows.map((r) => r.teamUid)),
    };
  }

  private async queryPagedTeamGroups(query: JobsListQuery, savedByMemberUid?: string) {
    const page = query.page;
    const limit = query.limit;
    const where = this.buildWhere(query, {}, savedByMemberUid);
    const groupByTeamAndBoard = this.prisma.jobOpening.groupBy as unknown as (args: {
      by: ['teamUid', 'boardGroup'];
      where: Prisma.JobOpeningWhereInput;
      _count: { _all: true };
    }) => Promise<{ teamUid: string | null; boardGroup: string | null; _count: { _all: number } }[]>;

    const [groupRows, totalRoles] = await Promise.all([
      groupByTeamAndBoard({ by: ['teamUid', 'boardGroup'], where, _count: { _all: true } }),
      this.prisma.jobOpening.count({ where }),
    ]);
    const groups = (groupRows ?? [])
      .filter((row): row is { teamUid: string; boardGroup: string | null; _count: { _all: number } } =>
        Boolean(row.teamUid)
      )
      .map((row) => ({ teamUid: row.teamUid, boardGroup: row.boardGroup ?? null, roleCount: row._count._all }));
    const totalGroups = groups.length;

    if (totalGroups === 0) {
      return {
        pageRows: [],
        totalGroups,
        totalRoles,
      };
    }

    const { sort } = query;
    let pageRows: PagedTeamGroupRow[] = [];
    if (['company_az', 'company_za'].includes(sort)) {
      const direction = sort === 'company_az' ? 1 : -1;
      const teams = await this.prisma.team.findMany({
        where: { uid: { in: [...new Set(groups.map((group) => group.teamUid))] } },
        select: { uid: true, name: true },
      });
      const teamNameByUid = new Map(teams.map((team) => [team.uid, team.name]));
      // A board group sorts by its own name, not the host team's.
      const named = groups
        .map((group) => ({ ...group, name: group.boardGroup ?? teamNameByUid.get(group.teamUid) ?? '' }))
        .sort((a, b) => {
          const byName = a.name.localeCompare(b.name) * direction;
          return byName !== 0
            ? byName
            : groupKey(a.teamUid, a.boardGroup).localeCompare(groupKey(b.teamUid, b.boardGroup));
        });
      pageRows = pinProtocolLabsThenPage(
        named.map((group) => ({ ...group, isBoardGroup: group.boardGroup !== null })),
        page,
        limit
      ).map(({ teamUid, boardGroup, roleCount }) => ({ teamUid, boardGroup, roleCount }));
    } else {
      // "newest": order groups by the recency of their job openings, using the SAME date
      // the UI displays for each role.
      const jobs = await this.prisma.jobOpening.findMany({
        where,
        select: {
          teamUid: true,
          boardGroup: true,
          postedDate: true,
          detectionDate: true,
          updatedAt: true,
          team: { select: { name: true } },
        },
      });

      const entriesByKey = new Map<
        string,
        { teamUid: string; boardGroup: string | null; name: string; dates: Date[] }
      >();
      for (const job of jobs) {
        if (!job.teamUid) continue;
        const boardGroup = job.boardGroup ?? null;
        const key = groupKey(job.teamUid, boardGroup);
        const displayDate = job.postedDate ?? job.detectionDate ?? job.updatedAt;
        const existing = entriesByKey.get(key);
        if (existing) existing.dates.push(displayDate);
        else
          entriesByKey.set(key, {
            teamUid: job.teamUid,
            boardGroup,
            name: boardGroup ?? job.team?.name ?? '',
            dates: [displayDate],
          });
      }

      const teamEntries = [...entriesByKey.values()].map((entry) => ({
        ...entry,
        isBoardGroup: entry.boardGroup !== null,
        dates: entry.dates.sort((a, b) => b.getTime() - a.getTime()),
      }));

      teamEntries.sort((a, b) => {
        const len = Math.min(a.dates.length, b.dates.length);
        for (let i = 0; i < len; i++) {
          const diff = b.dates[i].getTime() - a.dates[i].getTime();
          if (diff !== 0) return diff;
        }
        if (a.dates.length !== b.dates.length) return b.dates.length - a.dates.length;
        const byName = a.name.localeCompare(b.name);
        return byName !== 0
          ? byName
          : groupKey(a.teamUid, a.boardGroup).localeCompare(groupKey(b.teamUid, b.boardGroup));
      });

      pageRows = pinProtocolLabsThenPage(teamEntries, page, limit).map((entry) => ({
        teamUid: entry.teamUid,
        boardGroup: entry.boardGroup,
        roleCount: entry.dates.length,
      }));
    }

    return {
      pageRows,
      totalGroups,
      totalRoles,
    };
  }

  async listJobOpenings(query: JobsListQuery, viewerEmail?: string) {
    const page = query.page;
    const limit = query.limit;
    // The saved scope needs the viewer before the first query, where every other
    // caller resolves it alongside the page. Resolved here only when it is asked
    // for, so an anonymous board read still costs no member lookup.
    const savedByMemberUid = query.saved ? await this.resolveSavedScopeViewer(viewerEmail) : undefined;
    const where = this.buildWhere(query, {}, savedByMemberUid);
    const { pageRows, totalGroups, totalRoles } = await this.queryPagedTeamGroups(query, savedByMemberUid);

    if (totalGroups === 0) {
      return {
        page,
        limit,
        total: 0,
        groups: [],
        totalGroups: 0,
        totalRoles: 0,
      };
    }

    const pageTeamUids = [...new Set(pageRows.map((group) => group.teamUid))];

    if (pageTeamUids.length === 0) {
      return {
        page,
        limit,
        total: totalGroups,
        groups: [],
        totalGroups,
        totalRoles,
      };
    }

    const [pageTeams, focusRows, viewerMemberUid] = await Promise.all([
      this.prisma.team.findMany({
        where: { uid: { in: pageTeamUids } },
        select: {
          uid: true,
          name: true,
          jobReferEmail: true,
          hasInactiveLeadEmails: true,
          logo: { select: { url: true } },
          // At most one row, and only to tell portfolio from network.
          communityAffiliations: { where: PORTFOLIO_AFFILIATION_WHERE, select: { uid: true }, take: 1 },
          jobOpenings: {
            where,
            select: {
              uid: true,
              teamUid: true,
              boardGroup: true,
              roleTitle: true,
              roleCategory: true,
              seniority: true,
              location: true,
              workMode: true,
              sourceLink: true,
              descriptionHtml: true,
              postedDate: true,
              detectionDate: true,
              updatedAt: true,
              department: true,
              payMin: true,
              payMax: true,
              payCurrency: true,
              payPeriod: true,
              equityNote: true,
              managedBy: true,
            },
            orderBy: [{ uid: 'asc' }],
          },
        },
      }),
      this.prisma.teamFocusArea.findMany({
        where: { teamUid: { in: pageTeamUids } },
        select: {
          teamUid: true,
          focusAreaUid: true,
          ancestorAreaUid: true,
          focusArea: { select: { title: true } },
          ancestorArea: { select: { title: true } },
        },
      }),
      savedByMemberUid ? Promise.resolve(savedByMemberUid) : resolveLiveMemberUidByEmail(this.prisma, viewerEmail),
    ]);

    const teamByUid = new Map(pageTeams.map((team) => [team.uid, team]));

    const allRoleUids = pageTeams.flatMap((team) => team.jobOpenings.map((role) => role.uid));
    const [{ counts: interestCounts, viewerInterested }, teamStamps] = await Promise.all([
      this.loadInterestStamps(allRoleUids, viewerMemberUid),
      this.loadTeamInterestStamps(pageTeamUids, viewerMemberUid),
    ]);

    const ancestorByTeam = new Map<string, Map<string, string>>();
    const leafByTeam = new Map<string, Map<string, string>>();
    for (const row of focusRows) {
      if (!ancestorByTeam.has(row.teamUid)) ancestorByTeam.set(row.teamUid, new Map());
      if (!leafByTeam.has(row.teamUid)) leafByTeam.set(row.teamUid, new Map());
      ancestorByTeam.get(row.teamUid)?.set(row.ancestorAreaUid, row.ancestorArea.title);
      leafByTeam.get(row.teamUid)?.set(row.focusAreaUid, row.focusArea.title);
    }

    const responseGroups = pageRows
      .map((group) => {
        const team = teamByUid.get(group.teamUid);
        if (!team) return null;

        // Newest role first, by the SAME date the UI shows (postedDate ?? detectionDate
        // ?? updatedAt); uid asc is the stable tiebreak for equal dates.
        const teamRoles = team.jobOpenings
          .filter((role) => (role.boardGroup ?? null) === group.boardGroup)
          .sort((a, b) => {
            const diff =
              (b.postedDate ?? b.detectionDate ?? b.updatedAt).getTime() -
              (a.postedDate ?? a.detectionDate ?? a.updatedAt).getTime();
            return diff !== 0 ? diff : a.uid.localeCompare(b.uid);
          });
        const focusAreas = [...(ancestorByTeam.get(group.teamUid)?.values() ?? [])].sort((a, b) => a.localeCompare(b));
        const subFocusAreas = [...(leafByTeam.get(group.teamUid)?.values() ?? [])].sort((a, b) => a.localeCompare(b));
        const isBoardGroup = group.boardGroup !== null;

        return {
          // A board group keeps the host team's uid (refer and save still work) but has its own name,
          // no team-page data, Network type, no in-app apply and no team-level interest.
          team: {
            uid: team.uid,
            name: group.boardGroup ?? team.name,
            logoUrl: isBoardGroup ? null : team.logo?.url ?? null,
            teamType: (isBoardGroup || !team.communityAffiliations?.length ? 'network' : 'portfolio') as JobTeamType,
            boardGroup: group.boardGroup,
            focusAreas: isBoardGroup ? [] : focusAreas,
            subFocusAreas: isBoardGroup ? [] : subFocusAreas,
            // For signed-in people only (LAB-3818). The contract needs the key.
            jobReferEmail: (viewerEmail && team.jobReferEmail?.trim()) || null,
            inAppApplyAvailable:
              !isBoardGroup &&
              isInAppApplyAvailable({
                teamUid: team.uid,
                name: team.name,
                jobReferEmail: team.jobReferEmail,
                hasInactiveLeadEmails: team.hasInactiveLeadEmails,
              }),
            interestedInTeamCount: isBoardGroup ? 0 : teamStamps.counts.get(team.uid) ?? 0,
            viewerIsInterestedInTeam: !isBoardGroup && teamStamps.viewerInterested.has(team.uid),
          },
          totalRoles: group.roleCount || teamRoles.length,
          roles: teamRoles.map((role) => ({
            uid: role.uid,
            roleTitle: role.roleTitle,
            roleCategory: role.roleCategory,
            seniority: role.seniority,
            location: role.location,
            workMode: role.workMode,
            applyUrl: role.sourceLink,
            descriptionHtml: role.descriptionHtml ?? null,
            lastUpdated: role.updatedAt.toISOString(),
            postedDate: role.postedDate ? role.postedDate.toISOString() : null,
            detectionDate: role.detectionDate.toISOString(),
            department: role.department ?? null,
            pay: toPublicPay(role),
            equityNote: role.equityNote ?? null,
            interestedCount: interestCounts.get(role.uid) ?? 0,
            viewerIsInterested: viewerInterested.has(role.uid),
            isManual: role.managedBy === 'MANUAL',
            managedBy: role.managedBy,
          })),
        };
      })
      .filter((group): group is NonNullable<typeof group> => Boolean(group));

    return {
      page,
      limit,
      total: totalGroups,
      groups: responseGroups,
      totalGroups,
      totalRoles,
    };
  }

  async listCrawlIndex() {
    const rows = await this.prisma.jobOpening.findMany({
      where: {
        status: { notIn: HIDDEN_JOB_OPENING_STATUSES },
        inactiveAt: null,
        teamUid: { not: null },
      },
      select: { uid: true, updatedAt: true, publishedAt: true, postedDate: true, detectionDate: true },
      orderBy: { updatedAt: 'desc' },
    });
    return {
      jobs: rows.map((row) => ({
        uid: row.uid,
        updatedAt: row.updatedAt.toISOString(),
        // The sitemap's lastmod (LAB-3094). The nightly sync rewrites every row, so `updatedAt` is the sync time.
        lastModified: (row.publishedAt ?? row.postedDate ?? row.detectionDate).toISOString(),
      })),
    };
  }

  async getJobOpening(uid: string, viewerEmail?: string) {
    const result = await this.listJobOpenings(
      JobsListQueryParams.parse({ jobUid: uid, page: 1, limit: 1 }),
      viewerEmail
    );
    const group = result.groups[0];
    const role = group?.roles.find((item) => item.uid === uid);
    if (!group || !role) {
      throw new NotFoundException('Job opening not found');
    }
    return { ...group, team: omit(group.team, 'teamType'), roles: [role], totalRoles: 1 };
  }

  /**
   * Openings for a job-alert digest: rows matching the alert's filters that became
   * visible on the board after `sinceTs`. Matches on `publishedAt`, never `updatedAt`,
   * so edits and unchanged re-ingests of an already-listed row do not re-alert.
   */
  async findNewMatchesSince(query: JobsListQuery, sinceTs: Date | null) {
    const where = this.buildWhere(query);
    const sinceFilter: Prisma.JobOpeningWhereInput[] = sinceTs
      ? [{ publishedAt: { gt: sinceTs } }]
      : [{ publishedAt: { not: null } }];
    return this.prisma.jobOpening.findMany({
      where: sinceFilter.length > 0 ? { AND: [where, ...sinceFilter] } : where,
      select: {
        uid: true,
        teamUid: true,
        roleTitle: true,
        roleCategory: true,
        seniority: true,
        location: true,
        workMode: true,
        sourceLink: true,
        postedDate: true,
        detectionDate: true,
        publishedAt: true,
        updatedAt: true,
        department: true,
        payMin: true,
        payMax: true,
        payCurrency: true,
        payPeriod: true,
        equityNote: true,
        team: { select: { uid: true, name: true, logo: { select: { url: true } } } },
      },
      orderBy: { publishedAt: 'desc' },
    });
  }

  async getFilters(query: JobsListQuery, viewerEmail?: string) {
    const savedByMemberUid = query.saved ? await this.resolveSavedScopeViewer(viewerEmail) : undefined;

    const memberUid = savedByMemberUid ?? (await resolveLiveMemberUidByEmail(this.prisma, viewerEmail));

    const functionWhere = this.buildWhere(query, { dropFunction: true }, savedByMemberUid);
    const seniorityWhere = this.buildWhere(query, { dropSeniority: true }, savedByMemberUid);
    const locationWhere = this.buildWhere(query, { dropLocation: true }, savedByMemberUid);
    const workModeWhere = this.buildWhere(query, { dropWorkMode: true }, savedByMemberUid);
    const focusWhere = this.buildWhere(query, { dropFocus: true }, savedByMemberUid);
    const payWhere = this.buildWhere(query, { dropPay: true }, savedByMemberUid);

    const [
      roleCategoryCounts,
      seniorityCounts,
      locationCounts,
      workModeCounts,
      focusTree,
      savedCount,
      teamTypeCounts,
      payFacets,
    ] = await Promise.all([
      this.countByField('roleCategory', functionWhere),
      this.countSeniority(seniorityWhere),
      this.countByField('location', locationWhere),
      this.countByField('workMode', workModeWhere),
      this.buildFocusTree(focusWhere),
      this.countSaved(query, memberUid),
      this.countTeamTypes(query, savedByMemberUid),
      this.countPayFacets(payWhere),
    ]);

    return {
      roleCategory: roleCategoryCounts,
      seniority: seniorityCounts,
      location: locationCounts,
      workMode: workModeCounts,
      focus: focusTree,
      teamType: teamTypeCounts,
      payCurrency: payFacets.payCurrency,
      payPeriod: payFacets.payPeriod,
      saved: savedCount,
    };
  }

  /**
   * Both team types, always, with zero counts included. Each count keeps every
   * other filter, drops the caller's own teamType and adds that value instead.
   * Counted with a groupBy summed over teams: a relation filter cannot be a
   * groupBy key.
   */
  private async countTeamTypes(query: JobsListQuery, savedByMemberUid?: string) {
    const where = this.buildWhere(query, { dropTeamType: true }, savedByMemberUid);
    return Promise.all(
      JOB_TEAM_TYPES.map(async (teamType) => {
        const rows = await this.prisma.jobOpening.groupBy({
          by: ['teamUid'],
          where: {
            ...where,
            AND: [...((where.AND as Prisma.JobOpeningWhereInput[]) ?? []), buildTeamTypeWhere(teamType)],
          },
          _count: { _all: true },
        });
        return { value: teamType, count: rows.reduce((sum, row) => sum + (row._count?._all ?? 0), 0) };
      })
    );
  }

  /**
   * Counts on roles with a public pay range only (see PUBLIC_PAY_WHERE). One
   * groupBy over currency and period pairs. A stored currency that is not three
   * uppercase letters is left out: the filter would refuse it as a query value.
   */
  private async countPayFacets(where: Prisma.JobOpeningWhereInput) {
    const rows = await this.prisma.jobOpening.groupBy({
      by: ['payCurrency', 'payPeriod'],
      where: { ...where, ...PUBLIC_PAY_WHERE },
      _count: { _all: true },
    });
    const currencies = new Map<string, number>();
    const periods = new Map<string, number>();
    for (const row of rows) {
      if (!row.payCurrency || !PAY_CURRENCY_PATTERN.test(row.payCurrency) || !row.payPeriod) continue;
      const count = row._count?._all ?? 0;
      currencies.set(row.payCurrency, (currencies.get(row.payCurrency) ?? 0) + count);
      periods.set(row.payPeriod, (periods.get(row.payPeriod) ?? 0) + count);
    }
    const toFacet = (counts: Map<string, number>) =>
      [...counts.entries()].map(([value, count]) => ({ value, count })).sort((a, b) => a.value.localeCompare(b.value));
    return { payCurrency: toFacet(currencies), payPeriod: toFacet(periods) };
  }

  private async countSaved(query: JobsListQuery, memberUid?: string): Promise<number | undefined> {
    if (!memberUid) {
      return undefined;
    }

    return this.prisma.jobOpening.count({ where: this.buildWhere(query, {}, memberUid) });
  }

  /**
   * Strict, unlike the tolerant resolve every other viewer-aware read uses: a
   * saved scope with no viewer is a refusal, because widening it to the whole
   * board or answering an empty list would both make a signed-out Saved tab
   * indistinguishable from an empty one.
   */
  private async resolveSavedScopeViewer(viewerEmail?: string): Promise<string> {
    const memberUid = await resolveLiveMemberUidByEmail(this.prisma, viewerEmail);
    if (!memberUid) {
      throw new UnauthorizedException('Authenticated member required for the saved scope');
    }
    return memberUid;
  }

  /** One option per level: its count has the roles with the short label too, as the filter does. */
  private async countSeniority(where: Prisma.JobOpeningWhereInput) {
    const counts = new Map<string, number>();
    for (const row of await this.countByField('seniority', where, (value) => value !== 'Unknown')) {
      const value = seniorityValue(row.value);
      counts.set(value, (counts.get(value) ?? 0) + row.count);
    }
    return [...counts].map(([value, count]) => ({ value, count })).sort((a, b) => a.value.localeCompare(b.value));
  }

  private async countByField(
    field: 'roleCategory' | 'seniority' | 'location' | 'workMode',
    where: Prisma.JobOpeningWhereInput,
    include?: (value: string) => boolean
  ) {
    // For location array field, use special handling to unnest and count
    if (field === 'location') {
      return this.countLocationArray(where, include);
    }

    const scopedWhere: Prisma.JobOpeningWhereInput = { ...where, [field]: { not: null } };
    const rows = await this.prisma.jobOpening.groupBy({
      by: [field],
      where: scopedWhere,
      _count: { _all: true },
    });

    return rows
      .map((row) => {
        const value =
          field === 'roleCategory' ? row.roleCategory : field === 'seniority' ? row.seniority : row.workMode;
        return {
          value,
          count: row._count?._all ?? 0,
        };
      })
      .filter((row): row is { value: string; count: number } => Boolean(row.value))
      .filter((row) => (include ? include(row.value) : true))
      .sort((a, b) => a.value.localeCompare(b.value));
  }

  private async countLocationArray(where: Prisma.JobOpeningWhereInput, include?: (value: string) => boolean) {
    // Get all matching job IDs with non-empty location arrays
    const jobs = await this.prisma.jobOpening.findMany({
      where: {
        ...where,
        location: { isEmpty: false },
      },
      select: {
        location: true,
      },
    });

    // Count occurrences of each location value across all arrays
    const counts = new Map<string, number>();
    for (const job of jobs) {
      for (const loc of job.location) {
        counts.set(loc, (counts.get(loc) ?? 0) + 1);
      }
    }

    // Convert to array, apply include filter, and sort
    return [...counts.entries()]
      .map(([value, count]) => ({ value, count }))
      .filter((row) => (include ? include(row.value) : true))
      .sort((a, b) => a.value.localeCompare(b.value));
  }

  private async buildFocusTree(where: Prisma.JobOpeningWhereInput) {
    const rowsByTeam = await this.prisma.jobOpening.groupBy({
      by: ['teamUid'],
      where: { ...where, teamUid: { not: null } },
      _count: { _all: true },
    });

    const jobsByTeam = new Map<string, number>();
    for (const row of rowsByTeam) {
      if (!row.teamUid) continue;
      jobsByTeam.set(row.teamUid, row._count._all);
    }

    if (jobsByTeam.size === 0) return [];

    const teamUids = [...jobsByTeam.keys()];

    const [allFocusAreas, teamFocusRows] = await Promise.all([
      this.prisma.focusArea.findMany({
        select: { uid: true, title: true, parentUid: true },
      }),
      this.prisma.teamFocusArea.findMany({
        where: { teamUid: { in: teamUids } },
        select: {
          teamUid: true,
          focusAreaUid: true,
          focusArea: { select: { title: true } },
        },
      }),
    ]);

    const focusAreaByUid = new Map<string, { uid: string; title: string; parentUid: string | null }>();
    for (const fa of allFocusAreas) {
      focusAreaByUid.set(fa.uid, fa);
    }

    const resolveTopLevel = (leafUid: string): string | null => {
      let currentUid: string | null = leafUid;
      const visited = new Set<string>();

      while (currentUid && !visited.has(currentUid)) {
        visited.add(currentUid);
        const node = focusAreaByUid.get(currentUid);
        if (!node) break;

        if (TOP_LEVEL_ORDER.has(node.title)) {
          return node.title;
        }
        currentUid = node.parentUid;
      }
      return null;
    };

    const topLevelCount = new Map<string, number>();
    const childrenByTopLevel = new Map<string, Map<string, number>>();
    const seenTeamLeaf = new Set<string>();

    for (const row of teamFocusRows) {
      const delta = jobsByTeam.get(row.teamUid) ?? 0;
      const leafUid = row.focusAreaUid;
      const leafTitle = row.focusArea.title;

      const topLevel = resolveTopLevel(leafUid);
      if (!topLevel) continue;

      const teamLeafKey = `${row.teamUid}::${leafUid}`;
      if (seenTeamLeaf.has(teamLeafKey)) continue;
      seenTeamLeaf.add(teamLeafKey);

      topLevelCount.set(topLevel, (topLevelCount.get(topLevel) ?? 0) + delta);

      if (leafTitle === topLevel) continue;

      let leafMap = childrenByTopLevel.get(topLevel);
      if (!leafMap) {
        leafMap = new Map();
        childrenByTopLevel.set(topLevel, leafMap);
      }
      leafMap.set(leafTitle, (leafMap.get(leafTitle) ?? 0) + delta);
    }

    const result = TOP_LEVEL_FOCUS_AREAS.map((topLevel) => {
      const leafMap = childrenByTopLevel.get(topLevel);
      const children = leafMap
        ? [...leafMap.entries()]
            .map(([value, count]) => ({ value, count }))
            .sort((a, b) => a.value.localeCompare(b.value))
        : [];

      return {
        value: topLevel,
        count: topLevelCount.get(topLevel) ?? 0,
        children,
      };
    });

    return result.filter((item) => item.count > 0);
  }
}

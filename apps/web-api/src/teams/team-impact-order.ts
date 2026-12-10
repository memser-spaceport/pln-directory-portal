import { MemberApprovalState, Prisma } from '@prisma/client';
import { PrismaService } from '../shared/prisma.service';
import { PL_PORTFOLIO_COMMUNITY_AFFILIATION } from './team-affiliation.constants';
import { HIDDEN_JOB_OPENING_STATUSES } from '../job-openings/job-openings-query.service';
import { DAY_IN_MS } from '../constants/time';
import {
  TEAM_IMPACT_EVENT_WINDOW_DAYS,
  TEAM_IMPACT_NEWS_WINDOW_DAYS,
  TEAM_IMPACT_WEIGHTS,
} from './team-impact.constants';
import { attendedEventsSql } from '../pl-events/attended-events-sql';

interface Input {
  prisma: Pick<PrismaService, '$queryRaw'>;
  uids: string[];
  skip: number;
  take: number;
  now: Date;
}

/** One page of `uids` in impact order: PL Portfolio teams first, then score, name and uid. */
export async function teamImpactOrder(input: Input): Promise<string[]> {
  const { prisma, uids, skip, take, now } = input;
  if (uids.length === 0) {
    return [];
  }
  const rows = await prisma.$queryRaw<{ uid: string }[]>`
    WITH ${teamFactsSql({ uids, now })}
    SELECT t.uid FROM team_facts t
    ORDER BY t.is_portfolio DESC, ${scoreSql()} DESC, t.name ASC, t.uid ASC
    OFFSET ${skip} LIMIT ${take}
  `;
  return rows.map((row) => row.uid);
}

interface FactsInput {
  uids: string[];
  now: Date;
}

// Every item is aggregated once for the whole set and LEFT JOINed, so no subquery runs per team.
function teamFactsSql(input: FactsInput) {
  const { uids } = input;
  return Prisma.sql`
    team_base AS (SELECT t.id, t.uid, t.name FROM "Team" t WHERE t.uid = ANY(${uids}::text[])),
    portfolio AS (${portfolioSql()}),
    maintained AS (${maintainedProjectsSql(uids)}),
    helped AS (${helpedProjectsSql()}),
    recent_events AS (${recentEventsSql(input)}),
    recent_news AS (${recentNewsSql(input)}),
    listed_members AS (${listedMembersSql(input)}),
    open_jobs AS (${openJobsSql(uids)}),
    team_facts AS (
      SELECT
        tb.uid,
        tb.name,
        (pf.team_uid IS NOT NULL) AS is_portfolio,
        COALESCE(mp.n, 0) AS maintained_projects,
        COALESCE(hp.n, 0) AS helped_projects,
        COALESCE(ev.n, 0) AS recent_events,
        COALESCE(nw.n, 0) AS recent_news,
        COALESCE(lm.n, 0) AS listed_members,
        COALESCE(oj.n, 0) AS open_jobs
      FROM team_base tb
      LEFT JOIN portfolio pf ON pf.team_uid = tb.uid
      LEFT JOIN maintained mp ON mp.team_uid = tb.uid
      LEFT JOIN helped hp ON hp.team_uid = tb.uid
      LEFT JOIN recent_events ev ON ev.team_uid = tb.uid
      LEFT JOIN recent_news nw ON nw.team_uid = tb.uid
      LEFT JOIN listed_members lm ON lm.team_uid = tb.uid
      LEFT JOIN open_jobs oj ON oj.team_uid = tb.uid
    )
  `;
}

function portfolioSql() {
  return Prisma.sql`
    SELECT DISTINCT tb.uid AS team_uid
    FROM team_base tb
    JOIN "_CommunityAffiliationToTeam" cat ON cat."B" = tb.id
    JOIN "CommunityAffiliation" ca ON ca.id = cat."A"
    WHERE ca.title = ${PL_PORTFOLIO_COMMUNITY_AFFILIATION}
  `;
}

function maintainedProjectsSql(uids: string[]) {
  return Prisma.sql`
    SELECT p."maintainingTeamUid" AS team_uid, COUNT(DISTINCT p.uid) AS n
    FROM "Project" p
    WHERE p."maintainingTeamUid" = ANY(${uids}::text[]) AND p."isDeleted" = false
    GROUP BY p."maintainingTeamUid"
  `;
}

function helpedProjectsSql() {
  return Prisma.sql`
    SELECT tb.uid AS team_uid, COUNT(DISTINCT p.uid) AS n
    FROM team_base tb
    JOIN "_contributingTeams" ct ON ct."B" = tb.id
    JOIN "Project" p ON p.id = ct."A"
    WHERE p."isDeleted" = false AND p."maintainingTeamUid" IS DISTINCT FROM tb.uid
    GROUP BY tb.uid
  `;
}

// `PLEvent.startDate` and `TeamNewsItem.eventDate` are `timestamp` without zone holding UTC; an ISO string cast to
// `timestamp` keeps the UTC wall time whatever the session time zone is.
function windowSql(input: { now: Date; days: number }) {
  const { now, days } = input;
  const start = new Date(now.getTime() - days * DAY_IN_MS);
  return Prisma.sql`${start.toISOString()}::timestamp AND ${now.toISOString()}::timestamp`;
}

function recentEventsSql(input: FactsInput) {
  const { uids, now } = input;
  return Prisma.sql`
    SELECT a.owner_uid AS team_uid, COUNT(DISTINCT a.unit) AS n
    FROM (${attendedEventsSql({ guestColumn: 'teamUid', uids })}) a
    WHERE a.start_date BETWEEN ${windowSql({ now, days: TEAM_IMPACT_EVENT_WINDOW_DAYS })}
    GROUP BY a.owner_uid
  `;
}

// The team's own news feed hides no items, so every item in the window counts.
function recentNewsSql(input: FactsInput) {
  const { uids, now } = input;
  return Prisma.sql`
    SELECT n."teamUid" AS team_uid, COUNT(*) AS n
    FROM "TeamNewsItem" n
    WHERE n."teamUid" = ANY(${uids}::text[])
      AND n."eventDate" BETWEEN ${windowSql({ now, days: TEAM_IMPACT_NEWS_WINDOW_DAYS })}
    GROUP BY n."teamUid"
  `;
}

// The SQL form of `directoryListedMemberWhere()`: change one, change the other. Only current roles count: no end
// date, or one that has not passed (as the digest's team check in `members.service.ts`).
function listedMembersSql(input: FactsInput) {
  const { uids, now } = input;
  return Prisma.sql`
    SELECT tmr."teamUid" AS team_uid, COUNT(DISTINCT tmr."memberUid") AS n
    FROM "TeamMemberRole" tmr
    JOIN "MemberApproval" ma ON ma."memberUid" = tmr."memberUid"
    WHERE tmr."teamUid" = ANY(${uids}::text[])
      AND ma.state::text = ${MemberApprovalState.APPROVED}
      AND (tmr."endDate" IS NULL OR tmr."endDate" >= ${now.toISOString()}::timestamp)
    GROUP BY tmr."teamUid"
  `;
}

function openJobsSql(uids: string[]) {
  return Prisma.sql`
    SELECT j."teamUid" AS team_uid, COUNT(*) AS n
    FROM "JobOpening" j
    WHERE j."teamUid" = ANY(${uids}::text[])
      AND j."boardGroup" IS NULL
      AND j.status::text <> ALL(${HIDDEN_JOB_OPENING_STATUSES}::text[])
    GROUP BY j."teamUid"
  `;
}

function scoreSql() {
  const { maintainedProjects, helpedProjects, recentEvents, recentNews, listedMembers, openJobs } = TEAM_IMPACT_WEIGHTS;
  return Prisma.sql`(
    LEAST(t.maintained_projects, ${maintainedProjects.cap}::int) * ${maintainedProjects.points}::int
    + LEAST(t.helped_projects, ${helpedProjects.cap}::int) * ${helpedProjects.points}::int
    + LEAST(t.recent_events, ${recentEvents.cap}::int) * ${recentEvents.points}::int
    + LEAST(t.recent_news, ${recentNews.cap}::int) * ${recentNews.points}::int
    + LEAST(t.listed_members, ${listedMembers.cap}::int) * ${listedMembers.points}::int
    + LEAST(t.open_jobs, ${openJobs.cap}::int) * ${openJobs.points}::int
  )`;
}

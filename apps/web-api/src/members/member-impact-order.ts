import { Prisma } from '@prisma/client';
import { PrismaService } from '../shared/prisma.service';
import { visiblePLEventSql } from '../pl-events/pl-event-visibility';
import { PL_PORTFOLIO_COMMUNITY_AFFILIATION } from '../teams/team-affiliation.constants';
import { PUBLICLY_HIDDEN_TEAM_ACCESS_LEVEL } from '../teams/team-public-visibility';
import { MEMBER_IMPACT_EVENT_WINDOW_DAYS, MEMBER_IMPACT_WEIGHTS } from './member-impact.constants';

const DAY_IN_MS = 24 * 60 * 60 * 1000;

interface Input {
  prisma: Pick<PrismaService, '$queryRaw'>;
  uids: string[];
  skip: number;
  take: number;
  now: Date;
}

/** One page of `uids` in impact order: portfolio main team first, then score, last activity, name and uid. */
export async function memberImpactOrder(input: Input): Promise<string[]> {
  const { prisma, uids, skip, take, now } = input;
  if (uids.length === 0) {
    return [];
  }
  const windowStart = new Date(now.getTime() - MEMBER_IMPACT_EVENT_WINDOW_DAYS * DAY_IN_MS);
  const rows = await prisma.$queryRaw<{ uid: string }[]>`
    WITH ${memberFactsSql({ uids, now, windowStart })}
    SELECT m.uid FROM member_facts m
    ORDER BY
      m.is_portfolio DESC,
      ${scoreSql()} DESC,
      GREATEST(m.last_meeting_at, m.last_event_at, m.updated_at) DESC NULLS LAST,
      m.name ASC,
      m.uid ASC
    OFFSET ${skip} LIMIT ${take}
  `;
  return rows.map((row) => row.uid);
}

interface FactsInput {
  uids: string[];
  now: Date;
  windowStart: Date;
}

function memberFactsSql(input: FactsInput) {
  const { uids } = input;
  return Prisma.sql`
    event_attendance AS (${eventAttendanceSql(input)}),
    project_counts AS (${projectCountsSql(uids)}),
    member_facts AS (
      SELECT
        m.uid,
        m.name,
        m."updatedAt" AS updated_at,
        m."scheduleMeetingCount" AS office_hours_held,
        (COALESCE(TRIM(m."officeHours"), '') <> '') AS office_hours_open,
        ${portfolioMainTeamSql()} AS is_portfolio,
        ${teamLeadSql()} AS is_team_lead,
        COALESCE(pj.projects, 0) AS projects,
        COALESCE(ea.recent_events, 0) AS recent_events,
        ea.last_event_at,
        (
          SELECT MAX(mi."createdAt") FROM "MemberInteraction" mi
          WHERE mi."targetMemberUid" = m.uid AND mi.type = 'SCHEDULE_MEETING'
        ) AS last_meeting_at
      FROM "Member" m
      LEFT JOIN event_attendance ea ON ea.member_uid = m.uid
      LEFT JOIN project_counts pj ON pj.member_uid = m.uid
      WHERE m.uid = ANY(${uids}::text[])
    )
  `;
}

// `PLEvent.startDate` is `timestamp` without zone holding UTC; an ISO string cast to `timestamp` keeps the UTC wall
// time whatever the session time zone is.
function eventAttendanceSql(input: FactsInput) {
  const { uids, now, windowStart } = input;
  const nowSql = Prisma.sql`${now.toISOString()}::timestamp`;
  const windowStartSql = Prisma.sql`${windowStart.toISOString()}::timestamp`;
  return Prisma.sql`
    SELECT
      a.member_uid,
      COUNT(DISTINCT a.unit) FILTER (WHERE a.start_date BETWEEN ${windowStartSql} AND ${nowSql}) AS recent_events,
      MAX(a.start_date) FILTER (WHERE a.start_date <= ${nowSql}) AS last_event_at
    FROM (${attendedEventsSql(uids)}) a
    GROUP BY a.member_uid
  `;
}

function projectCountsSql(uids: string[]) {
  return Prisma.sql`
    SELECT pc."memberUid" AS member_uid, COUNT(DISTINCT pc."projectUid") AS projects
    FROM "ProjectContribution" pc
    JOIN "Project" p ON p.uid = pc."projectUid"
    WHERE pc."memberUid" = ANY(${uids}::text[]) AND p."isDeleted" = false
    GROUP BY pc."memberUid"
  `;
}

// A guest row names one event, or only a location (the whole gathering). A location-only row counts once per
// location, dated by that location's events, unless the member also has an event row there (as in `fetchAttendees`).
function attendedEventsSql(uids: string[]) {
  return Prisma.sql`
    SELECT g."memberUid" AS member_uid, g."eventUid" AS unit, e."startDate" AS start_date
    FROM "PLEventGuest" g
    JOIN "PLEvent" e ON e.uid = g."eventUid"
    WHERE g."memberUid" = ANY(${uids}::text[]) AND ${Prisma.raw(visiblePLEventSql('e'))}
    UNION ALL
    SELECT g."memberUid", 'location:' || g."locationUid", e."startDate"
    FROM "PLEventGuest" g
    JOIN "PLEvent" e ON e."locationUid" = g."locationUid"
    WHERE g."memberUid" = ANY(${uids}::text[])
      AND g."eventUid" IS NULL
      AND ${Prisma.raw(visiblePLEventSql('e'))}
      AND NOT EXISTS (
        SELECT 1 FROM "PLEventGuest" g2
        WHERE g2."memberUid" = g."memberUid" AND g2."locationUid" = g."locationUid" AND g2."eventUid" IS NOT NULL
      )
  `;
}

function portfolioMainTeamSql() {
  return Prisma.sql`EXISTS (
    SELECT 1 FROM "TeamMemberRole" tmr
    JOIN "Team" t ON t.uid = tmr."teamUid"
    JOIN "_CommunityAffiliationToTeam" cat ON cat."B" = t.id
    JOIN "CommunityAffiliation" ca ON ca.id = cat."A"
    WHERE tmr."memberUid" = m.uid
      AND tmr."mainTeam" = true
      AND t."accessLevel" IS DISTINCT FROM ${PUBLICLY_HIDDEN_TEAM_ACCESS_LEVEL}
      AND ca.title = ${PL_PORTFOLIO_COMMUNITY_AFFILIATION}
  )`;
}

function teamLeadSql() {
  return Prisma.sql`EXISTS (
    SELECT 1 FROM "TeamMemberRole" tmr
    JOIN "Team" t ON t.uid = tmr."teamUid"
    WHERE tmr."memberUid" = m.uid
      AND tmr."teamLead" = true
      AND t."accessLevel" IS DISTINCT FROM ${PUBLICLY_HIDDEN_TEAM_ACCESS_LEVEL}
  )`;
}

function scoreSql() {
  const { officeHoursHeld, projects, recentEvents, teamLead, officeHoursOpen } = MEMBER_IMPACT_WEIGHTS;
  return Prisma.sql`(
    LEAST(m.office_hours_held, ${officeHoursHeld.cap}::int) * ${officeHoursHeld.points}::int
    + LEAST(m.projects, ${projects.cap}::int) * ${projects.points}::int
    + LEAST(m.recent_events, ${recentEvents.cap}::int) * ${recentEvents.points}::int
    + (CASE WHEN m.is_team_lead THEN ${teamLead.points}::int ELSE 0 END)
    + (CASE WHEN m.office_hours_open THEN ${officeHoursOpen.points}::int ELSE 0 END)
  )`;
}

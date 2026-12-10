import { Prisma } from '@prisma/client';
import { teamImpactOrder } from './team-impact-order';
import { PL_PORTFOLIO_COMMUNITY_AFFILIATION } from './team-affiliation.constants';
import { HIDDEN_JOB_OPENING_STATUSES } from '../job-openings/job-openings-query.service';

const NOW = new Date('2026-12-10T12:00:00.000Z');
const UIDS = ['team-a', 'team-b'];

// The statement with every parameter written in place, whitespace collapsed, so the test reads it like SQL.
function renderSql(call: unknown[]) {
  const [strings, ...values] = call as [TemplateStringsArray, ...unknown[]];
  const sql = Prisma.sql(strings, ...values);
  const inlined = sql.text.replace(/\$(\d+)/g, (_, index) => {
    const value = sql.values[Number(index) - 1];
    return Array.isArray(value) ? `ARRAY[${value.map((item) => `'${item}'`).join(',')}]` : `'${value}'`;
  });
  return inlined.replace(/\s+/g, ' ');
}

describe('teamImpactOrder', () => {
  const run = async (input: Partial<Parameters<typeof teamImpactOrder>[0]> = {}) => {
    const $queryRaw = jest.fn(async () => [{ uid: 'team-b' }, { uid: 'team-a' }]);
    const uids = await teamImpactOrder({
      prisma: { $queryRaw } as any,
      uids: UIDS,
      skip: 0,
      take: 20,
      now: NOW,
      ...input,
    });
    return { uids, $queryRaw, sql: $queryRaw.mock.calls.length ? renderSql($queryRaw.mock.calls[0]) : '' };
  };

  it('returns the uids in the order the query gives', async () => {
    const { uids } = await run();
    expect(uids).toEqual(['team-b', 'team-a']);
  });

  it('does not query for an empty set', async () => {
    const { uids, $queryRaw } = await run({ uids: [] });
    expect(uids).toEqual([]);
    expect($queryRaw).not.toHaveBeenCalled();
  });

  it.each([
    ['projects it maintains: 4 each, up to 5', "LEAST(t.maintained_projects, '5'::int) * '4'::int"],
    ['projects it helps with: 2 each, up to 5', "LEAST(t.helped_projects, '5'::int) * '2'::int"],
    ['events in the last year: 2 each, up to 10', "LEAST(t.recent_events, '10'::int) * '2'::int"],
    ['news in the last 30 days: 3 each, up to 4', "LEAST(t.recent_news, '4'::int) * '3'::int"],
    ['members on the Directory: 1 each, up to 20', "LEAST(t.listed_members, '20'::int) * '1'::int"],
    ['open jobs: 1 each, up to 5', "LEAST(t.open_jobs, '5'::int) * '1'::int"],
  ])('scores %s', async (_, term) => {
    const { sql } = await run();
    expect(sql).toContain(term);
  });

  it('orders by portfolio group, score, name and uid, then pages, never by priority', async () => {
    const { sql } = await run({ skip: 40, take: 20 });
    const orderBy = sql.slice(sql.indexOf('ORDER BY'));
    const keys = ['t.is_portfolio DESC', 'LEAST(t.maintained_projects', ') DESC, t.name ASC', 't.uid ASC'];
    const positions = keys.map((key) => orderBy.indexOf(key));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(orderBy).toContain("OFFSET '40' LIMIT '20'");
    expect(sql).not.toMatch(/priority|tier/i);
  });

  it('puts a team first when it has the PL Portfolio affiliation', async () => {
    const { sql } = await run();
    expect(sql).toContain(`ca.title = '${PL_PORTFOLIO_COMMUNITY_AFFILIATION}'`);
    expect(sql).toContain('(pf.team_uid IS NOT NULL) AS is_portfolio');
  });

  it('counts maintained projects that are not deleted', async () => {
    const { sql } = await run();
    expect(sql).toContain(
      `WHERE p."maintainingTeamUid" = ANY(ARRAY['team-a','team-b']::text[]) AND p."isDeleted" = false`
    );
  });

  it('counts projects it helps with, not deleted and not maintained by the team', async () => {
    const { sql } = await run();
    expect(sql).toContain('JOIN "_contributingTeams" ct ON ct."B" = tb.id');
    expect(sql).toContain('p."isDeleted" = false AND p."maintainingTeamUid" IS DISTINCT FROM tb.uid');
  });

  it('counts team guest events from the last 365 days up to now, approved and not deleted', async () => {
    const { sql } = await run();
    expect(sql).toContain('g."teamUid" = ANY(');
    expect(sql).toContain(
      "a.start_date BETWEEN '2025-12-10T12:00:00.000Z'::timestamp AND '2026-12-10T12:00:00.000Z'::timestamp"
    );
    expect(sql).toContain(`e."status" = 'APPROVED' AND e."isDeleted" = false`);
    expect(sql).toContain('g2."teamUid" = g."teamUid" AND g2."locationUid" = g."locationUid"');
  });

  it('counts news dated in the last 30 days up to now', async () => {
    const { sql } = await run();
    expect(sql).toContain(
      `n."eventDate" BETWEEN '2026-11-10T12:00:00.000Z'::timestamp AND '2026-12-10T12:00:00.000Z'::timestamp`
    );
  });

  it('counts only members the Directory lists', async () => {
    const { sql } = await run();
    expect(sql).toContain(`COUNT(DISTINCT tmr."memberUid")`);
    expect(sql).toContain(`ma.state::text = 'APPROVED'`);
  });

  it('leaves out a member whose role on the team ended before now', async () => {
    const { sql } = await run();
    expect(sql).toContain(`(tmr."endDate" IS NULL OR tmr."endDate" >= '2026-12-10T12:00:00.000Z'::timestamp)`);
  });

  it('counts the team’s own roles in the statuses the job board shows', async () => {
    const { sql } = await run();
    expect(sql).toContain('j."boardGroup" IS NULL');
    expect(sql).toContain(
      `j.status::text <> ALL(ARRAY[${HIDDEN_JOB_OPENING_STATUSES.map((status) => `'${status}'`).join(',')}]::text[])`
    );
  });

  it('aggregates each item once for the set, with no per-team subquery', async () => {
    const { sql } = await run();
    const facts = sql.slice(sql.indexOf('team_facts AS ('), sql.indexOf('SELECT t.uid FROM team_facts'));
    expect(facts).not.toContain('SELECT 1');
    expect(facts.match(/LEFT JOIN/g)).toHaveLength(7);
  });

  it('passes the team uids as a parameter, not as SQL text', async () => {
    const uid = 'x\'; DROP TABLE "Team"; --';
    const { $queryRaw } = await run({ uids: [uid] });
    const [strings, ...values] = $queryRaw.mock.calls[0] as unknown as [TemplateStringsArray, ...unknown[]];
    const sql = Prisma.sql(strings, ...values);
    expect(sql.text).not.toContain('DROP TABLE');
    expect(sql.values).toContainEqual([uid]);
  });
});

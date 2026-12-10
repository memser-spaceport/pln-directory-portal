import { Prisma } from '@prisma/client';
import { memberImpactOrder } from './member-impact-order';
import { PL_PORTFOLIO_COMMUNITY_AFFILIATION } from '../teams/team-affiliation.constants';

const NOW = new Date('2026-12-10T12:00:00.000Z');
const UIDS = ['uid-a', 'uid-b'];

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

describe('memberImpactOrder', () => {
  const run = async (input: Partial<Parameters<typeof memberImpactOrder>[0]> = {}) => {
    const $queryRaw = jest.fn(async () => [{ uid: 'uid-b' }, { uid: 'uid-a' }]);
    const uids = await memberImpactOrder({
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
    expect(uids).toEqual(['uid-b', 'uid-a']);
  });

  it('does not query for an empty set', async () => {
    const { uids, $queryRaw } = await run({ uids: [] });
    expect(uids).toEqual([]);
    expect($queryRaw).not.toHaveBeenCalled();
  });

  it.each([
    ['office hours held: 2 each, up to 10', "LEAST(m.office_hours_held, '10'::int) * '2'::int"],
    ['projects: 3 each, up to 5', "LEAST(m.projects, '5'::int) * '3'::int"],
    ['events in the last year: 1 each, up to 10', "LEAST(m.recent_events, '10'::int) * '1'::int"],
    ['team lead: 4 once', "CASE WHEN m.is_team_lead THEN '4'::int ELSE 0 END"],
    ['office hours open: 2 once', "CASE WHEN m.office_hours_open THEN '2'::int ELSE 0 END"],
  ])('scores %s', async (_, term) => {
    const { sql } = await run();
    expect(sql).toContain(term);
  });

  it('orders by portfolio group, score, last activity, name and uid, then pages', async () => {
    const { sql } = await run({ skip: 40, take: 20 });
    const orderBy = sql.slice(sql.indexOf('ORDER BY'));
    const keys = [
      'm.is_portfolio DESC',
      'LEAST(m.office_hours_held',
      ') DESC, GREATEST(',
      'DESC NULLS LAST',
      'm.name ASC',
      'm.uid ASC',
    ];
    const positions = keys.map((key) => orderBy.indexOf(key));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(orderBy).toContain("OFFSET '40' LIMIT '20'");
  });

  it('puts a member first only when their visible main team is in the PL Portfolio', async () => {
    const { sql } = await run();
    expect(sql).toContain('tmr."mainTeam" = true');
    expect(sql).toContain(`ca.title = '${PL_PORTFOLIO_COMMUNITY_AFFILIATION}'`);
    expect(sql).toContain(`t."accessLevel" IS DISTINCT FROM 'L0'`);
  });

  it('counts events from the last 365 days up to now, approved and not deleted', async () => {
    const { sql } = await run();
    expect(sql).toContain("BETWEEN '2025-12-10T12:00:00.000Z'::timestamp AND '2026-12-10T12:00:00.000Z'::timestamp");
    expect(sql).toContain(`e."status" = 'APPROVED' AND e."isDeleted" = false`);
  });

  it('takes last activity from the latest meeting booked with the member, attended event and profile update', async () => {
    const { sql } = await run();
    expect(sql).toContain('GREATEST(m.last_meeting_at, m.last_event_at, m.updated_at)');
    expect(sql).toContain(`mi."targetMemberUid" = m.uid AND mi.type = 'SCHEDULE_MEETING'`);
  });

  it('passes the member uids as a parameter, not as SQL text', async () => {
    const uid = 'x\'; DROP TABLE "Member"; --';
    const { $queryRaw } = await run({ uids: [uid] });
    const [strings, ...values] = $queryRaw.mock.calls[0] as unknown as [TemplateStringsArray, ...unknown[]];
    const sql = Prisma.sql(strings, ...values);
    expect(sql.text).not.toContain('DROP TABLE');
    expect(sql.values).toContainEqual([uid]);
  });
});

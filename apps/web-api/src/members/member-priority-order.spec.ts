import { Prisma } from '@prisma/client';
import { memberPriorityOrder } from './member-priority-order';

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

describe('memberPriorityOrder', () => {
  const run = async (input: Partial<Parameters<typeof memberPriorityOrder>[0]> = {}) => {
    const $queryRaw = jest.fn(async () => [{ uid: 'uid-b' }, { uid: 'uid-a' }]);
    const uids = await memberPriorityOrder({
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

  it('orders by main team priority with no priority or no main team last, then name and uid, then pages', async () => {
    const { sql } = await run({ skip: 40, take: 20 });
    expect(sql).toContain("ORDER BY mt.priority ASC NULLS LAST, m.name ASC, m.uid ASC OFFSET '40' LIMIT '20'");
  });

  it('keeps members without a current main team in the set', async () => {
    const { sql } = await run();
    expect(sql).toContain('FROM "Member" m LEFT JOIN main_team mt ON mt.member_uid = m.uid');
    expect(sql).toContain(`WHERE m.uid = ANY(ARRAY['uid-a','uid-b']::text[])`);
  });

  it('takes the priority from main team roles that have not ended', async () => {
    const { sql } = await run();
    expect(sql).toContain('tmr."mainTeam" = true');
    expect(sql).toContain(`(tmr."endDate" IS NULL OR tmr."endDate" >= '2026-12-10T12:00:00.000Z'::timestamp)`);
  });

  it('ignores a main team the list hides (L0 or inactive)', async () => {
    const { sql } = await run();
    expect(sql).toContain(`t."accessLevel" IS DISTINCT FROM 'L0'`);
    expect(sql).toContain(`t.status <> 'INACTIVE'::"TeamStatus"`);
  });

  it('gives one priority per member, the lowest, should a member have two current main teams', async () => {
    const { sql } = await run();
    expect(sql).toContain('MIN(t.priority) AS priority');
    expect(sql).toContain('GROUP BY tmr."memberUid"');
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

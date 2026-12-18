import { ViewedTeamEmailService, t2ViewDays } from './viewed-team-email.service';

const NOW = new Date('2026-12-17T09:00:00Z');

async function query(viewerUids: string[] | null = null, now = NOW) {
  const $queryRaw = jest.fn(async (..._args: unknown[]) => []);
  await new ViewedTeamEmailService({ $queryRaw } as never).viewRows(viewerUids, now);
  const [strings, ...values] = $queryRaw.mock.calls[0] as [string[], ...unknown[]];
  const sql = strings.join('?').replace(/\s+/g, ' ');
  /** The values bound right after a piece of SQL that ends with `text`. */
  const after = (text: string) => values.filter((_value, index) => strings[index].replace(/\s+/g, ' ').endsWith(text));
  return { sql, values, after };
}

describe('ViewedTeamEmailService (LAB-3625)', () => {
  it('counts views from the 30th UTC date before the run, and holds back on today and the 6 dates before', () => {
    expect(t2ViewDays(NOW)).toEqual({ from: '2026-11-17', quietFrom: '2026-12-11' });
    // The time of day does not move the dates.
    expect(t2ViewDays(new Date('2026-12-17T00:00:00Z'))).toEqual(t2ViewDays(new Date('2026-12-17T23:59:59Z')));
  });

  it('queries nothing for an empty list, and only the given viewers otherwise', async () => {
    const $queryRaw = jest.fn(async (..._args: unknown[]) => [{ memberUid: 'alex' }]);
    const service = new ViewedTeamEmailService({ $queryRaw } as never);
    await expect(service.viewRows([], NOW)).resolves.toEqual([]);
    expect($queryRaw).not.toHaveBeenCalled();

    // The filter is a nested `Prisma.sql` fragment, bound right after the window date.
    const filterOf = async (uids: string[] | null) =>
      (await query(uids)).after('::date ')[0] as { sql: string; values: unknown[] };
    const filter = await filterOf(['alex', 'bo']);
    expect(filter.sql).toBe('AND v."memberUid" IN (?,?)');
    expect(filter.values).toEqual(['alex', 'bo']);
    expect((await filterOf(null)).sql).toBe('');
  });

  it('binds the window, the quiet dates, the minimum, the run time and L0', async () => {
    const { after } = await query();
    expect(after('WHERE v."day" >= ')).toEqual(['2026-11-17']);
    expect(after('recent."day" >= ')).toEqual(['2026-12-11']);
    expect(after('HAVING COUNT(*) >= ')).toEqual([2]);
    expect(after('own."endDate" > ')).toEqual(['2026-12-17T09:00:00.000Z']);
    expect(after('t."accessLevel" IS DISTINCT FROM ')).toEqual(['L0']);
  });

  /** The semantics were checked on a real Postgres engine (PGlite); Jest has none, so this pins the conditions by text. */
  it.each([
    ['one row per viewer and team', 'GROUP BY v."memberUid", v."teamUid", t."name" HAVING COUNT(*) >= ?'],
    [
      'the number of view days and the last view',
      'COUNT(*)::int AS "viewDays", MAX(v."lastViewedAt") AS "lastViewedAt"',
    ],
    [
      'a live team that is not L0, null included',
      `JOIN "Team" t ON t."uid" = v."teamUid" AND t."status" <> 'INACTIVE' AND t."accessLevel" IS DISTINCT FROM ?`,
    ],
    ['views in the window only', 'WHERE v."day" >= ?::date'],
    [
      'a recent view of the same team by the same viewer',
      'recent."memberUid" = v."memberUid" AND recent."teamUid" = v."teamUid" AND recent."day" >= ?::date ) AS "viewedRecently"',
    ],
    [
      'an intro request to the team, at any time',
      `n."requesterUid" = v."memberUid" AND n."type" = 'TEAM' AND n."targetUid" = v."teamUid" ) AS "requestedIntro"`,
    ],
    [
      'a current role on the team',
      'own."memberUid" = v."memberUid" AND own."teamUid" = v."teamUid" AND (own."endDate" IS NULL OR own."endDate" > ?::timestamp) ) AS "teamMember"',
    ],
    [
      'T2 about this team before',
      `s."memberUid" = v."memberUid" AND s."kind" = 'viewed-team' AND s."teamUid" = v."teamUid" ) AS "alreadySent"`,
    ],
  ])('asks for %s', async (_label, condition) => {
    expect((await query()).sql).toContain(condition);
  });
});
